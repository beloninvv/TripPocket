import { assertSameOwner, bootstrapAccount, isBootstrapComplete } from './bootstrap';
import { serializedTransaction, flushWrites, type SyncDatabase } from './db';
import { SyncHttpError, SyncNetworkError, type SyncTransport } from './transport';
import { ensureSyncSchema, getMeta, initializeAccountOwner, setMeta } from './schema';
import { clearDeviceSettingSyncState } from './store';
import { settleMatchingSettings } from './settingMatches';
import { SyncEngine, type SyncEngineOptions } from './engine';
import {
  AccountIdentityMismatchError,
  assertAccountIdentity,
  type AccountIdentity,
} from './identity';
import type { AccountLock, AccountLockAdapter } from './lock';
import type { SyncConflictRecord, SyncConflictResolution, SyncCycleResult, SyncOutboxEntry, SyncStatus } from './types';

export const ACCOUNT_FILE_PREFIX = 'trippocket-account-';

export class SyncAccountMismatchError extends Error {
  constructor(
    readonly fileName: string,
    readonly storedOwner: string | null,
    readonly requestedOwner: string,
    readonly canRestore = false
  ) {
    super('Cannot verify ownership of this account database');
    this.name = 'SyncAccountMismatchError';
  }
}

/**
 * How a completed owner-bound account is opened.
 *
 * - `revalidate` (default) attempts `/api/me`; a pure network/5xx failure still
 *   opens the saved wallet offline, while a malformed response, 401 or another
 *   owner is surfaced and never disguised as offline.
 * - `trusted_offline` skips the network entirely. Only use it for an already
 *   completed file when the UI explicitly chooses offline mode.
 */
export type AccountResumePolicy = 'revalidate' | 'trusted_offline';

export type AccountDependencies = {
  /** Opens (or creates) a SQLite file. Relative names live in the app data dir. */
  openDatabase(fileName: string): Promise<SyncDatabase>;
  /** The web login gate can offer a separate file for the signed-in account. */
  allowServerCopy?: boolean;
  /** Runs the existing app migrations on the account file. */
  migrate(db: SyncDatabase): Promise<void>;
  /** Deterministic hash of the server user id, e.g. SHA-256 hex. */
  hashUserId(userId: string): Promise<string>;
  /**
   * Creates a transport irrevocably bound to one account owner. The account
   * gate calls this for every open; the transport never reads a mutable global
   * owner and never crosses accounts.
   */
  createTransport?: (serverUserId: string) => SyncTransport;
  /** Single-owner test hook. Must already be bound to the requested owner. */
  transport?: SyncTransport;
  now?: () => number;
  uuid?: () => string;
  /**
   * Strict single-writer lock held from before `openDatabase`/migrations/
   * bootstrap until the account handle is closed. Browser tabs must fail
   * closed; native may use `createNoopLockAdapter()` because it has one JS
   * context.
   */
  accountLock?: AccountLockAdapter;
  /**
   * Lets the repository layer follow the active account. Called with `null`
   * before closing a previous account (suspending `getDb`) and with the opened
   * database afterwards. The core never imports the Expo database singleton.
   */
  activateDatabase?: (db: SyncDatabase | null) => void;
  /** Switches `getDb()` into explicit account mode before the first open. */
  beginAccountMode?: () => void;
  /** Intentionally leaves explicit account mode (legacy/native hand-back). */
  endAccountMode?: () => void;
  resumePolicy?: AccountResumePolicy;
  pollIntervalMs?: number;
  maxBackoffMs?: number;
  pullPageLimit?: number;
  batchMaxOperations?: number;
  batchMaxBytes?: number;
};

/**
 * Deterministic, collision-resistant file name. The raw server owner id is
 * never part of the SQLite path.
 */
export function accountFileName(serverUserId: string, hashHex: string): string {
  if (!serverUserId) throw new Error('server user id is required');
  if (!/^[0-9a-f]{32,128}$/i.test(hashHex)) {
    throw new Error('account hash must be a hex digest of at least 128 bits');
  }
  return `${ACCOUNT_FILE_PREFIX}${hashHex.slice(0, 32).toLowerCase()}.db`;
}

