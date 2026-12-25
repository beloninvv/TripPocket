import type { Pool, PoolClient } from 'pg';
import { withTenant } from '../db/tenant.js';
import { HttpError } from '../http/errors.js';
import {
  parseRateKey,
  type NormalizedOperation,
  type SyncEntity,
} from './entities.js';
import { addEdges } from './edges.js';
import { assertStorageMode, loadCipher, OwnerCipher, StorageProtectionError } from './protection.js';
import { operationFingerprint } from './fingerprint.js';

type PutOperation = Extract<NormalizedOperation, { kind: 'put' }>;
type DeleteOperation = Extract<NormalizedOperation, { kind: 'delete' }>;

type SyncRecordRow = {
  version: string;
  deleted: boolean;
  data: unknown | null;
};

type OperationRow = {
  fingerprint: string;
  result: unknown;
};

type JournalRow = {
  seq: string;
  entity: SyncEntity;
  record_key: string;
  version: string;
  kind: 'put' | 'delete';
  data: unknown | null;
};

export type StoredOperationResult = {
  operationId: string;
  entity: SyncEntity;
  key: string;
  kind: 'put' | 'delete';
  version: string;
};

export type PushResult = {
  results: Array<StoredOperationResult & { replayed: boolean }>;
  cursor: string;
};

export type PullChange = {
  cursor: string;
  entity: SyncEntity;
  key: string;
  kind: 'put' | 'delete';
  version: string;
  data: unknown | null;
};

export type PullResult = {
  changes: PullChange[];
  nextCursor: string;
  hasMore: boolean;
};

function pgErrorCode(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : null;
  }
  return null;
}

function parseStoredResult(value: unknown): StoredOperationResult {
  const parsed = typeof value === 'string' ? (JSON.parse(value) as unknown) : value;
  if (
    typeof parsed === 'object' &&
    parsed !== null &&
    typeof (parsed as StoredOperationResult).operationId === 'string' &&
    typeof (parsed as StoredOperationResult).entity === 'string' &&
    typeof (parsed as StoredOperationResult).key === 'string' &&
    ((parsed as StoredOperationResult).kind === 'put' ||
      (parsed as StoredOperationResult).kind === 'delete') &&
    typeof (parsed as StoredOperationResult).version === 'string'
  ) {
    return parsed as StoredOperationResult;
  }
  throw new Error('Stored sync operation result is invalid');
}

function syncConflict(
  operation: NormalizedOperation,
  row: SyncRecordRow | undefined
): HttpError {
  return new HttpError(409, 'SYNC_CONFLICT', {
    operationId: operation.operationId,
    entity: operation.entity,
    key: operation.key,
    currentVersion: row?.version ?? '0',
    deleted: row?.deleted ?? false,
    data: row?.data ?? null,
  });
}

function dependencyConflict(operation: NormalizedOperation): HttpError {
  return new HttpError(409, 'DEPENDENCY_CONFLICT', {
    operationId: operation.operationId,
    entity: operation.entity,
    key: operation.key,
  });
}

function mapWriteError(error: unknown, operation: NormalizedOperation): unknown {
  if (error instanceof HttpError) return error;
  const code = pgErrorCode(error);
  if (code === '23503') return dependencyConflict(operation);
  if (code === '23514' || code === '22001' || code === '22003' || code === '22P02') {
    return new HttpError(400, 'INVALID_REQUEST');
  }
  return error;
}

