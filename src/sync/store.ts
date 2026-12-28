import { compareVersion } from './decimal';
import type { SyncDatabase, SqlValue } from './db';
import {
  DEVICE_SETTING_KEYS,
  SYNCED_SETTING_KEYS,
  type JsonObject,
  type SyncConflictReason,
  type SyncConflictRecord,
  type SyncEntity,
  type SyncOutboxEntry,
} from './types';
import { ENTITY_MAPPINGS } from './mapping';

export type ShadowRecord = {
  entity: SyncEntity;
  key: string;
  version: string;
  deleted: boolean;
  data: JsonObject | null;
};

export type DirtyRecord = {
  entity: SyncEntity;
  key: string;
  generation: number;
};

function parseJsonObject(text: string | null): JsonObject | null {
  if (text === null) return null;
  const parsed = JSON.parse(text) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Stored sync JSON is not an object');
  }
  return parsed as JsonObject;
}

export async function getShadow(
  db: SyncDatabase,
  entity: SyncEntity,
  key: string
): Promise<ShadowRecord | null> {
  const row = await db.getFirstAsync<{
    version: string;
    deleted: number;
    data: string | null;
  }>('SELECT version, deleted, data FROM sync_shadow WHERE entity = ? AND key = ?', [entity, key]);
  if (!row) return null;
  return {
    entity,
    key,
    version: row.version,
    deleted: row.deleted === 1,
    data: parseJsonObject(row.data),
  };
}

/**
 * Advances the shadow snapshot. Versions are immutable: an older or equal
 * remote version never rewinds the shadow, and a stale echo can therefore
 * never make a newer confirmed snapshot look older.
 */
export async function upsertShadow(
  db: SyncDatabase,
  entity: SyncEntity,
  key: string,
  version: string,
  deleted: boolean,
  data: JsonObject | null,
  now: number
): Promise<void> {
  const existing = await getShadow(db, entity, key);
  if (existing && compareVersion(version, existing.version) <= 0) return;
  await db.runAsync(
    `INSERT INTO sync_shadow (entity, key, version, deleted, data, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(entity, key) DO UPDATE SET
       version = excluded.version,
       deleted = excluded.deleted,
       data = excluded.data,
       updated_at = excluded.updated_at`,
    [entity, key, version, deleted ? 1 : 0, data ? JSON.stringify(data) : null, now]
  );
}

export async function deleteShadow(db: SyncDatabase, entity: SyncEntity, key: string): Promise<void> {
  await db.runAsync('DELETE FROM sync_shadow WHERE entity = ? AND key = ?', [entity, key]);
}

export async function listDirty(db: SyncDatabase): Promise<DirtyRecord[]> {
  const rows = await db.getAllAsync<{ entity: string; key: string; generation: number }>(
    'SELECT entity, key, generation FROM sync_dirty',
    []
  );
  return rows.map((row) => ({
    entity: row.entity as SyncEntity,
    key: row.key,
    generation: row.generation,
  }));
}

export async function getDirty(
  db: SyncDatabase,
  entity: SyncEntity,
  key: string
): Promise<DirtyRecord | null> {
  const row = await db.getFirstAsync<{ generation: number }>(
    'SELECT generation FROM sync_dirty WHERE entity = ? AND key = ?',
    [entity, key]
  );
  return row ? { entity, key, generation: row.generation } : null;
}

/** Marks a row dirty; used for explicit bootstrap seeding. */
export async function markDirty(
  db: SyncDatabase,
  entity: SyncEntity,
  key: string
): Promise<void> {
  await db.runAsync(
    `INSERT INTO sync_dirty (entity, key, generation) VALUES (?, ?, 1)
     ON CONFLICT(entity, key) DO UPDATE SET generation = sync_dirty.generation + 1`,
    [entity, key]
  );
}

/** Deletes a dirty marker only if no newer mutation happened since `generation`. */
export async function clearDirtyIfGeneration(
  db: SyncDatabase,
  entity: SyncEntity,
  key: string,
  generation: number
): Promise<void> {
  await db.runAsync(
    'DELETE FROM sync_dirty WHERE entity = ? AND key = ? AND generation = ?',
    [entity, key, generation]
  );
}