function isTransientOpenFailure(error: unknown): boolean {
  if (error instanceof SyncNetworkError) return true;
  if (error instanceof SyncHttpError) {
    return error.status === 429 || error.status === 503 || error.status >= 500;
  }
  return false;
}

function resolveTransport(deps: AccountDependencies, serverUserId: string): SyncTransport {
  const transport = deps.createTransport
    ? deps.createTransport(serverUserId)
    : deps.transport;
  if (!transport) throw new Error('Account dependencies must provide a sync transport');
  if (transport.expectedOwner !== serverUserId) {
    throw new Error('Sync transport is bound to a different account');
  }
  return transport;
}

/** One open account file plus its engine. */
export class AccountSync {
  readonly serverUserId: string;
  readonly fileName: string;
  readonly db: SyncDatabase;
  readonly engine: SyncEngine;
  readonly identity: AccountIdentity;
  private closed = false;
  private closing: Promise<void> | null = null;
  private lock: AccountLock | null;

  constructor(options: {
    serverUserId: string;
    fileName: string;
    db: SyncDatabase;
    engine: SyncEngine;
    identity: AccountIdentity;
    lock: AccountLock | null;
  }) {
    this.serverUserId = options.serverUserId;
    this.fileName = options.fileName;
    this.db = options.db;
    this.engine = options.engine;
    this.identity = options.identity;
    this.lock = options.lock;
  }

  start(): void {
    if (this.closed) throw new Error('Account is closed');
    this.engine.start();
  }

  stop(): Promise<void> {
    return this.engine.stop();
  }

  runOnce(): Promise<SyncCycleResult> {
    if (this.closed) {
      return Promise.resolve({ state: 'idle', pushed: 0, pulled: 0, cursor: '0', error: 'account closed' });
    }
    return this.engine.runOnce();
  }

  getStatus(): Promise<SyncStatus> {
    return this.engine.getStatus();
  }

  getPendingOperations(): Promise<SyncOutboxEntry[]> {
    return this.engine.getPendingOperations();
  }

  getConflicts(openOnly = true): Promise<SyncConflictRecord[]> {
    return this.engine.getConflicts(openOnly);
  }

  resolveConflict(target: number | SyncConflictRecord, resolution: SyncConflictResolution): Promise<void> {
    return this.engine.resolveConflict(target, resolution);
  }

  /** Fails when a delayed UI write belongs to a previous/closed account. */
  assertIdentity(expected: AccountIdentity): void {
    if (this.closed) {
      throw new AccountIdentityMismatchError(expected, null);
    }
    assertAccountIdentity(this.identity, expected);
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.closing = this.closeOnce();
    return this.closing;
  }

  private async closeOnce(): Promise<void> {
    let firstError: unknown = null;
    try {
      await this.engine.close();
    } catch (error) {
      firstError = error;
    }
    // A repository write queued before suspension must settle before the
    // handle closes; repository code cannot silently retarget a new account.
    try {
      await flushWrites();
      await this.db.closeAsync?.();
    } catch (error) {
      firstError ??= error;
    } finally {
      const lock = this.lock;
      this.lock = null;
      if (lock) {
        try {
          await lock.release();
        } catch (error) {
          firstError ??= error;
        }
      }
    }
    if (firstError) throw firstError;
  }
}

export type OpenAccountOptions = {
  serverUserId: string;
  deps: AccountDependencies;
  /** Used by the manager to publish a stable account generation. */
  identity?: AccountIdentity;
  /**
   * Per-open override. The web gate uses `trusted_offline` only for an
   * already-completed cached owner when `/api/me` is unreachable; a normal
   * online open revalidates the session first.
   */
  resumePolicy?: AccountResumePolicy;
  /** Explicit choice on the error screen, only after an online owner check. */
  restoreFromServer?: boolean;
};

type SwitchOptions = Pick<OpenAccountOptions, 'resumePolicy' | 'restoreFromServer'>;

/** A missing user_version alone is insufficient proof that the file is new. */
async function inspectAccountFile(db: SyncDatabase) {
  const schema = await db.getFirstAsync<{ objects: number; meta: number | null }>(
    `SELECT count(*) AS objects, max(name='sync_meta' AND type='table') AS meta
     FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' AND name <> 'android_metadata'`, []
  );
  if (!schema) throw new Error('Cannot inspect account database');
  if (schema.meta) return { fresh: false, owner: await getMeta(db, 'server_user_id') };
  const version = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version', []);
  return { fresh: schema.objects === 0 && version?.user_version === 0, owner: null };
}

