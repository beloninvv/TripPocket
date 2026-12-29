import * as Crypto from 'expo-crypto';
import * as SQLite from 'expo-sqlite';
import { Platform } from 'react-native';

import { runMigrations } from '../db/migrations';
import { enterAccountMode, exitAccountMode, setActiveDatabase } from '../db';
import {
  AccountSyncManager,
  type AccountDependencies,
} from './account';
import type { SyncDatabase } from './db';
import { createWebLockAdapter, type NavigatorLockManagerLike } from './lock';
import { createFetchTransport } from './transport';

async function openAccountDatabase(fileName: string): Promise<SyncDatabase> {
  const db = await SQLite.openDatabaseAsync(fileName);
  await db.execAsync(
    Platform.OS === 'web' ? 'PRAGMA journal_mode = DELETE;' : 'PRAGMA journal_mode = WAL;'
  );
  await db.execAsync('PRAGMA foreign_keys = ON;');
  return db;
}

async function hashUserId(userId: string): Promise<string> {
  return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, userId, {
    encoding: Crypto.CryptoEncoding.HEX,
  });
}

function browserLockManager(): NavigatorLockManagerLike | null {
  if (Platform.OS !== 'web') return null;
  const navigatorValue = globalThis.navigator as
    | { locks?: NavigatorLockManagerLike }
    | undefined;
  return navigatorValue?.locks ?? null;
}

/**
 * Platform adapter for the portable sync core.
 *
 * Web uses Web Locks for the whole account lifetime (strict single writer,
 * fenced by `ifAvailable`), and fails closed if the browser has no Web Locks.
 * Native has a single JS context, so it does not take a browser lock; the
 * account handle still serializes open/close itself.
 */
export function createAccountDependencies(
  overrides: Partial<AccountDependencies> = {}
): AccountDependencies {
  const isWeb = Platform.OS === 'web';
  return {
    openDatabase: openAccountDatabase,
    allowServerCopy: isWeb,
    migrate: async (db) => runMigrations(db as unknown as SQLite.SQLiteDatabase),
    hashUserId,
    createTransport: (serverUserId) =>
      createFetchTransport({ expectedOwner: serverUserId }),
    accountLock: isWeb ? createWebLockAdapter(browserLockManager()) : undefined,
    uuid: () => Crypto.randomUUID(),
    activateDatabase: (db) => setActiveDatabase(db),
    beginAccountMode: enterAccountMode,
    endAccountMode: exitAccountMode,
    ...overrides,
  };
}

/** App-gate entry point for account sync. */
export function createAccountSyncManager(
  overrides: Partial<AccountDependencies> = {}
): AccountSyncManager {
  return new AccountSyncManager(createAccountDependencies(overrides));
}
