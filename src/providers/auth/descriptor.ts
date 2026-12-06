import type { CachedAccount } from './types';

/**
 * Minimal offline-resume descriptor. It deliberately contains no token, code,
 * session id or any other server secret; the real credential is the HttpOnly
 * cookie, which JavaScript cannot read.
 */
const STORAGE_KEY = 'trippocket.account.v1';

function isCachedAccount(value: unknown): value is CachedAccount {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.ownerId === 'string' &&
    item.ownerId.length > 0 &&
    item.ownerId.length <= 255 &&
    typeof item.name === 'string' &&
    typeof item.email === 'string'
  );
}

export function readCachedAccount(): CachedAccount | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isCachedAccount(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function writeCachedAccount(account: CachedAccount): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        ownerId: account.ownerId,
        name: account.name,
        email: account.email,
      })
    );
  } catch {
    // Storage may be blocked (Safari private mode, quota). The online gate still
    // works; only offline resume is unavailable.
  }
}

export function clearCachedAccount(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing else to clear.
  }
}

/** Test seam: never used by the UI outside module initialisation. */
export const ACCOUNT_DESCRIPTOR_KEY = STORAGE_KEY;
