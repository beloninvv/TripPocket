/**
 * Cross-tab single-writer lock adapters for an account database file.
 *
 * The lock is strict and held for the *entire* active account lifetime: it is
 * acquired before `open`/migrations/bootstrap and released only after the last
 * repository write and the SQLite handle close. There is deliberately no
 * localStorage lease, no TTL renewal and no fallback that lets two tabs believe
 * they own the same file.
 */

export class SyncLockBusyError extends Error {
  constructor(readonly name: string) {
    super('Another tab already owns this account');
    this.name = 'SyncLockBusyError';
  }
}

export class SyncLockUnsupportedError extends Error {
  constructor() {
    super('This browser cannot provide the single-writer account lock');
    this.name = 'SyncLockUnsupportedError';
  }
}

export interface AccountLock {
  release(): Promise<void>;
}

export interface AccountLockAdapter {
  acquire(name: string): Promise<AccountLock>;
}

export type NavigatorLock = unknown;

export type NavigatorLockManagerLike = {
  request(
    name: string,
    options: { mode: 'exclusive'; ifAvailable: true },
    callback: (lock: NavigatorLock | null) => Promise<void>
  ): Promise<unknown>;
};

/**
 * Web Locks adapter. `ifAvailable: true` makes a second tab fail immediately
 * with `SyncLockBusyError` instead of queueing behind the live writer. If the
 * browser has no Web Locks the adapter fails closed; there is no unsafe lease.
 */
export function createWebLockAdapter(
  manager: NavigatorLockManagerLike | null | undefined
): AccountLockAdapter {
  return {
    async acquire(name: string): Promise<AccountLock> {
      if (!manager || typeof manager.request !== 'function') {
        throw new SyncLockUnsupportedError();
      }
      return new Promise<AccountLock>((resolve, reject) => {
        let releaseWaiting!: () => void;
        let releaseFinished!: () => void;
        let released = false;
        const waiting = new Promise<void>((resolveWaiting) => {
          releaseWaiting = resolveWaiting;
        });
        // The browser frees a Web Lock only after the callback promise
        // settles. `release()` waits for that settlement so a second tab that
        // calls `acquire()` immediately afterwards is not told the lock is
        // still held by a callback that has already been released.
        const finished = new Promise<void>((resolveFinished) => {
          releaseFinished = resolveFinished;
        });
        const request = manager.request(
          name,
          { mode: 'exclusive', ifAvailable: true },
          async (lock) => {
            if (!lock) {
              reject(new SyncLockBusyError(name));
              return;
            }
            resolve({
              async release() {
                if (released) return;
                released = true;
                releaseWaiting();
                await finished;
              },
            });
            try {
              await waiting;
            } finally {
              releaseFinished();
            }
          }
        );
        void Promise.resolve(request).catch((error: unknown) => {
          reject(error instanceof Error ? error : new Error(String(error)));
        });
      });
    },
  };
}

/** Native has one JS context; the account lifetime still serializes operations. */
export function createNoopLockAdapter(): AccountLockAdapter {
  return {
    async acquire(): Promise<AccountLock> {
      return { async release() {} };
    },
  };
}

/** Runs a task while holding one account-lifetime lock. */
export async function withAccountLock<T>(
  adapter: AccountLockAdapter,
  name: string,
  task: () => Promise<T>
): Promise<T> {
  const lock = await adapter.acquire(name);
  try {
    return await task();
  } finally {
    await lock.release();
  }
}
