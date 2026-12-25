/** A local privacy screen, not an encryption key or a server credential. */
export const PIN_DELAY_MS = 60_000;
export const PIN_RECOVERY = 'trippocket.pin.recovery';
export const pinKey = (owner: string) => 'trippocket.pin.v1.' + owner;

type PinStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type RecordV1 = { salt: string; verifier: string; failures: number; blockedUntil: number };
export type PinResult = 'ok' | 'wrong' | 'blocked' | 'changed';

export function needsLock(hiddenAt: number, now: number): boolean {
  return now < hiddenAt || now - hiddenAt >= PIN_DELAY_MS;
}

function read(storage: PinStorage, key: string): RecordV1 | null {
  const raw = storage.getItem(key);
  if (raw === null) return null;
  const item = JSON.parse(raw);
  if (!item || typeof item.salt !== 'string' || !/^[0-9a-f]{32}$/.test(item.salt) ||
      typeof item.verifier !== 'string' || !/^[0-9a-f]{64}$/.test(item.verifier) ||
      !Number.isSafeInteger(item.failures) || item.failures < 0 ||
      !Number.isSafeInteger(item.blockedUntil) || item.blockedUntil < 0) {
    throw new Error('Invalid local lock');
  }
  return item;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (n) => n.toString(16).padStart(2, '0')).join('');
}

async function derive(pin: string, salt: string, owner: string): Promise<string> {
  if (!/^[0-9]{4}$/.test(pin)) throw new Error('Invalid code format');
  const enc = new TextEncoder();
  const material = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2', salt: enc.encode(pinKey(owner) + '.' + salt), iterations: 600_000, hash: 'SHA-256',
  }, material, 256);
  return hex(new Uint8Array(bits));
}

export async function enablePin(storage: PinStorage, owner: string, pin: string): Promise<void> {
  const key = pinKey(owner);
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  const verifier = await derive(pin, salt, owner);
  if (storage.getItem(key) !== null) throw new Error('Local lock already exists');
  storage.setItem(key, JSON.stringify({ salt, verifier, failures: 0, blockedUntil: 0 }));
}

export async function verifyPin(
  storage: PinStorage, owner: string, pin: string, disable = false, now = Date.now
): Promise<PinResult> {
  const key = pinKey(owner);
  const raw = storage.getItem(key);
  const item = read(storage, key);
  if (!item) return 'changed';
  if (item.blockedUntil > now()) return 'blocked';
  const verifier = await derive(pin, item.salt, owner);
  if (storage.getItem(key) !== raw) return 'changed';
  if (verifier !== item.verifier) {
    item.failures++;
    if (item.failures >= 5) item.blockedUntil = now() + Math.min(300_000, 30_000 * 2 ** (item.failures - 5));
    storage.setItem(key, JSON.stringify(item));
    return item.failures >= 5 ? 'blocked' : 'wrong';
  }
  if (disable) storage.removeItem(key);
  else if (item.failures) storage.setItem(key, JSON.stringify({ ...item, failures: 0, blockedUntil: 0 }));
  return 'ok';
}

export function remainingSeconds(storage: PinStorage, owner: string): number {
  return Math.max(0, Math.ceil(((read(storage, pinKey(owner))?.blockedUntil ?? 0) - Date.now()) / 1000));
}