async function applyPut(
  client: PoolClient,
  ownerId: string,
  operation: PutOperation
): Promise<void> {
  switch (operation.entity) {
    case 'spheres': {
      const data = operation.data;
      await client.query(
        `INSERT INTO spheres
           (owner_id, id, name, icon, monthly_limit, daily_limit, is_default, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (owner_id, id) DO UPDATE
           SET name = EXCLUDED.name,
               icon = EXCLUDED.icon,
               monthly_limit = EXCLUDED.monthly_limit,
               daily_limit = EXCLUDED.daily_limit,
               is_default = EXCLUDED.is_default,
               sort_order = EXCLUDED.sort_order`,
        [
          ownerId,
          operation.key,
          data.name,
          data.icon,
          data.monthly_limit,
          data.daily_limit,
          data.is_default ? 1 : 0,
          data.sort_order,
        ]
      );
      return;
    }
    case 'categories': {
      const data = operation.data;
      await client.query(
        `INSERT INTO categories
           (owner_id, id, name, icon, is_default, sort_order, kind, sphere_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (owner_id, id) DO UPDATE
           SET name = EXCLUDED.name,
               icon = EXCLUDED.icon,
               is_default = EXCLUDED.is_default,
               sort_order = EXCLUDED.sort_order,
               kind = EXCLUDED.kind,
               sphere_id = EXCLUDED.sphere_id`,
        [
          ownerId,
          operation.key,
          data.name,
          data.icon,
          data.is_default ? 1 : 0,
          data.sort_order,
          data.kind,
          data.sphere_id,
        ]
      );
      return;
    }
    case 'trips': {
      const data = operation.data;
      await client.query(
        `INSERT INTO trips
           (owner_id, id, name, base_currency, budget, start_date, end_date, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (owner_id, id) DO UPDATE
           SET name = EXCLUDED.name,
               base_currency = EXCLUDED.base_currency,
               budget = EXCLUDED.budget,
               start_date = EXCLUDED.start_date,
               end_date = EXCLUDED.end_date,
               created_at = EXCLUDED.created_at`,
        [
          ownerId,
          operation.key,
          data.name,
          data.base_currency,
          data.budget,
          data.start_date,
          data.end_date,
          data.created_at,
        ]
      );
      return;
    }
    case 'transactions': {
      const data = operation.data;
      await client.query(
        `INSERT INTO transactions
           (owner_id, id, type, amount, currency, amount_home, rate_home,
            amount_base, rate_used, category_id, sphere_id, trip_id, note,
            one_time, spent_at, created_at, payment_method)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
         ON CONFLICT (owner_id, id) DO UPDATE
           SET type = EXCLUDED.type,
               amount = EXCLUDED.amount,
               currency = EXCLUDED.currency,
               amount_home = EXCLUDED.amount_home,
               rate_home = EXCLUDED.rate_home,
               amount_base = EXCLUDED.amount_base,
               rate_used = EXCLUDED.rate_used,
               category_id = EXCLUDED.category_id,
               sphere_id = EXCLUDED.sphere_id,
               trip_id = EXCLUDED.trip_id,
               note = EXCLUDED.note,
               one_time = EXCLUDED.one_time,
               spent_at = EXCLUDED.spent_at,
               created_at = EXCLUDED.created_at,
               payment_method = EXCLUDED.payment_method`,
        [
          ownerId,
          operation.key,
          data.type,
          data.amount,
          data.currency,
          data.amount_home,
          data.rate_home,
          data.amount_base,
          data.rate_used,
          data.category_id,
          data.sphere_id,
          data.trip_id,
          data.note,
          data.one_time ? 1 : 0,
          data.spent_at,
          data.created_at,
          data.payment_method ?? null,
        ]
      );
      return;
    }
    case 'templates': {
      const data = operation.data;
      await client.query(
        `INSERT INTO templates
           (owner_id, id, name, amount, currency, category_id, note, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (owner_id, id) DO UPDATE
           SET name = EXCLUDED.name,
               amount = EXCLUDED.amount,
               currency = EXCLUDED.currency,
               category_id = EXCLUDED.category_id,
               note = EXCLUDED.note,
               sort_order = EXCLUDED.sort_order`,
        [
          ownerId,
          operation.key,
          data.name,
          data.amount,
          data.currency,
          data.category_id,
          data.note,
          data.sort_order,
        ]
      );
      return;
    }
    case 'rates': {
      const data = operation.data;
      const { base, currency } = parseRateKey(operation.key);
      await client.query(
        `INSERT INTO rates (owner_id, base, currency, rate, updated_at, manual)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (owner_id, base, currency) DO UPDATE
           SET rate = EXCLUDED.rate,
               updated_at = EXCLUDED.updated_at,
               manual = EXCLUDED.manual`,
        [ownerId, base, currency, data.rate, data.updated_at, data.manual ? 1 : 0]
      );
      return;
    }
    case 'funds': {
      const data = operation.data;
      await client.query(
        `INSERT INTO funds
           (owner_id, id, name, currency, budget, goal, target_date, created_at, is_archived)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (owner_id, id) DO UPDATE
           SET name = EXCLUDED.name,
               currency = EXCLUDED.currency,
               budget = EXCLUDED.budget,
               goal = EXCLUDED.goal,
               target_date = EXCLUDED.target_date,
               is_archived = EXCLUDED.is_archived,
               created_at = EXCLUDED.created_at`,
        [
          ownerId,
          operation.key,
          data.name,
          data.currency,
          data.budget,
          data.goal,
          data.target_date,
          data.created_at,
          data.is_archived ?? false,
        ]
      );
      return;
    }
    case 'fund_entries': {
      const data = operation.data;
      await client.query(
        `INSERT INTO fund_entries
           (owner_id, id, fund_id, type, amount, source, note, spent_at, created_at, personal_amount, is_return, rate_home, home_currency)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (owner_id, id) DO UPDATE
           SET fund_id = EXCLUDED.fund_id,
               type = EXCLUDED.type,
               amount = EXCLUDED.amount,
               source = EXCLUDED.source,
               note = EXCLUDED.note,
               spent_at = EXCLUDED.spent_at,
               created_at = EXCLUDED.created_at,
               personal_amount = EXCLUDED.personal_amount,
               is_return = EXCLUDED.is_return,
               rate_home = EXCLUDED.rate_home,
               home_currency = EXCLUDED.home_currency`,
        [
          ownerId,
          operation.key,
          data.fund_id,
          data.type,
          data.amount,
          data.source,
          data.note,
          data.spent_at,
          data.created_at,
          data.personal_amount ?? null,
          data.is_return ?? false,
          data.rate_home ?? null,
          data.home_currency ?? null,
        ]
      );
      return;
    }
    case 'settings': {
      const data = operation.data;
      await client.query(
        `INSERT INTO settings (owner_id, key, value)
         VALUES ($1,$2,$3)
         ON CONFLICT (owner_id, key) DO UPDATE SET value = EXCLUDED.value`,
        [ownerId, operation.key, data.value]
      );
      return;
    }
  }
}

