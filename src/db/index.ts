import * as SQLite from 'expo-sqlite';
import { Platform } from 'react-native';

import {
  RAW_DATABASE,
  withReadLock,
  type SqlValue,
  type SyncDatabase,
  type SyncRunResult,
} from '../sync/db';
import { SyncAccountSuspendedError } from '../sync/errors';
import { runMigrations } from './migrations';

// Browser pilot data is separate from the native wallet.
const DB_NAME = Platform.OS === 'web' ? 'trippocket-web-pilot.db' : 'trippocket.db';

let dbInstance: SQLite.SQLiteDatabase | null = null;
let initPromise: Promise<SQLite.SQLiteDatabase> | null = null;
// Set by the account gate (`src/sync/account.ts`) after it opens an
// account-specific database. Repository reads/writes then operate on that
// account while the legacy wallet file stays untouched.
let activeOverride: SQLite.SQLiteDatabase | null = null;
// Once the account gate takes over, `getDb()` must never silently fall back to
// the legacy wallet while an account is open or suspended. Only an explicit
// `exitAccountMode()` (native/legacy hand-back) restores that fallback.
let accountMode = false;

/**
 * Wraps an account database so repository reads wait for queued writes to
 * settle. The shared expo-sqlite connection otherwise exposes uncommitted rows
 * from an in-progress pull-page transaction. The wrapper resolves back to the
 * raw connection for writes and transactions.
 */
function createReadGatedDatabase(db: SyncDatabase): SQLite.SQLiteDatabase {
  const wrapper: SyncDatabase = {
    [RAW_DATABASE]: db,
    execAsync(source: string): Promise<void> {
      return db.execAsync(source);
    },
    runAsync(sql: string, params: SqlValue[]): Promise<SyncRunResult> {
      return db.runAsync(sql, params);
    },
    getFirstAsync<T>(sql: string, params: SqlValue[]): Promise<T | null> {
      return withReadLock(() => db.getFirstAsync<T>(sql, params));
    },
    getAllAsync<T>(sql: string, params: SqlValue[]): Promise<T[]> {
      return withReadLock(() => db.getAllAsync<T>(sql, params));
    },
    withTransactionAsync(task: () => Promise<void>): Promise<void> {
      return db.withTransactionAsync(task);
    },
    closeAsync: db.closeAsync ? () => db.closeAsync!() : undefined,
  };
  return wrapper as unknown as SQLite.SQLiteDatabase;
}

/**
 * Инициализирует БД один раз: открывает файл (создаётся при первом запуске),
 * включает WAL и внешние ключи, применяет миграции.
 */
export async function initDatabase(): Promise<SQLite.SQLiteDatabase> {
  if (accountMode) throw new SyncAccountSuspendedError();
  if (dbInstance) return dbInstance;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const db = await SQLite.openDatabaseAsync(DB_NAME);
    // The browser OPFS VFS uses rollback journals; native keeps WAL.
    await db.execAsync(Platform.OS === 'web' ? 'PRAGMA journal_mode = DELETE;' : 'PRAGMA journal_mode = WAL;');
    await db.execAsync('PRAGMA foreign_keys = ON;');
    await runMigrations(db);
    dbInstance = db;
    return db;
  })();

  return initPromise;
}

/**
 * Указывает репозиториям работать с базой аккаунта. `null` возвращает
 * локальный кошелёк (`trippocket.db` / веб-пилот). Вызывается только
 * менеджером аккаунта после полной остановки предыдущего движка.
 */
export function setActiveDatabase(db: SyncDatabase | null): void {
  if (db) accountMode = true;
  // `null` suspends the account (during a switch or after close); it does not
  // restore the legacy wallet because a delayed repository call could then
  // write to the wrong database.
  activeOverride = db ? createReadGatedDatabase(db) : null;
}

/** Enters explicit account mode before the account file is opened. */
export function enterAccountMode(): void {
  accountMode = true;
  activeOverride = null;
}

/** Intentional hand-back to the legacy/native wallet (app gate only). */
export function exitAccountMode(): void {
  accountMode = false;
  activeOverride = null;
}

export function isAccountMode(): boolean {
  return accountMode;
}

/** Синхронный доступ к уже инициализированной БД (после initDatabase). */
export function getDb(): SQLite.SQLiteDatabase {
  if (activeOverride) return activeOverride;
  if (accountMode) throw new SyncAccountSuspendedError();
  if (!dbInstance) {
    throw new Error('Database not initialized — call initDatabase() first');
  }
  return dbInstance;
}

export { DB_NAME };
