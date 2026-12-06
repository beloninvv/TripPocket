import { applyPullPage } from './apply';
import { serializedTransaction, type SyncDatabase } from './db';
import { SyncAccountChangedError, SyncBootstrapRequiredError } from './errors';
import { getMeta, setMeta } from './schema';
import {
  clearBusinessTables,
  clearSyncState,
  installCaptureGuard,
  markAllSyncableDirty,
  removeCaptureGuard,
} from './store';
import type { SyncTransport } from './transport';
import { SyncAuthError } from './transport';
import { validateMeResponse, validatePullResponse } from './wire';

export { SyncAccountChangedError, SyncBootstrapRequiredError };

export type BootstrapOptions = {
  db: SyncDatabase;
  transport: SyncTransport;
  expectedUserId: string;
  now: () => number;
  /** True when the account file was just created from migrations. */
  fresh: boolean;
  pullPageLimit?: number;
  signal?: AbortSignal;
};

export type BootstrapResult = {
  restoredFromCloud: boolean;
  ownerId: string;
};

export async function isBootstrapComplete(db: SyncDatabase): Promise<boolean> {
  return (await getMeta(db, 'bootstrap_state')) === 'complete';
}

/**
 * Establishes the first local state for an account.
 *
 * - The durable bootstrap origin is persisted *before* any network work, so a
 *   fresh seed stays a fresh seed when the first `/api/me` call fails and the
 *   file is reopened later.
 * - The server session is revalidated and must match the expected owner.
 * - An empty server keeps the migration defaults and enqueues them.
 * - A non-empty server replaces the freshly seeded local state with the cloud
 *   baseline, so migration defaults are never pushed over real data and
 *   deleted defaults are not resurrected.
 * - A pre-existing local database is never cleared silently; it requires an
 *   explicit import step in a later stage.
 *
 * A completed account is returned without touching the network so the caller
 * can open an existing owner-bound file offline. The engine revalidates the
 * session before it pushes or pulls.
 */
export async function bootstrapAccount(options: BootstrapOptions): Promise<BootstrapResult> {
  const { db, transport, expectedUserId, now } = options;
  if (transport.expectedOwner !== expectedUserId) {
    throw new Error('Sync transport is bound to a different account');
  }

  let origin = await getMeta(db, 'bootstrap_origin');
  if (origin === null) {
    origin = options.fresh ? 'fresh_seed' : 'existing_local';
    await serializedTransaction(db, (tx) => setMeta(tx, 'bootstrap_origin', origin as string));
  }

  if (await isBootstrapComplete(db)) {
    return { restoredFromCloud: false, ownerId: expectedUserId };
  }

  const ownerId = validateMeResponse(await transport.me(options.signal));
  if (ownerId !== expectedUserId) {
    throw new SyncAccountChangedError(expectedUserId, ownerId);
  }

  const state = await getMeta(db, 'bootstrap_state');
  if (state !== 'restoring') {
    const first = validatePullResponse(await transport.pull('0', 1, options.signal), '0');
    if (first.changes.length === 0) {
      await serializedTransaction(db, async (tx) => {
        await markAllSyncableDirty(tx);
        await setMeta(tx, 'pull_cursor', '0');
        await setMeta(tx, 'bootstrap_state', 'complete');
        await setMeta(tx, 'bootstrap_completed_at', String(now()));
      });
      return { restoredFromCloud: false, ownerId };
    }

    if (origin !== 'fresh_seed') {
      throw new SyncBootstrapRequiredError(
        'Existing local data must be imported explicitly before using this account'
      );
    }

    await serializedTransaction(db, async (tx) => {
      await installCaptureGuard(tx, 'bootstrap_reset');
      try {
        await clearBusinessTables(tx);
        await clearSyncState(tx);
      } finally {
        await removeCaptureGuard(tx);
      }
      await setMeta(tx, 'pull_cursor', '0');
      await setMeta(tx, 'bootstrap_state', 'restoring');
      await setMeta(tx, 'bootstrap_cleared', '1');
    });
  }

  let cursor = (await getMeta(db, 'pull_cursor')) ?? '0';
  const pageLimit = options.pullPageLimit ?? 100;
  for (;;) {
    const page = validatePullResponse(await transport.pull(cursor, pageLimit, options.signal), cursor);
    if (page.changes.length > 0) {
      await applyPullPage(db, page.changes, page.nextCursor, now());
    } else {
      await serializedTransaction(db, (tx) => setMeta(tx, 'pull_cursor', page.nextCursor));
    }
    cursor = page.nextCursor;
    if (!page.hasMore) break;
  }

  await serializedTransaction(db, async (tx) => {
    await setMeta(tx, 'bootstrap_state', 'complete');
    await setMeta(tx, 'bootstrap_completed_at', String(now()));
  });
  return { restoredFromCloud: true, ownerId };
}

/** Revalidates the session without touching local state. */
export async function assertSameOwner(
  transport: SyncTransport,
  expectedUserId: string,
  signal?: AbortSignal
): Promise<void> {
  if (transport.expectedOwner !== expectedUserId) {
    throw new Error('Sync transport is bound to a different account');
  }
  const ownerId = validateMeResponse(await transport.me(signal));
  if (ownerId !== expectedUserId) {
    throw new SyncAccountChangedError(expectedUserId, ownerId);
  }
}

export { SyncAuthError };