async function applyDelete(
  client: PoolClient,
  ownerId: string,
  operation: DeleteOperation
): Promise<void> {
  switch (operation.entity) {
    case 'spheres':
      await client.query('DELETE FROM spheres WHERE owner_id = $1 AND id = $2', [
        ownerId,
        operation.key,
      ]);
      return;
    case 'categories':
      await client.query('DELETE FROM categories WHERE owner_id = $1 AND id = $2', [
        ownerId,
        operation.key,
      ]);
      return;
    case 'trips':
      await client.query('DELETE FROM trips WHERE owner_id = $1 AND id = $2', [
        ownerId,
        operation.key,
      ]);
      return;
    case 'transactions':
      await client.query('DELETE FROM transactions WHERE owner_id = $1 AND id = $2', [
        ownerId,
        operation.key,
      ]);
      return;
    case 'templates':
      await client.query('DELETE FROM templates WHERE owner_id = $1 AND id = $2', [
        ownerId,
        operation.key,
      ]);
      return;
    case 'rates': {
      const { base, currency } = parseRateKey(operation.key);
      await client.query(
        'DELETE FROM rates WHERE owner_id = $1 AND base = $2 AND currency = $3',
        [ownerId, base, currency]
      );
      return;
    }
    case 'funds':
      await client.query('DELETE FROM funds WHERE owner_id = $1 AND id = $2', [
        ownerId,
        operation.key,
      ]);
      return;
    case 'fund_entries':
      await client.query('DELETE FROM fund_entries WHERE owner_id = $1 AND id = $2', [
        ownerId,
        operation.key,
      ]);
      return;
    case 'settings':
      await client.query('DELETE FROM settings WHERE owner_id = $1 AND key = $2', [
        ownerId,
        operation.key,
      ]);
      return;
  }
}

/**
 * Explicit dependency checks replace invisible FK cascades/SET NULLs. A parent
 * delete is rejected while any child still references it. The client can send
 * child deletes/updates first in the same batch, because operations are applied
 * in request order.
 */