/**
 * Opens an account-specific database, applies migrations and the sync schema,
 * verifies the stored owner, performs bootstrap and returns a ready engine.
 *
 * The strict account lock is acquired before the file is opened and returned
 * with the account handle. Owner and bootstrap origin are persisted before any
 * network call, so a failed first bootstrap can be retried after reopening.
 * A completed owner-bound file can open offline; an incomplete/new one cannot.
 *
 * Failures leave no half-open engine: the database and lock are released and
 * calling this again retries cleanly.
 */
export async function openAccountSync(options: OpenAccountOptions): Promise<AccountSync> {
  const { deps, serverUserId } = options;
  const hash = await deps.hashUserId(serverUserId);
  let fileName = accountFileName(serverUserId, hash);
  const now = deps.now ?? Date.now;
  const resumePolicy = options.resumePolicy ?? deps.resumePolicy ?? 'revalidate';
  // Both files share the same lock, including across old and updated tabs.
  const lockName = `trippocket-account:${fileName}`;

  const lock = deps.accountLock ? await deps.accountLock.acquire(lockName) : null;
  let db: SyncDatabase | null = null;
  let committed = false;
  try {
    db = await deps.openDatabase(fileName);
    let file = await inspectAccountFile(db);
    if (!file.fresh && file.owner !== serverUserId) {
      // Never migrate, clear, rebind or upload a file of unknown ownership.
      if (!deps.allowServerCopy) throw new SyncAccountMismatchError(fileName, file.owner, serverUserId);
      const original = file;
      const originalName = fileName;
      await db.closeAsync?.();
      db = null;
      // Expo's web SQLite VFS limits paths to 64 bytes, including room
      // for a journal. Keep the full owner hash and shorten the prefix.
      fileName = originalName.replace(ACCOUNT_FILE_PREFIX, 'trippocket-copy-');
      db = await deps.openDatabase(fileName);
      file = await inspectAccountFile(db);
      if (file.fresh) {
        const online = resumePolicy === 'revalidate';
        if (!online || !options.restoreFromServer) {
          throw new SyncAccountMismatchError(originalName, original.owner, serverUserId, online);
        }
        await assertSameOwner(resolveTransport(deps, serverUserId), serverUserId);
      } else if (file.owner !== serverUserId) {
        // A second unverified file must never be recycled or replaced either.
        throw new SyncAccountMismatchError(fileName, file.owner, serverUserId);
      }
    }

    // Persist the owner before the first business migration. If the process
    // stops mid-install, the next launch can safely continue the same seed.
    const fresh = file.fresh;
    if (fresh) {
      await serializedTransaction(db, tx => initializeAccountOwner(tx, serverUserId));
    }

    await deps.migrate(db);
    await ensureSyncSchema(db);

    const storedOwner = await getMeta(db, 'server_user_id');
    if (storedOwner !== serverUserId) {
      throw new SyncAccountMismatchError(fileName, storedOwner, serverUserId);
    }
    if (await getMeta(db, 'bootstrap_origin') === null) {
      await serializedTransaction(db, tx => setMeta(tx, 'bootstrap_origin', 'existing_local'));
    }

    // Reconcile legacy settings before either bootstrap or offline resume.
    await serializedTransaction(db, async (tx) => {
      await clearDeviceSettingSyncState(tx, now());
      await settleMatchingSettings(tx, now());
    });

    const transport = resolveTransport(deps, serverUserId);
    let resumedOffline = false;

    if (await isBootstrapComplete(db)) {
      if (resumePolicy === 'revalidate') {
        try {
          await assertSameOwner(transport, serverUserId);
        } catch (error) {
          if (!isTransientOpenFailure(error)) throw error;
          resumedOffline = true;
        }
      } else {
        resumedOffline = true;
      }
    } else {
      await bootstrapAccount({
        db,
        transport,
        expectedUserId: serverUserId,
        now,
        fresh,
        pullPageLimit: deps.pullPageLimit,
      });
    }

    const engineOptions: SyncEngineOptions = {
      db,
      serverUserId,
      transport,
      now,
      uuid: deps.uuid,
      // The account-lifetime lock already serializes this tab. Do not take the
      // same lock again inside each cycle (that would self-deadlock).
      lock: undefined,
      pollIntervalMs: deps.pollIntervalMs,
      maxBackoffMs: deps.maxBackoffMs,
      pullPageLimit: deps.pullPageLimit,
      batchMaxOperations: deps.batchMaxOperations,
      batchMaxBytes: deps.batchMaxBytes,
      initialState: resumedOffline ? 'offline' : undefined,
      initialError: resumedOffline ? 'awaiting session revalidation' : undefined,
    };
    const engine = new SyncEngine(engineOptions);
    const identity = options.identity ?? { ownerId: serverUserId, generation: 1 };
    committed = true;
    return new AccountSync({
      serverUserId,
      fileName,
      db,
      engine,
      identity,
      lock,
    });
  } finally {
    if (!committed) {
      try {
        await db?.closeAsync?.();
      } finally {
        await lock?.release();
      }
    }
  }
}

