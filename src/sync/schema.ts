import { SYNCED_SETTING_KEYS, type SyncEntity } from './types';
import type { SyncDatabase } from './db';

/** Business tables captured by SQLite triggers, in dependency order. */
export const ENTITY_TABLES: Record<SyncEntity, string> = {
  spheres: 'spheres',
  categories: 'categories',
  trips: 'trips',
  transactions: 'transactions',
  templates: 'templates',
  rates: 'rates',
  funds: 'funds',
  fund_entries: 'fund_entries',
  settings: 'settings',
};

export const SYNC_SCHEMA_VERSION = 1;

const META_COLUMNS = '(key TEXT PRIMARY KEY, value TEXT NOT NULL)';

/** Call inside one transaction, on a proven empty account file only. */
export async function initializeAccountOwner(db: SyncDatabase, ownerId: string): Promise<void> {
  await db.execAsync(`CREATE TABLE sync_meta ${META_COLUMNS};`);
  await setMeta(db, 'server_user_id', ownerId);
  await setMeta(db, 'bootstrap_origin', 'fresh_seed');
}

const SETTINGS_LIST = SYNCED_SETTING_KEYS.map((key) => `'${key}'`).join(', ');

type TriggerSpec = {
  entity: SyncEntity;
  table: string;
  key: string;
  /** Extra SQL condition over NEW for insert/update. */
  insertFilter?: string;
  /** Extra SQL condition over OLD for delete. */
  deleteFilter?: string;
};

const TRIGGERS: TriggerSpec[] = [
  { entity: 'spheres', table: 'spheres', key: 'NEW.id' },
  { entity: 'categories', table: 'categories', key: 'NEW.id' },
  { entity: 'trips', table: 'trips', key: 'NEW.id' },
  { entity: 'transactions', table: 'transactions', key: 'NEW.id' },
  { entity: 'templates', table: 'templates', key: 'NEW.id' },
  {
    entity: 'rates',
    table: 'rates',
    key: "NEW.base || ':' || NEW.currency",
    insertFilter: 'NEW.manual = 1',
    deleteFilter: 'OLD.manual = 1',
  },
  { entity: 'funds', table: 'funds', key: 'NEW.id' },
  { entity: 'fund_entries', table: 'fund_entries', key: 'NEW.id' },
  {
    entity: 'settings',
    table: 'settings',
    key: 'NEW.key',
    insertFilter: `NEW.key IN (${SETTINGS_LIST})`,
    deleteFilter: `OLD.key IN (${SETTINGS_LIST})`,
  },
];

function captureBody(entity: SyncEntity, key: string): string {
  return `INSERT INTO sync_dirty(entity, key, generation)
    VALUES ('${entity}', ${key}, 1)
    ON CONFLICT(entity, key) DO UPDATE SET generation = sync_dirty.generation + 1;`;
}

function deleteBody(entity: SyncEntity, key: string): string {
  return `INSERT INTO sync_dirty(entity, key, generation)
    VALUES ('${entity}', ${key.replace(/NEW\./g, 'OLD.')}, 1)
    ON CONFLICT(entity, key) DO UPDATE SET generation = sync_dirty.generation + 1;`;
}

function captureTriggers(spec: TriggerSpec): string {
  const guard = 'NOT EXISTS (SELECT 1 FROM sync_internal_guard WHERE id = 1)';
  const insertWhen = spec.insertFilter ? `${guard} AND ${spec.insertFilter}` : guard;
  const deleteWhen = spec.deleteFilter ? `${guard} AND ${spec.deleteFilter}` : guard;
  const prefix = `sync_capture_${spec.entity}`;
  return `
    DROP TRIGGER IF EXISTS ${prefix}_insert;
    DROP TRIGGER IF EXISTS ${prefix}_update;
    DROP TRIGGER IF EXISTS ${prefix}_delete;
    CREATE TRIGGER ${prefix}_insert AFTER INSERT ON ${spec.table}
    WHEN ${insertWhen}
    BEGIN
      ${captureBody(spec.entity, spec.key)}
    END;
    CREATE TRIGGER ${prefix}_update AFTER UPDATE ON ${spec.table}
    WHEN ${insertWhen}
    BEGIN
      ${captureBody(spec.entity, spec.key)}
    END;
    CREATE TRIGGER ${prefix}_delete AFTER DELETE ON ${spec.table}
    WHEN ${deleteWhen}
    BEGIN
      ${deleteBody(spec.entity, spec.key)}
    END;
  `;
}

/**
 * Creates the account-local sync tables and mutation-capture triggers.
 *
 * Capture is trigger based so that mutations from existing repositories *and*
 * future direct-SQL imports are recorded atomically with the row change. A
 * trigger only skips capture while the engine has inserted the single
 * `sync_internal_guard` row inside a serialized apply transaction; it is not a
 * long-lived "sync in progress" flag and never spans an HTTP call.
 */