export async function deleteDirty(db: SyncDatabase, entity: SyncEntity, key: string): Promise<void> {
  await db.runAsync('DELETE FROM sync_dirty WHERE entity = ? AND key = ?', [entity, key]);
}

export async function listOutbox(db: SyncDatabase): Promise<SyncOutboxEntry[]> {
  const rows = await db.getAllAsync<{
    operation_id: string;
    entity: string;
    key: string;
    kind: 'put' | 'delete';
    base_version: string;
    data: string | null;
    generation: number;
    status: 'pending' | 'inflight';
    attempts: number;
    last_error: string | null;
    created_at: number;
  }>('SELECT * FROM sync_outbox', []);
  return rows.map((row) => ({
    operationId: row.operation_id,
    entity: row.entity as SyncEntity,
    key: row.key,
    kind: row.kind,
    baseVersion: row.base_version,
    data: parseJsonObject(row.data),
    generation: row.generation,
    status: row.status,
    attempts: row.attempts,
    lastError: row.last_error,
    createdAt: row.created_at,
  }));
}

export async function getOutboxByKey(
  db: SyncDatabase,
  entity: SyncEntity,
  key: string
): Promise<SyncOutboxEntry | null> {
  const rows = await db.getAllAsync<{
    operation_id: string;
    entity: string;
    key: string;
    kind: 'put' | 'delete';
    base_version: string;
    data: string | null;
    generation: number;
    status: 'pending' | 'inflight';
    attempts: number;
    last_error: string | null;
    created_at: number;
  }>('SELECT * FROM sync_outbox WHERE entity = ? AND key = ?', [entity, key]);
  const row = rows[0];
  if (!row) return null;
  return {
    operationId: row.operation_id,
    entity: row.entity as SyncEntity,
    key: row.key,
    kind: row.kind,
    baseVersion: row.base_version,
    data: parseJsonObject(row.data),
    generation: row.generation,
    status: row.status,
    attempts: row.attempts,
    lastError: row.last_error,
    createdAt: row.created_at,
  };
}

export async function insertOutbox(db: SyncDatabase, entry: SyncOutboxEntry): Promise<void> {
  await db.runAsync(
    `INSERT INTO sync_outbox
       (operation_id, entity, key, kind, base_version, data, generation, status, attempts, last_error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      entry.operationId,
      entry.entity,
      entry.key,
      entry.kind,
      entry.baseVersion,
      entry.data ? JSON.stringify(entry.data) : null,
      entry.generation,
      entry.status,
      entry.attempts,
      entry.lastError,
      entry.createdAt,
    ]
  );
}

export async function setOutboxStatus(
  db: SyncDatabase,
  operationId: string,
  status: 'pending' | 'inflight',
  attempts: number,
  lastError: string | null
): Promise<void> {
  await db.runAsync(
    'UPDATE sync_outbox SET status = ?, attempts = ?, last_error = ? WHERE operation_id = ?',
    [status, attempts, lastError, operationId]
  );
}

export async function deleteOutbox(db: SyncDatabase, operationId: string): Promise<void> {
  await db.runAsync('DELETE FROM sync_outbox WHERE operation_id = ?', [operationId]);
}

export async function countOpenConflicts(db: SyncDatabase): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>(
    'SELECT COUNT(*) AS n FROM sync_conflicts WHERE resolved_at IS NULL',
    []
  );
  return row?.n ?? 0;
}

export async function countOutbox(db: SyncDatabase, status?: 'pending' | 'inflight'): Promise<number> {
  const row = status
    ? await db.getFirstAsync<{ n: number }>(
        'SELECT COUNT(*) AS n FROM sync_outbox WHERE status = ?',
        [status]
      )
    : await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM sync_outbox', []);
  return row?.n ?? 0;
}

/**
 * Number of distinct records with unsynced local state. A dirty marker is
 * created atomically with the business row before the engine materializes an
 * outbox operation, so counting outbox rows alone reports zero while a fresh
 * local edit is still waiting for its first push. The union also covers
 * deletes and conflict-blocked rows without double counting.
 */
export async function countPendingChanges(db: SyncDatabase): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM (
       SELECT entity, key FROM sync_dirty
       UNION
       SELECT entity, key FROM sync_outbox
     )`,
    []
  );
  return row?.n ?? 0;
}

