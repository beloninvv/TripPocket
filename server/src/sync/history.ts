import type { PoolClient, QueryResultRow } from 'pg';
import { normalizeOperation, rawOperationSchema, type SyncEntity } from './entities.js';
import { operationFingerprint } from './fingerprint.js';
import type { OwnerCipher } from './protection.js';

export function requireMatch(ok: boolean): void {
  if (!ok) throw new Error('Sync history or projection mismatch');
}

export async function checkHistory(client: PoolClient, owner: string, cursor: string, encrypted = false): Promise<void> {
  const mismatch = await client.query(
    `WITH history AS (
       SELECT *, row_number() OVER (PARTITION BY entity,record_key ORDER BY seq) AS expected,
              row_number() OVER (PARTITION BY entity,record_key ORDER BY seq DESC) AS reverse_n
       FROM sync_journal WHERE owner_id = $1
     )
     SELECT 1 WHERE EXISTS (SELECT FROM history WHERE expected <> version)
       OR (SELECT count(*) FROM history) <> $2::bigint
       OR (SELECT coalesce(max(seq),0) FROM history) <> $2::bigint
       OR (SELECT count(*) FROM sync_operations WHERE owner_id = $1) <> $2::bigint
       OR EXISTS (
         SELECT FROM (SELECT * FROM history WHERE reverse_n = 1) h
         FULL JOIN (SELECT * FROM sync_records WHERE owner_id = $1) r USING (entity, record_key)
         WHERE h.version IS DISTINCT FROM r.version OR (NOT $3::boolean AND h.data IS DISTINCT FROM r.data)
           OR (h.kind = 'delete') IS DISTINCT FROM r.deleted
       )`, [owner, cursor, encrypted]);
  requireMatch(mismatch.rows.length === 0);
}

// A cursor keeps JS memory bounded, and sees the original rows while the
// transaction replaces them. No intermediate local files or plaintext dumps.
export async function* scan<T extends QueryResultRow>(client: PoolClient, sql: string, owner: string) {
  await client.query('DECLARE conversion NO SCROLL CURSOR FOR ' + sql, [owner]);
  for (;;) {
    const { rows } = await client.query<T>('FETCH FORWARD 100 FROM conversion');
    if (!rows.length) break;
    yield* rows;
  }
  await client.query('CLOSE conversion');
}

type Change = {
  entity: SyncEntity; record_key: string; version: string; data: unknown;
  kind: 'put' | 'delete'; seq: string; operation_id: string; fingerprint: string;
};

export async function* checkedChanges(
  client: PoolClient, owner: string, cursor: string, cipher?: OwnerCipher
) {
  let sequence = 0n;
  for await (const row of scan<Change>(client,
    `SELECT j.*, o.operation_id, o.fingerprint FROM sync_journal j
     JOIN sync_operations o ON o.owner_id = j.owner_id
       AND o.result->>'operationId' = o.operation_id AND o.result->>'entity' = j.entity
       AND o.result->>'key' = j.record_key AND o.result->>'kind' = j.kind
       AND o.result->>'version' = j.version::text
     WHERE j.owner_id = $1 ORDER BY j.seq`, owner)) {
    requireMatch(++sequence === BigInt(row.seq));
    if (cipher && row.kind === 'put') {
      row.data = cipher.decrypt(row.entity, row.record_key, row.version, row.data, row.seq);
    }
    const op = normalizeOperation(rawOperationSchema.parse({
      entity: row.entity, key: row.record_key, operationId: row.operation_id, kind: row.kind,
      baseVersion: (BigInt(row.version) - 1n).toString(),
      ...(row.kind === 'put' ? { data: row.data } : {}),
    }));
    const hash = operationFingerprint(op);
    requireMatch((cipher ? cipher.fingerprint(row.operation_id, hash) : hash) === row.fingerprint);
    yield row;
  }
  requireMatch(sequence === BigInt(cursor));
}