export async function ensureSyncSchema(db: SyncDatabase): Promise<void> {
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS sync_meta ${META_COLUMNS};

    CREATE TABLE IF NOT EXISTS sync_shadow (
      entity     TEXT NOT NULL,
      key        TEXT NOT NULL,
      version    TEXT NOT NULL,
      deleted    INTEGER NOT NULL DEFAULT 0,
      data       TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (entity, key)
    );

    CREATE TABLE IF NOT EXISTS sync_dirty (
      entity     TEXT NOT NULL,
      key        TEXT NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      PRIMARY KEY (entity, key)
    );

    CREATE TABLE IF NOT EXISTS sync_outbox (
      operation_id TEXT PRIMARY KEY,
      entity       TEXT NOT NULL,
      key          TEXT NOT NULL,
      kind         TEXT NOT NULL CHECK (kind IN ('put', 'delete')),
      base_version TEXT NOT NULL,
      data         TEXT,
      generation   INTEGER NOT NULL,
      status       TEXT NOT NULL CHECK (status IN ('pending', 'inflight')),
      attempts     INTEGER NOT NULL DEFAULT 0,
      last_error   TEXT,
      created_at   INTEGER NOT NULL,
      UNIQUE (entity, key)
    );

    CREATE TABLE IF NOT EXISTS sync_conflicts (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      entity         TEXT NOT NULL,
      key            TEXT NOT NULL,
      operation_id   TEXT,
      reason         TEXT NOT NULL,
      local_data     TEXT,
      remote_version TEXT,
      remote_deleted INTEGER,
      remote_data    TEXT,
      created_at     INTEGER NOT NULL,
      resolved_at    INTEGER,
      UNIQUE (entity, key, operation_id)
    );

    CREATE TABLE IF NOT EXISTS sync_internal_guard (
      id     INTEGER PRIMARY KEY CHECK (id = 1),
      reason TEXT NOT NULL
    );

    -- Private to this account file. These tables have no sync triggers.
    CREATE TABLE IF NOT EXISTS metrics_local (
      id INTEGER PRIMARY KEY CHECK (id=1),
      consent TEXT,
      since TEXT,
      revoke INTEGER NOT NULL,
      CHECK ((revoke=0 AND consent IS NOT NULL AND since IS NOT NULL)
          OR (revoke=1 AND consent IS NULL AND since IS NULL))
    );
    CREATE TABLE IF NOT EXISTS metrics_preferences (
      id INTEGER PRIMARY KEY CHECK (id=1),
      dismissed INTEGER NOT NULL DEFAULT 0,
      excluded INTEGER NOT NULL DEFAULT 0,
      registered_at INTEGER
    );
    INSERT OR IGNORE INTO metrics_preferences(id) VALUES(1);
    CREATE TABLE IF NOT EXISTS metrics_events (
      delivery TEXT NOT NULL PRIMARY KEY,
      day TEXT NOT NULL,
      platform TEXT NOT NULL,
      kind TEXT NOT NULL,
      lag INTEGER
    );
    -- Drain any unsent pre-upgrade days without inventing operation counts.
    CREATE TABLE IF NOT EXISTS metrics_queue (
      day TEXT PRIMARY KEY NOT NULL,
      sent INTEGER NOT NULL DEFAULT 0 CHECK (sent IN (0,1))
    );

    CREATE INDEX IF NOT EXISTS idx_sync_dirty_entity ON sync_dirty(entity);
    CREATE INDEX IF NOT EXISTS idx_sync_outbox_status ON sync_outbox(status);
    CREATE INDEX IF NOT EXISTS idx_sync_conflicts_open ON sync_conflicts(resolved_at);
  `);

  for (const spec of TRIGGERS) {
    await db.execAsync(captureTriggers(spec));
  }

  await db.runAsync(
    `INSERT INTO sync_meta (key, value) VALUES ('schema_version', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [String(SYNC_SCHEMA_VERSION)]
  );
  await db.runAsync(
    `INSERT INTO sync_meta (key, value) VALUES ('pull_cursor', '0')
     ON CONFLICT(key) DO NOTHING`,
    []
  );
}

/** Reads a sync metadata value. */
export async function getMeta(db: SyncDatabase, key: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>(
    'SELECT value FROM sync_meta WHERE key = ?',
    [key]
  );
  return row?.value ?? null;
}

export async function setMeta(db: SyncDatabase, key: string, value: string): Promise<void> {
  await db.runAsync(
    `INSERT INTO sync_meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, value]
  );
}