export async function hasOpenConflict(
  db: SyncDatabase,
  entity: SyncEntity,
  key: string
): Promise<boolean> {
  const row = await db.getFirstAsync<{ n: number }>(
    'SELECT COUNT(*) AS n FROM sync_conflicts WHERE entity = ? AND key = ? AND resolved_at IS NULL',
    [entity, key]
  );
  return (row?.n ?? 0) > 0;
}

export type RecordConflictInput = {
  entity: SyncEntity;
  key: string;
  operationId: string | null;
  reason: SyncConflictReason;
  localData: JsonObject | null;
  remoteVersion: string | null;
  remoteDeleted: boolean | null;
  remoteData: JsonObject | null;
  now: number;
};

/**
 * Stores one open conflict per row. Re-recording a conflict for the same row
 * refreshes the remote snapshot but never deletes local data.
 */
export async function recordConflict(db: SyncDatabase, input: RecordConflictInput): Promise<void> {
  const existing = await db.getFirstAsync<{ id: number }>(
    `SELECT id FROM sync_conflicts
      WHERE entity = ? AND key = ? AND resolved_at IS NULL
      ORDER BY id DESC LIMIT 1`,
    [input.entity, input.key]
  );
  if (existing) {
    await db.runAsync(
      `UPDATE sync_conflicts
          SET operation_id = ?, reason = ?, local_data = ?, remote_version = ?,
              remote_deleted = ?, remote_data = ?, created_at = ?
        WHERE id = ?`,
      [
        input.operationId,
        input.reason,
        input.localData ? JSON.stringify(input.localData) : null,
        input.remoteVersion,
        input.remoteDeleted === null ? null : input.remoteDeleted ? 1 : 0,
        input.remoteData ? JSON.stringify(input.remoteData) : null,
        input.now,
        existing.id,
      ]
    );
    return;
  }
  await db.runAsync(
    `INSERT INTO sync_conflicts
       (entity, key, operation_id, reason, local_data, remote_version, remote_deleted, remote_data, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.entity,
      input.key,
      input.operationId,
      input.reason,
      input.localData ? JSON.stringify(input.localData) : null,
      input.remoteVersion,
      input.remoteDeleted === null ? null : input.remoteDeleted ? 1 : 0,
      input.remoteData ? JSON.stringify(input.remoteData) : null,
      input.now,
    ]
  );
}

type ConflictRow = {
  id: number;
  entity: string;
  key: string;
  operation_id: string | null;
  reason: string;
  local_data: string | null;
  current_setting: string | null;
  remote_version: string | null;
  remote_deleted: number | null;
  remote_data: string | null;
  created_at: number;
  resolved_at: number | null;
};

// A setting may be changed again after the collision (e.g. the last currency
// used). "Keep local" keeps the current value, not the historical snapshot.
// The same query is used when rendering and inside the resolution transaction.
const conflictSelect = `SELECT c.*, s.value AS current_setting FROM sync_conflicts c
  LEFT JOIN settings s ON c.entity = 'settings' AND c.key = s.key AND c.resolved_at IS NULL`;

function mapConflict(row: ConflictRow): SyncConflictRecord {
  return {
    id: row.id,
    entity: row.entity as SyncEntity,
    key: row.key,
    operationId: row.operation_id,
    reason: row.reason as SyncConflictReason,
    localData: row.entity === 'settings' && row.resolved_at === null
      ? (row.current_setting == null ? null : { value: row.current_setting })
      : parseJsonObject(row.local_data),
    remoteVersion: row.remote_version,
    remoteDeleted: row.remote_deleted === null ? null : row.remote_deleted === 1,
    remoteData: parseJsonObject(row.remote_data),
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
  };
}

export async function listConflicts(db: SyncDatabase, openOnly = true): Promise<SyncConflictRecord[]> {
  const rows = await db.getAllAsync<ConflictRow>(
    conflictSelect + (openOnly ? ' WHERE c.resolved_at IS NULL' : '') + ' ORDER BY c.id ASC',
    []
  );
  return rows.map(mapConflict);
}

export async function getConflict(db: SyncDatabase, id: number): Promise<SyncConflictRecord | null> {
  const row = await db.getFirstAsync<ConflictRow>(conflictSelect + ' WHERE c.id = ?', [id]);
  return row ? mapConflict(row) : null;
}

export async function markConflictResolved(
  db: SyncDatabase,
  id: number,
  now: number
): Promise<void> {
  await db.runAsync('UPDATE sync_conflicts SET resolved_at = ? WHERE id = ?', [now, id]);
}

/** Removes a conflict only when the caller intentionally resolved it. */
export async function deleteConflict(db: SyncDatabase, id: number): Promise<void> {
  await db.runAsync('DELETE FROM sync_conflicts WHERE id = ?', [id]);
}

export async function clearSyncState(db: SyncDatabase): Promise<void> {
  await db.execAsync(`
    DELETE FROM sync_outbox;
    DELETE FROM sync_dirty;
    DELETE FROM sync_shadow;
    DELETE FROM sync_conflicts;
    DELETE FROM sync_internal_guard;
  `);
}

const SETTINGS_PLACEHOLDERS = SYNCED_SETTING_KEYS.map(() => '?').join(', ');
const DEVICE_PLACEHOLDERS = DEVICE_SETTING_KEYS.map(() => '?').join(', ');

/** Retire legacy sync metadata inside the verified account's open transaction. */
export async function clearDeviceSettingSyncState(db: SyncDatabase, now: number): Promise<void> {
  const where = `entity = 'settings' AND key IN (${DEVICE_PLACEHOLDERS})`;
  for (const table of ['sync_dirty', 'sync_outbox', 'sync_shadow']) {
    await db.runAsync(`DELETE FROM ${table} WHERE ${where}`, [...DEVICE_SETTING_KEYS]);
  }
  await db.runAsync(
    `UPDATE sync_conflicts SET resolved_at = ? WHERE resolved_at IS NULL AND ${where}`,
    [now, ...DEVICE_SETTING_KEYS]
  );
}

/**
 * Marks every locally syncable record dirty. Only manual rates are included;
 * automatic rate cache rows stay device-local. Used when a fresh account
 * bootstraps against an empty server so its seeded defaults are uploaded.
 */
export async function markAllSyncableDirty(db: SyncDatabase): Promise<void> {
  for (const [entity, mapping] of Object.entries(ENTITY_MAPPINGS) as [
    SyncEntity,
    (typeof ENTITY_MAPPINGS)[SyncEntity],
  ][]) {
    if (entity === 'rates') {
      const rows = await db.getAllAsync<{ base: string; currency: string }>(
        'SELECT base, currency FROM rates WHERE manual = 1',
        []
      );
      for (const row of rows) await markDirty(db, entity, `${row.base}:${row.currency}`);
      continue;
    }
    if (entity === 'settings') {
      const rows = await db.getAllAsync<{ key: string }>(
        `SELECT key FROM settings WHERE key IN (${SETTINGS_PLACEHOLDERS})`,
        [...SYNCED_SETTING_KEYS]
      );
      for (const row of rows) await markDirty(db, entity, row.key);
      continue;
    }
    const rows = await db.getAllAsync<Record<string, SqlValue>>(
      `SELECT * FROM ${mapping.table}`,
      []
    );
    for (const row of rows) {
      await markDirty(db, entity, String(row.id));
    }
  }
}

/** Reset the cloud baseline while retaining this account's device preferences. */
export async function clearBusinessTables(db: SyncDatabase): Promise<void> {
  await db.execAsync(`
    DELETE FROM fund_entries;
    DELETE FROM funds;
    DELETE FROM transactions;
    DELETE FROM templates;
    DELETE FROM trips;
    DELETE FROM categories;
    DELETE FROM spheres;
    DELETE FROM rates;
  `);
  await db.runAsync(
    `DELETE FROM settings WHERE key NOT IN (${DEVICE_PLACEHOLDERS})`,
    [...DEVICE_SETTING_KEYS]
  );
}

export async function installCaptureGuard(db: SyncDatabase, reason: string): Promise<void> {
  await db.runAsync(
    `INSERT INTO sync_internal_guard (id, reason) VALUES (1, ?)
     ON CONFLICT(id) DO UPDATE SET reason = excluded.reason`,
    [reason]
  );
}

export async function removeCaptureGuard(db: SyncDatabase): Promise<void> {
  await db.runAsync('DELETE FROM sync_internal_guard WHERE id = 1', []);
}
