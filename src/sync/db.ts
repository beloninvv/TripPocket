/**
 * Minimal structural database interface used by the portable sync core.
 *
 * `expo-sqlite`'s `SQLiteDatabase` satisfies this shape (see
 * `src/sync/expo.ts`), and the node:sqlite test adapter implements it without
 * importing React Native or Expo. Keeping the core free of Expo imports makes
 * the module testable and keeps server/Node code out of the app bundle.
 */

export type SqlValue = string | number | null;

export type SyncRunResult = {
  changes: number;
  lastInsertRowId: number;
};

/** Marks a wrapper so transactions can use the underlying connection. */
export const RAW_DATABASE = Symbol('trippocket.rawDatabase');

export interface SyncDatabase {
  execAsync(source: string): Promise<void>;
  runAsync(sql: string, params: SqlValue[]): Promise<SyncRunResult>;
  getFirstAsync<T>(sql: string, params: SqlValue[]): Promise<T | null>;
  getAllAsync<T>(sql: string, params: SqlValue[]): Promise<T[]>;
  withTransactionAsync(task: () => Promise<void>): Promise<void>;
  closeAsync?(): Promise<void>;
  readonly [RAW_DATABASE]?: SyncDatabase;
}

export function unwrapDatabase(db: SyncDatabase): SyncDatabase {
  return db[RAW_DATABASE] ?? db;
}

/**
 * Serializes writes across the single SQLite connection used by the app.
 * `expo-sqlite`'s `withTransactionAsync` is deferred and may interleave
 * statements from other async callers, so every business mutation and every
 * remote apply must take this lock.
 */
let writeTail: Promise<unknown> = Promise.resolve();

export function withWriteLock<T>(task: () => Promise<T>): Promise<T> {
  const run = writeTail.then(task, task);
  // Keep the queue alive after failures without leaking the rejection.
  writeTail = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

/**
 * Waits until the currently queued writes settle. UI reads use this so a
 * transaction that applies a pull page cannot expose a half-applied page on a
 * shared SQLite connection. It only awaits the writes already queued at call
 * time; callers inside a write task must use the transaction handle instead.
 */
export function withReadLock<T>(task: () => Promise<T>): Promise<T> {
  const pending = writeTail;
  return pending.then(task, task);
}

/**
 * Waits until every write queued before this call settles. Account suspension
 * uses it before closing a handle so no repository mutation can race the close.
 */
export function flushWrites(): Promise<void> {
  const pending = writeTail;
  return pending.then(
    () => undefined,
    () => undefined
  );
}

export function runSerialized(
  db: SyncDatabase,
  sql: string,
  params: SqlValue[]
): Promise<SyncRunResult> {
  const raw = unwrapDatabase(db);
  return withWriteLock(() => raw.runAsync(sql, params));
}

/**
 * Runs `task` inside a serialized SQLite transaction and returns its result.
 * The callback receives the unwrapped connection; callers must run every
 * statement on it so a read-gated repository handle cannot deadlock while the
 * transaction is open.
 */
export function serializedTransaction<T>(
  db: SyncDatabase,
  task: (tx: SyncDatabase) => Promise<T>
): Promise<T> {
  const raw = unwrapDatabase(db);
  return withWriteLock(async () => {
    let result!: T;
    await raw.withTransactionAsync(async () => {
      result = await task(raw);
    });
    return result;
  });
}