async function assertNoDependencies(
  client: PoolClient,
  ownerId: string,
  operation: DeleteOperation
): Promise<void> {
  switch (operation.entity) {
    case 'spheres': {
      const categories = await client.query(
        'SELECT 1 FROM categories WHERE owner_id = $1 AND sphere_id = $2 LIMIT 1',
        [ownerId, operation.key]
      );
      if (categories.rowCount) throw dependencyConflict(operation);
      const transactions = await client.query(
        'SELECT 1 FROM transactions WHERE owner_id = $1 AND sphere_id = $2 LIMIT 1',
        [ownerId, operation.key]
      );
      if (transactions.rowCount) throw dependencyConflict(operation);
      return;
    }
    case 'categories': {
      const transactions = await client.query(
        'SELECT 1 FROM transactions WHERE owner_id = $1 AND category_id = $2 LIMIT 1',
        [ownerId, operation.key]
      );
      if (transactions.rowCount) throw dependencyConflict(operation);
      const templates = await client.query(
        'SELECT 1 FROM templates WHERE owner_id = $1 AND category_id = $2 LIMIT 1',
        [ownerId, operation.key]
      );
      if (templates.rowCount) throw dependencyConflict(operation);
      return;
    }
    case 'trips': {
      const transactions = await client.query(
        'SELECT 1 FROM transactions WHERE owner_id = $1 AND trip_id = $2 LIMIT 1',
        [ownerId, operation.key]
      );
      if (transactions.rowCount) throw dependencyConflict(operation);
      return;
    }
    case 'funds': {
      const entries = await client.query(
        'SELECT 1 FROM fund_entries WHERE owner_id = $1 AND fund_id = $2 LIMIT 1',
        [ownerId, operation.key]
      );
      if (entries.rowCount) throw dependencyConflict(operation);
      return;
    }
    case 'transactions':
    case 'templates':
    case 'rates':
    case 'fund_entries':
    case 'settings':
      return;
  }
}

/**
 * Applies a batch atomically. The owner state row is locked before any
 * idempotency lookup or journal allocation. That serializes pushes per owner,
 * so journal sequence order equals commit order and a pull cannot skip a late
 * commit with a smaller sequence.
 */
