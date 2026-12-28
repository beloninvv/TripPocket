import type { SyncDatabase } from './db';
import { serializedTransaction } from './db';
import { readEntityRow, rowToWireData } from './mapping';
import {
  deleteDirty,
  deleteOutbox,
  getShadow,
  insertOutbox,
  listDirty,
  listOutbox,
  setOutboxStatus,
} from './store';
import { isSyncedSetting, type JsonObject, type SyncEntity, type SyncOutboxEntry, type WireOperation } from './types';

export const DEFAULT_BATCH_MAX_OPERATIONS = 100;
export const DEFAULT_BATCH_MAX_BYTES = 512 * 1024;

/** Parents before children for puts. */
const PUT_ORDER: Record<SyncEntity, number> = {
  spheres: 0,
  categories: 1,
  trips: 2,
  funds: 3,
  transactions: 4,
  templates: 5,
  fund_entries: 6,
  rates: 7,
  settings: 8,
};

/** Children before parents for deletes, so a large cascade never deadlocks. */
const DELETE_ORDER: Record<SyncEntity, number> = {
  fund_entries: 0,
  transactions: 1,
  templates: 2,
  categories: 3,
  trips: 4,
  funds: 5,
  spheres: 6,
  rates: 7,
  settings: 8,
};

export type PreparedEntry = {
  entry: SyncOutboxEntry;
  isNew: boolean;
};

export type PreparedBatch = {
  operations: WireOperation[];
  entries: PreparedEntry[];
};

export type PrepareBatchOptions = {
  db: SyncDatabase;
  now: number;
  uuid: () => string;
  maxOperations?: number;
  maxBytes?: number;
  /** Entities with an unresolved conflict are never replayed automatically. */
  conflictedKeys?: Set<string>;
};

type Candidate = {
  entry: SyncOutboxEntry;
  isNew: boolean;
  order: number;
  entityOrder: number;
  createdAt: number;
};

function keyOf(entity: SyncEntity, key: string): string {
  return `${entity}\u0000${key}`;
}

function isPushable({ entity, key }: { entity: SyncEntity; key: string }): boolean {
  return entity !== 'settings' || isSyncedSetting(key);
}

function assertOperationId(value: string): string {
  if (!value || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('Generated operation id is invalid');
  }
  return value;
}

const encoder = new TextEncoder();

export function bodyByteLength(operations: WireOperation[]): number {
  return encoder.encode(JSON.stringify({ operations })).length;
}

function wireOperation(entry: SyncOutboxEntry): WireOperation {
  const operation: WireOperation = {
    operationId: entry.operationId,
    entity: entry.entity,
    key: entry.key,
    kind: entry.kind,
    baseVersion: entry.baseVersion,
  };
  if (entry.kind === 'put') {
    if (!entry.data) throw new Error('Put outbox entry is missing data');
    operation.data = entry.data;
  }
  return operation;
}

/**
 * Materializes the next durable push batch.
 *
 * It runs in a serialized write transaction: rows are read, dirty generations
 * are snapshotted, immutable operations are persisted with fresh operation ids
 * and all selected rows move to `inflight` before any HTTP call. A create that
 * has not been sent yet and is followed by a delete is coalesced away.
 */
