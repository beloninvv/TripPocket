import type { AccountIdentity } from '../sync/identity';

/**
 * App-level write guard.
 *
 * A screen captures the account identity when an asynchronous flow starts
 * (file picker, currency fetch, confirmation) and asserts it immediately
 * before the first database call. Native/legacy mode has no guard installed, so
 * this is a no-op there.
 */
type AccountWriteGuard = {
  getIdentity(): AccountIdentity | null;
  assertWritable(expected: AccountIdentity): void;
};

let guard: AccountWriteGuard | null = null;

export function installAccountWriteGuard(next: AccountWriteGuard | null): void {
  guard = next;
}

export function captureWriteIdentity(): AccountIdentity | null {
  return guard?.getIdentity() ?? null;
}

/** Throws `AccountIdentityMismatchError` if the account changed meanwhile. */
export function assertWriteIdentity(expected: AccountIdentity | null): void {
  if (!guard || expected === null) return;
  guard.assertWritable(expected);
}

/** Runs a write only while the captured account is still the active one. */
export async function withWriteIdentity<T>(
  task: (identity: AccountIdentity | null) => Promise<T>
): Promise<T> {
  const identity = captureWriteIdentity();
  assertWriteIdentity(identity);
  return task(identity);
}