export async function pushOperations(
  pool: Pool,
  ownerId: string,
  operations: NormalizedOperation[],
  key: Buffer | null
): Promise<PushResult> {
  return withTenant(pool, ownerId, async (client) => {
    await assertStorageMode(client, key);
    await client.query(
      `INSERT INTO sync_state (owner_id, next_cursor)
       VALUES ($1, 0)
       ON CONFLICT (owner_id) DO NOTHING`,
      [ownerId]
    );
    const state = await client.query<{ next_cursor: string }>(
      'SELECT next_cursor FROM sync_state WHERE owner_id = $1 FOR UPDATE',
      [ownerId]
    );
    const initialCursor = BigInt(state.rows[0]?.next_cursor ?? '0');
    if (key) await client.query("SET LOCAL app.sync_protection = 'v1'");
    let cipher = key ? await loadCipher(client, ownerId, key) : null;
    if (key && !cipher) {
      if (initialCursor !== 0n) throw new StorageProtectionError();
      cipher = await OwnerCipher.create(client, ownerId, key);
    }
    let cursor = initialCursor;
    const results: PushResult['results'] = [];

    for (const operation of operations) {
      const hash = operationFingerprint(operation);
      const fingerprint = cipher ? cipher.fingerprint(operation.operationId, hash) : hash;
      const existing = await client.query<OperationRow>(
        `SELECT fingerprint, result
           FROM sync_operations
          WHERE owner_id = $1 AND operation_id = $2`,
        [ownerId, operation.operationId]
      );

      if (existing.rows[0]) {
        if (existing.rows[0].fingerprint !== fingerprint) {
          throw new HttpError(409, 'IDEMPOTENCY_CONFLICT', {
            operationId: operation.operationId,
          });
        }
        const stored = parseStoredResult(existing.rows[0].result);
        results.push({ ...stored, replayed: true });
        continue;
      }

      const current = await client.query<SyncRecordRow>(
        `SELECT version, deleted, data
           FROM sync_records
          WHERE owner_id = $1 AND entity = $2 AND record_key = $3
          FOR UPDATE`,
        [ownerId, operation.entity, operation.key]
      );
      const row = current.rows[0];
      if (cipher && row && !row.deleted) {
        row.data = cipher.decrypt(operation.entity, operation.key, row.version, row.data);
      }
      const currentVersion = row ? BigInt(row.version) : 0n;
      if (operation.baseVersion !== currentVersion) {
        throw syncConflict(operation, row);
      }
      if (operation.kind === 'delete' && !row) {
        // baseVersion 0 means "create"; there is nothing to delete. The client
        // learns the owner has no such record and can drop its local row.
        throw syncConflict(operation, row);
      }
      const nextVersion = currentVersion + 1n;

      const payload = (seq?: string) => {
        if (operation.kind === 'delete') return null;
        return JSON.stringify(cipher
          ? cipher.encrypt(operation.entity, operation.key, nextVersion.toString(), operation.data, seq)
          : operation.data);
      };
      try {
        if (cipher) {
          if (row && !row.deleted) {
            await client.query(
              'DELETE FROM sync_edges WHERE owner_id = $1 AND child_entity = $2 AND child_key = $3',
              [ownerId, operation.entity, operation.key]
            );
          }
        } else if (operation.kind === 'put') {
          await applyPut(client, ownerId, operation);
        } else {
          await assertNoDependencies(client, ownerId, operation);
          await applyDelete(client, ownerId, operation);
        }

        await client.query(
          `INSERT INTO sync_records
             (owner_id, entity, record_key, version, deleted, data, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,now())
           ON CONFLICT (owner_id, entity, record_key) DO UPDATE
             SET version = EXCLUDED.version,
                 deleted = EXCLUDED.deleted,
                 data = EXCLUDED.data,
                 updated_at = now()`,
          [ownerId, operation.entity, operation.key, nextVersion.toString(),
            operation.kind === 'delete', payload()]
        );
        if (cipher) await addEdges(client, ownerId, operation);
      } catch (error) {
        throw mapWriteError(error, operation);
      }

      cursor += 1n;
      await client.query(
        `INSERT INTO sync_journal
           (owner_id, seq, entity, record_key, version, kind, data)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
        [
          ownerId,
          cursor.toString(),
          operation.entity,
          operation.key,
          nextVersion.toString(),
          operation.kind,
          payload(cursor.toString()),
        ]
      );

      const stored: StoredOperationResult = {
        operationId: operation.operationId,
        entity: operation.entity,
        key: operation.key,
        kind: operation.kind,
        version: nextVersion.toString(),
      };
      await client.query(
        `INSERT INTO sync_operations (owner_id, operation_id, fingerprint, result)
         VALUES ($1,$2,$3,$4::jsonb)`,
        [ownerId, operation.operationId, fingerprint, JSON.stringify(stored)]
      );
      results.push({ ...stored, replayed: false });
    }

    if (cursor > initialCursor) {
      await client.query(
        'UPDATE sync_state SET next_cursor = $2, updated_at = now() WHERE owner_id = $1',
        [ownerId, cursor.toString()]
      );
    }

    return { results, cursor: cursor.toString() };
  });
}

/**
 * Reads a consistent page of the owner's journal. A single SELECT is a
 * snapshot under READ COMMITTED; because pushes are serialized on the owner
 * state row, committed journal sequences are contiguous. The extra row tells
 * us whether another page exists without jumping over uncommitted changes.
 */
export async function pullChanges(
  pool: Pool,
  ownerId: string,
  cursor: bigint,
  limit: number,
  key: Buffer | null
): Promise<PullResult> {
  return withTenant(pool, ownerId, async (client) => {
    await assertStorageMode(client, key);
    const result = await client.query<JournalRow>(
      `SELECT seq, entity, record_key, version, kind, data
         FROM sync_journal
        WHERE owner_id = $1 AND seq > $2
        ORDER BY seq ASC
        LIMIT $3`,
      [ownerId, cursor.toString(), limit + 1]
    );

    const page = result.rows.slice(0, limit);
    const cipher = key && page.length ? await loadCipher(client, ownerId, key) : null;
    if (key && page.length && !cipher) throw new StorageProtectionError();
    const hasMore = result.rows.length > limit;
    const nextCursor = page.length > 0 ? page[page.length - 1]!.seq : cursor.toString();

    return {
      changes: page.map((row) => ({
        cursor: row.seq,
        entity: row.entity,
        key: row.record_key,
        kind: row.kind,
        version: row.version,
        data: cipher && row.kind === 'put'
          ? cipher.decrypt(row.entity, row.record_key, row.version, row.data, row.seq)
          : row.data ?? null,
      })),
      nextCursor,
      hasMore,
    };
  });
}
