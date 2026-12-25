import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { Pool, PoolClient } from 'pg';

export class StorageProtectionError extends Error {
  constructor() {
    super('Protected sync storage unavailable');
    this.name = 'StorageProtectionError';
  }
}

export function readWrappingKey(path: string): Buffer {
  if (!isAbsolute(path)) throw new StorageProtectionError();
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size !== 32 || (stat.mode & 0o077) !== 0) {
      throw new StorageProtectionError();
    }
    const key = readFileSync(fd);
    if (key.length !== 32) throw new StorageProtectionError();
    return key;
  } finally {
    closeSync(fd);
  }
}

// v1: random 96-bit nonce || ciphertext || 128-bit tag. Length-delimited
// context (JSON tuple) prevents ambiguity even when IDs contain punctuation.
function seal(key: Buffer, context: string[], plain: Buffer): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(JSON.stringify(['trippocket', 1, ...context])));
  const bytes = Buffer.concat([nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  return 'v1.' + bytes.toString('base64url');
}

function open(key: Buffer, context: string[], value: unknown): Buffer {
  try {
    if (typeof value !== 'string' || !value.startsWith('v1.')) throw new StorageProtectionError();
    const bytes = Buffer.from(value.slice(3), 'base64url');
    if (bytes.length < 29 || bytes.toString('base64url') !== value.slice(3)) {
      throw new StorageProtectionError();
    }
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12), { authTagLength: 16 });
    cipher.setAAD(Buffer.from(JSON.stringify(['trippocket', 1, ...context])));
    cipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]);
  } catch {
    throw new StorageProtectionError();
  }
}

export function keyCheck(key: Buffer): string {
  return seal(key, ['check'], Buffer.from('ok'));
}

// A SELECT holds ACCESS SHARE through the tenant transaction. The offline
// converter takes ACCESS EXCLUSIVE before it inspects or changes the mode.
export async function assertStorageMode(db: Pool | PoolClient, key: Buffer | null): Promise<void> {
  const result = await db.query<{ key_check: string }>('SELECT key_check FROM sync_protection');
  const row = result.rows[0];
  if (!row && !key) return;
  if (!row || !key || open(key, ['check'], row.key_check).toString() !== 'ok') {
    throw new StorageProtectionError();
  }
}

export class OwnerCipher {
  readonly #owner: string;
  readonly #key: Buffer;
  readonly #payload: Buffer;
  readonly #mac: Buffer;

  private constructor(owner: string, key: Buffer) {
    if (key.length !== 32) throw new StorageProtectionError();
    this.#owner = owner;
    this.#key = key;
    const derive = (purpose: string) => Buffer.from(
      hkdfSync('sha256', key, '', 'trippocket/v1/' + purpose, 32)
    );
    this.#payload = derive('payload');
    this.#mac = derive('fingerprints');
  }

  static generate(owner: string): OwnerCipher {
    return new OwnerCipher(owner, randomBytes(32));
  }

  static unwrap(owner: string, master: Buffer, wrapped: string): OwnerCipher {
    return new OwnerCipher(owner, open(master, ['owner', owner], wrapped));
  }

  static async create(client: PoolClient, owner: string, master: Buffer): Promise<OwnerCipher> {
    const cipher = OwnerCipher.generate(owner);
    await client.query('INSERT INTO sync_owner_keys (owner_id, wrapped_key) VALUES ($1,$2)',
      [owner, cipher.wrap(master)]);
    return cipher;
  }

  wrap(master: Buffer): string {
    return seal(master, ['owner', this.#owner], this.#key);
  }

  fingerprint(operationId: string, hash: string): string {
    return createHmac('sha256', this.#mac)
      .update(JSON.stringify([this.#owner, operationId, hash])).digest('hex');
  }

  encrypt(entity: string, id: string, version: string, data: unknown, seq?: string): string {
    return seal(this.#payload, [this.#owner, entity, id, version, seq ?? 'current'],
      Buffer.from(JSON.stringify(data)));
  }

  decrypt(entity: string, id: string, version: string, value: unknown, seq?: string): unknown {
    return JSON.parse(open(this.#payload, [this.#owner, entity, id, version, seq ?? 'current'], value)
      .toString('utf8')) as unknown;
  }
}

export async function loadCipher(client: PoolClient, owner: string, key: Buffer): Promise<OwnerCipher | null> {
  const result = await client.query<{ wrapped_key: string }>(
    'SELECT wrapped_key FROM sync_owner_keys WHERE owner_id = $1', [owner]);
  const row = result.rows[0];
  return row ? OwnerCipher.unwrap(owner, key, row.wrapped_key) : null;
}