export async function prepareBatch(options: PrepareBatchOptions): Promise<PreparedBatch | null> {
  const maxOperations = options.maxOperations ?? DEFAULT_BATCH_MAX_OPERATIONS;
  const maxBytes = options.maxBytes ?? DEFAULT_BATCH_MAX_BYTES;
  const uuid = options.uuid;

  return serializedTransaction(options.db, async (tx) => {
    const db = tx;
    // Legacy dirty rows and retries can exist independently. Skipping either
    // here must not acknowledge it or mutate its stored operation.
    const dirty = (await listDirty(db)).filter(isPushable);
    const existingOutbox = (await listOutbox(db)).filter(isPushable);
    const byKey = new Map(existingOutbox.map((entry) => [keyOf(entry.entity, entry.key), entry]));
    const seen = new Set<string>();
    const candidates: Candidate[] = [];
    const dropped = new Set<string>();

    const pushExisting = (entry: SyncOutboxEntry): void => {
      const key = keyOf(entry.entity, entry.key);
      if (seen.has(key) || dropped.has(key)) return;
      seen.add(key);
      const isInflight = entry.status === 'inflight';
      candidates.push({
        entry,
        isNew: false,
        order: isInflight ? 0 : entry.kind === 'put' ? 1 : 2,
        entityOrder: entry.kind === 'put' ? PUT_ORDER[entry.entity] : DELETE_ORDER[entry.entity],
        createdAt: entry.createdAt,
      });
    };

    for (const row of dirty) {
      const key = keyOf(row.entity, row.key);
      if (seen.has(key) || dropped.has(key)) continue;
      if (options.conflictedKeys?.has(key)) {
        seen.add(key);
        continue;
      }

      const shadow = await getShadow(db, row.entity, row.key);
      const existing = byKey.get(key);

      if (existing) {
        const localRow = await readEntityRow(db, row.entity, row.key);
        const canCoalesceCreateDelete =
          existing.status === 'pending' &&
          existing.kind === 'put' &&
          existing.baseVersion === '0' &&
          localRow === null &&
          (!shadow || shadow.deleted || shadow.version === '0');
        if (canCoalesceCreateDelete) {
          await deleteOutbox(db, existing.operationId);
          await deleteDirty(db, row.entity, row.key);
          dropped.add(key);
          continue;
        }
        pushExisting(existing);
        continue;
      }

      seen.add(key);
      const localRow = await readEntityRow(db, row.entity, row.key);
      if (localRow === null) {
        if (!shadow || shadow.deleted || shadow.version === '0') {
          // A row that never reached the server is simply forgotten.
          await deleteDirty(db, row.entity, row.key);
          continue;
        }
        const entry: SyncOutboxEntry = {
          operationId: assertOperationId(uuid()),
          entity: row.entity,
          key: row.key,
          kind: 'delete',
          baseVersion: shadow.version,
          data: null,
          generation: row.generation,
          status: 'pending',
          attempts: 0,
          lastError: null,
          createdAt: options.now,
        };
        candidates.push({
          entry,
          isNew: true,
          order: 2,
          entityOrder: DELETE_ORDER[row.entity],
          createdAt: options.now,
        });
        continue;
      }

      const data: JsonObject = rowToWireData(row.entity, localRow, shadow?.data ?? null);
      const entry: SyncOutboxEntry = {
        operationId: assertOperationId(uuid()),
        entity: row.entity,
        key: row.key,
        kind: 'put',
        baseVersion: shadow?.version ?? '0',
        data,
        generation: row.generation,
        status: 'pending',
        attempts: 0,
        lastError: null,
        createdAt: options.now,
      };
      candidates.push({
        entry,
        isNew: true,
        order: 1,
        entityOrder: PUT_ORDER[row.entity],
        createdAt: options.now,
      });
    }

    for (const entry of existingOutbox) pushExisting(entry);

    candidates.sort((a, b) => {
      if (a.order !== b.order) return a.order - b.order;
      if (a.entityOrder !== b.entityOrder) return a.entityOrder - b.entityOrder;
      if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
      return keyOf(a.entry.entity, a.entry.key).localeCompare(keyOf(b.entry.entity, b.entry.key));
    });

    const operations: WireOperation[] = [];
    const selected: Candidate[] = [];
    for (const candidate of candidates) {
      if (operations.length >= maxOperations) break;
      const operation = wireOperation(candidate.entry);
      const next = [...operations, operation];
      if (bodyByteLength(next) > maxBytes) {
        if (operations.length === 0) {
          throw new Error('A single sync operation exceeds the batch byte limit');
        }
        break;
      }
      operations.push(operation);
      selected.push(candidate);
    }

    if (selected.length === 0) return null;

    const entries: PreparedEntry[] = [];
    for (const candidate of selected) {
      if (candidate.isNew) {
        const entry: SyncOutboxEntry = {
          ...candidate.entry,
          status: 'inflight',
          attempts: 1,
        };
        await insertOutbox(db, entry);
        entries.push({ entry, isNew: true });
      } else {
        const entry: SyncOutboxEntry = {
          ...candidate.entry,
          status: 'inflight',
          attempts: candidate.entry.attempts + 1,
        };
        await setOutboxStatus(
          db,
          entry.operationId,
          'inflight',
          entry.attempts,
          entry.lastError
        );
        entries.push({ entry, isNew: false });
      }
    }

    return { operations, entries };
  });
}
