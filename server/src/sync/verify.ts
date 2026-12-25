import type { Pool, PoolClient } from 'pg';
import { BUSINESS_TABLES } from '../db/schema.js';
import { parentKeys } from './edges.js';
import { canonicalJson, normalizeOperation, rawOperationSchema } from './entities.js';
import { checkedChanges, checkHistory, requireMatch, scan } from './history.js';
import { assertStorageMode, loadCipher } from './protection.js';

type Current = {
  entity: string;
  record_key: string;
  version: string;
  data: unknown;
  seq: string;
  last_data: unknown;
  parents: Record<string, string>;
};

async function verifyOwner(client: PoolClient, owner: string, key: Buffer) {
  requireMatch(owner.length > 0 && owner.length <= 255);
  await client.query("SELECT set_config('app.owner_id', $1, true)", [owner]);
  const legacy = await client.query(BUSINESS_TABLES.map(table =>
    `SELECT 1 FROM ${table} WHERE owner_id = $1`).join(' UNION ALL ') + ' LIMIT 1', [owner]);
  requireMatch(!legacy.rows.length);
  const state = await client.query<{ next_cursor: string }>(
    'SELECT next_cursor FROM sync_state WHERE owner_id = $1', [owner]);
  const cursor = state.rows[0]?.next_cursor ?? '0';
  await checkHistory(client, owner, cursor, true);
  const cipher = await loadCipher(client, owner, key);
  if (!cipher) {
    requireMatch(!state.rows.length);
    return 0n;
  }
  // Authenticate every historical version, including superseded and deleted purchases.
  let count = 0n;
  for await (const _ of checkedChanges(client, owner, cursor, cipher)) count++;
  // Check that the independently sealed current copy and FK graph agree with the journal.
  for await (const row of scan<Current>(client,
    `SELECT r.entity, r.record_key, r.version, r.data, j.seq, j.data AS last_data,
       COALESCE((SELECT jsonb_object_agg(parent_entity, parent_key) FROM sync_edges e
         WHERE e.owner_id = r.owner_id AND e.child_entity = r.entity
           AND e.child_key = r.record_key), '{}'::jsonb) AS parents
     FROM sync_records r JOIN sync_journal j USING (owner_id, entity, record_key, version)
     WHERE r.owner_id = $1 AND NOT r.deleted`, owner)) {
    const data = cipher.decrypt(row.entity, row.record_key, row.version, row.data);
    const last = cipher.decrypt(row.entity, row.record_key, row.version, row.last_data, row.seq);
    requireMatch(canonicalJson(data) === canonicalJson(last));
    const op = normalizeOperation(rawOperationSchema.parse({
      entity: row.entity, key: row.record_key, kind: 'put', operationId: 'verify', baseVersion: '0', data,
    }));
    requireMatch(canonicalJson(Object.fromEntries(parentKeys(op))) === canonicalJson(row.parents));
  }
  return count;
}

// Maintenance only. No HTTP route, identifiers or decrypted data in the result.
export async function verifyStorage(pool: Pool, key: Buffer, target: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const db = await client.query('SELECT current_database() AS name');
    requireMatch(db.rows[0]?.name === target);
    await assertStorageMode(client, key);
    const owners = await client.query<{ id: string }>('SELECT id FROM "user" ORDER BY id');
    let changes = 0n;
    for (const { id } of owners.rows) changes += await verifyOwner(client, id, key);
    await client.query('COMMIT');
    return { accounts: owners.rows.length, changes };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
