import type { Pool, PoolClient } from 'pg';
import { assertBusinessRls, assertSchemaCurrent } from '../db/role-safety.js';
import { BUSINESS_TABLES } from '../db/schema.js';
import { addEdges } from './edges.js';
import { normalizeOperation, rawOperationSchema } from './entities.js';
import { checkedChanges, checkHistory, requireMatch, scan } from './history.js';
import { assertStorageMode, keyCheck, loadCipher, OwnerCipher } from './protection.js';

type Conversion = { current: Buffer | null; next: Buffer; apply: boolean };

// Compare PostgreSQL numerics as numerics, never as JS doubles. Refuse to
// discard a single business-only row, including ones predating sync (006).
async function checkProjections(client: PoolClient, owner: string): Promise<void> {
  for (const table of BUSINESS_TABLES) {
    const key = table === 'rates' ? "b.base || ':' || b.currency" : table === 'settings' ? 'b.key' : 'b.id';
    const flag = table === 'transactions' ? 'one_time'
      : table === 'rates' ? 'manual'
      : table === 'spheres' || table === 'categories' ? 'is_default' : null;
    const data = flag
      ? `r.data || jsonb_build_object('${flag}', (r.data->>'${flag}')::boolean::int)`
      : table === 'fund_entries'
        ? "jsonb_build_object('is_return', false) || r.data"
        : table === 'funds'
          ? "jsonb_build_object('is_archived', false) || r.data"
          : 'r.data';
    const mismatch = await client.query(
      `SELECT 1 FROM (SELECT * FROM ${table} WHERE owner_id = $1) b
       FULL JOIN (SELECT * FROM sync_records WHERE owner_id = $1 AND entity = $2 AND NOT deleted) r
         ON ${key} = r.record_key
       WHERE b.owner_id IS NULL OR r.owner_id IS NULL OR
         to_jsonb(b) IS DISTINCT FROM to_jsonb(jsonb_populate_record(NULL::${table},
           (${data}) || jsonb_build_object('owner_id', r.owner_id) ||
           CASE WHEN $2 = 'rates' THEN jsonb_build_object('base', split_part(r.record_key, ':', 1),
             'currency', split_part(r.record_key, ':', 2))
           WHEN $2 = 'settings' THEN jsonb_build_object('key', r.record_key)
           ELSE jsonb_build_object('id', r.record_key) END))
       LIMIT 1`, [owner, table]);
    requireMatch(mismatch.rows.length === 0);
  }
}

async function convertOwner(client: PoolClient, owner: string, master: Buffer): Promise<void> {
  await checkProjections(client, owner);
  const state = await client.query<{ next_cursor: string }>(
    'SELECT next_cursor FROM sync_state WHERE owner_id = $1', [owner]);
  const cursor = state.rows[0]?.next_cursor ?? '0';
  await checkHistory(client, owner, cursor);
  if (!state.rows.length) return;
  const cipher = await OwnerCipher.create(client, owner, master);
  for await (const row of checkedChanges(client, owner, cursor)) {
    if (row.kind === 'put') {
      const sealed = cipher.encrypt(row.entity, row.record_key, row.version, row.data, row.seq);
      await client.query('UPDATE sync_journal SET data = to_jsonb($3::text) WHERE owner_id = $1 AND seq = $2',
        [owner, row.seq, sealed]);
    }
    await client.query('UPDATE sync_operations SET fingerprint = $3 WHERE owner_id = $1 AND operation_id = $2',
      [owner, row.operation_id, cipher.fingerprint(row.operation_id, row.fingerprint)]);
  }
  for await (const row of scan<{ entity: string; record_key: string; version: string; data: unknown }>(client,
    'SELECT entity, record_key, version, data FROM sync_records WHERE owner_id = $1 AND NOT deleted', owner)) {
    const op = normalizeOperation(rawOperationSchema.parse({
      operationId: 'conversion', entity: row.entity, key: row.record_key,
      kind: 'put', baseVersion: '0', data: row.data,
    }));
    await addEdges(client, owner, op);
    await client.query(
      `UPDATE sync_records SET data = to_jsonb($4::text)
       WHERE owner_id = $1 AND entity = $2 AND record_key = $3`,
      [owner, row.entity, row.record_key, cipher.encrypt(row.entity, row.record_key, row.version, row.data)]);
  }
  for (const table of ['transactions', 'templates', 'fund_entries', 'categories', 'spheres',
    'trips', 'funds', 'rates', 'settings']) {
    await client.query(`DELETE FROM ${table} WHERE owner_id = $1`, [owner]);
  }
}

async function rotateOwner(client: PoolClient, owner: string, current: Buffer, next: Buffer) {
  const cipher = await loadCipher(client, owner, current);
  if (!cipher) {
    const state = await client.query('SELECT FROM sync_state WHERE owner_id = $1', [owner]);
    requireMatch(state.rows.length === 0);
    return;
  }
  await client.query('UPDATE sync_owner_keys SET wrapped_key = $2 WHERE owner_id = $1',
    [owner, cipher.wrap(next)]);
}

export async function convertStorage(pool: Pool, options: Conversion): Promise<number> {
  const { current, next, apply } = options;
  if (current?.equals(next)) throw new Error('Rotation requires a different key');
  await assertSchemaCurrent(pool);
  await assertBusinessRls(pool);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('LOCK TABLE sync_protection IN ACCESS EXCLUSIVE MODE');
    await client.query(`LOCK TABLE "user", sync_state, sync_operations, sync_records, sync_journal,
      sync_edges, sync_owner_keys, ${BUSINESS_TABLES.join(',')} IN SHARE ROW EXCLUSIVE MODE`);
    await assertStorageMode(client, current);
    const owners = await client.query<{ id: string }>('SELECT id FROM "user" ORDER BY id');
    for (const { id } of owners.rows) {
      requireMatch(id.length > 0 && id.length <= 255);
      await client.query("SELECT set_config('app.owner_id', $1, true)", [id]);
      if (current) await rotateOwner(client, id, current, next);
      else await convertOwner(client, id, next);
    }
    await client.query(
      `INSERT INTO sync_protection(key_check) VALUES ($1)
       ON CONFLICT (singleton) DO UPDATE SET key_check = EXCLUDED.key_check`, [keyCheck(next)]);
    await assertStorageMode(client, next);
    await client.query(apply ? 'COMMIT' : 'ROLLBACK');
    return owners.rows.length;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