/**
 * Serializes account switching for the app gate.
 *
 * Every call gets the result for the owner it requested: switches are queued
 * instead of one caller receiving another caller's in-flight result. Same
 * owner calls return the already active account. The previous engine is
 * stopped, queued writes settle and its handle is closed before the next file
 * is opened. A failed open leaves no current account and `getDb()` suspended.
 */
export class AccountSyncManager {
  private current: AccountSync | null = null;
  private currentIdentity: AccountIdentity | null = null;
  private serial: Promise<unknown> = Promise.resolve();
  private generation = 0;
  private closed = false;
  private closing: Promise<void> | null = null;

  constructor(private readonly deps: AccountDependencies) {}

  getCurrent(): AccountSync | null {
    return this.current;
  }

  getIdentity(): AccountIdentity | null {
    return this.currentIdentity;
  }

  /** UI helper: call before a write after any awaited work. */
  assertWritable(expected: AccountIdentity): void {
    assertAccountIdentity(this.currentIdentity, expected);
  }

  switchTo(
    serverUserId: string,
    options: SwitchOptions = {}
  ): Promise<AccountSync> {
    if (this.closed) return Promise.reject(new Error('Account manager is closed'));
    // Every call is queued behind previous switches. Returning the currently
    // active account immediately would be wrong while a switch to another
    // owner is already queued: the caller would hold a handle that is about to
    // close. Same-owner calls coalesce when they reach the front of the queue.
    const run = this.serial.then(
      () => this.doSwitch(serverUserId, options),
      () => this.doSwitch(serverUserId, options)
    );
    this.serial = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private async doSwitch(
    serverUserId: string,
    options: SwitchOptions = {}
  ): Promise<AccountSync> {
    if (this.closed) throw new Error('Account manager is closed');
    if (this.current?.serverUserId === serverUserId) return this.current;

    const previous = this.current;
    this.current = null;
    this.currentIdentity = null;
    this.deps.beginAccountMode?.();
    if (previous) {
      this.deps.activateDatabase?.(null);
      await previous.close();
    }

    const generation = this.generation + 1;
    const next = await openAccountSync({
      serverUserId,
      deps: this.deps,
      identity: { ownerId: serverUserId, generation },
      resumePolicy: options.resumePolicy,
      restoreFromServer: options.restoreFromServer,
    });
    this.generation = generation;
    this.current = next;
    this.currentIdentity = next.identity;
    // Existing repositories keep using `getDb()`; the account gate owns this
    // override and suspends it before opening another account.
    this.deps.activateDatabase?.(next.db);
    return next;
  }

  close(options: { resumeLegacy?: boolean } = {}): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.closing = this.closeOnce(options);
    return this.closing;
  }

  private async closeOnce(options: { resumeLegacy?: boolean }): Promise<void> {
    try {
      await this.serial;
    } catch {
      // A failed switch leaves no current account; close what is left.
    }
    const current = this.current;
    this.current = null;
    this.currentIdentity = null;
    this.deps.activateDatabase?.(null);
    if (current) await current.close();
    if (options.resumeLegacy) this.deps.endAccountMode?.();
  }
}
