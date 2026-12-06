import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runMigrations } from '../../../src/db/migrations';
import type { SyncDatabase } from '../../../src/sync/db';
import { ensureSyncSchema, setMeta } from '../../../src/sync/schema';
import { NodeSyncDatabase } from './nodeDatabase';

export async function tempDir(prefix = 'trippocket-sync-'): Promise<string> {
  return mkdtemp(path.join(tmpdir(), prefix));
}

export function dbPath(dir: string, name = 'account.db'): string {
  return path.join(dir, name);
}

export type LocalDbOptions = {
  owner?: string | null;
  bootstrap?: 'complete' | 'required';
};

/** Creates a real SQLite account database with production migrations. */
export async function createLocalDb(
  file: string,
  options: LocalDbOptions = {}
): Promise<NodeSyncDatabase> {
  const db = new NodeSyncDatabase(file);
  await runMigrations(db as unknown as Parameters<typeof runMigrations>[0]);
  await ensureSyncSchema(db);
  const owner = options.owner === undefined ? 'user_a' : options.owner;
  if (owner !== null) await setMeta(db, 'server_user_id', owner);
  if ((options.bootstrap ?? 'complete') === 'complete') {
    await setMeta(db, 'bootstrap_state', 'complete');
  }
  return db;
}

export function makeClock(start = 1_700_000_000_000): {
  now: () => number;
  advance: (ms: number) => void;
  set: (value: number) => void;
} {
  let value = start;
  return {
    now: () => value,
    advance: (ms) => {
      value += ms;
    },
    set: (next) => {
      value = next;
    },
  };
}

export function makeUuid(prefix = 'op'): () => string {
  let counter = 0;
  return () => `${prefix}-${++counter}`;
}

export async function insertSphere(
  db: SyncDatabase,
  id: string,
  overrides: Record<string, unknown> = {}
): Promise<void> {
  await db.runAsync(
    `INSERT INTO spheres (id, user_id, name, icon, monthly_limit, daily_limit, is_default, sort_order)
     VALUES (?, 'local', ?, ?, ?, ?, ?, ?)`,
    [
      id,
      String(overrides.name ?? id),
      (overrides.icon as string | null) ?? null,
      (overrides.monthly_limit as number | null) ?? null,
      (overrides.daily_limit as number | null) ?? null,
      Number(overrides.is_default ?? 0),
      Number(overrides.sort_order ?? 0),
    ]
  );
}

export async function insertCategory(
  db: SyncDatabase,
  id: string,
  overrides: Record<string, unknown> = {}
): Promise<void> {
  await db.runAsync(
    `INSERT INTO categories (id, user_id, name, icon, is_default, sort_order, kind, sphere_id)
     VALUES (?, 'local', ?, ?, ?, ?, ?, ?)`,
    [
      id,
      String(overrides.name ?? id),
      (overrides.icon as string | null) ?? null,
      Number(overrides.is_default ?? 0),
      Number(overrides.sort_order ?? 0),
      String(overrides.kind ?? 'expense'),
      (overrides.sphere_id as string | null) ?? null,
    ]
  );
}

export async function insertTrip(
  db: SyncDatabase,
  id: string,
  overrides: Record<string, unknown> = {}
): Promise<void> {
  await db.runAsync(
    `INSERT INTO trips (id, user_id, name, base_currency, budget, start_date, end_date, created_at)
     VALUES (?, 'local', ?, ?, ?, ?, ?, ?)`,
    [
      id,
      String(overrides.name ?? id),
      String(overrides.base_currency ?? 'EUR'),
      (overrides.budget as number | null) ?? null,
      (overrides.start_date as number | null) ?? null,
      (overrides.end_date as number | null) ?? null,
      Number(overrides.created_at ?? 1_700_000_000_000),
    ]
  );
}

export async function insertTransaction(
  db: SyncDatabase,
  id: string,
  overrides: Record<string, unknown> = {}
): Promise<void> {
  await db.runAsync(
    `INSERT INTO transactions
       (id, user_id, type, amount, currency, amount_home, rate_home, amount_base,
        rate_used, category_id, sphere_id, trip_id, note, one_time, spent_at, created_at)
     VALUES (?, 'local', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      String(overrides.type ?? 'expense'),
      Number(overrides.amount ?? 10),
      String(overrides.currency ?? 'RUB'),
      (overrides.amount_home as number | null) ?? 10,
      (overrides.rate_home as number | null) ?? 1,
      (overrides.amount_base as number | null) ?? null,
      (overrides.rate_used as number | null) ?? null,
      String(overrides.category_id ?? 'cat_1'),
      (overrides.sphere_id as string | null) ?? null,
      (overrides.trip_id as string | null) ?? null,
      (overrides.note as string | null) ?? null,
      Number(overrides.one_time ?? 0),
      Number(overrides.spent_at ?? 1_700_000_000_000),
      Number(overrides.created_at ?? 1_700_000_000_000),
    ]
  );
}

export async function insertTemplate(
  db: SyncDatabase,
  id: string,
  overrides: Record<string, unknown> = {}
): Promise<void> {
  await db.runAsync(
    `INSERT INTO templates (id, user_id, name, amount, currency, category_id, note, sort_order)
     VALUES (?, 'local', ?, ?, ?, ?, ?, ?)`,
    [
      id,
      String(overrides.name ?? id),
      (overrides.amount as number | null) ?? null,
      (overrides.currency as string | null) ?? null,
      String(overrides.category_id ?? 'cat_1'),
      (overrides.note as string | null) ?? null,
      Number(overrides.sort_order ?? 0),
    ]
  );
}

export async function insertRate(
  db: SyncDatabase,
  base: string,
  currency: string,
  rate: number,
  overrides: Record<string, unknown> = {}
): Promise<void> {
  await db.runAsync(
    `INSERT INTO rates (base, currency, rate, updated_at, manual)
     VALUES (?, ?, ?, ?, ?)`,
    [base, currency, rate, Number(overrides.updated_at ?? 1_700_000_000_000), Number(overrides.manual ?? 1)]
  );
}

export async function insertFund(
  db: SyncDatabase,
  id: string,
  overrides: Record<string, unknown> = {}
): Promise<void> {
  await db.runAsync(
    `INSERT INTO funds (id, user_id, name, currency, budget, goal, target_date, created_at)
     VALUES (?, 'local', ?, ?, ?, ?, ?, ?)`,
    [
      id,
      String(overrides.name ?? id),
      String(overrides.currency ?? 'RUB'),
      (overrides.budget as number | null) ?? null,
      (overrides.goal as number | null) ?? null,
      (overrides.target_date as number | null) ?? null,
      Number(overrides.created_at ?? 1_700_000_000_000),
    ]
  );
}

export async function insertFundEntry(
  db: SyncDatabase,
  id: string,
  fundId: string,
  overrides: Record<string, unknown> = {}
): Promise<void> {
  await db.runAsync(
    `INSERT INTO fund_entries (id, user_id, fund_id, type, amount, source, note, spent_at, created_at)
     VALUES (?, 'local', ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      fundId,
      String(overrides.type ?? 'deposit'),
      Number(overrides.amount ?? 100),
      (overrides.source as string | null) ?? 'me',
      (overrides.note as string | null) ?? null,
      Number(overrides.spent_at ?? 1_700_000_000_000),
      Number(overrides.created_at ?? 1_700_000_000_000),
    ]
  );
}

export async function setSetting(db: SyncDatabase, key: string, value: string): Promise<void> {
  await db.runAsync(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, value]
  );
}

export async function countRows(db: SyncDatabase, table: string): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`, []);
  return row?.n ?? 0;
}
