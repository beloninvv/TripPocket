import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { OwnerCipher, readWrappingKey, StorageProtectionError } from '../../src/sync/protection.js';

it('accepts only a private, regular, 32-byte wrapping key file at an absolute path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trippocket-key-'));
  const path = join(dir, 'key');
  try {
    const key = randomBytes(32);
    writeFileSync(path, key, { mode: 0o600 });
    assert.deepEqual(readWrappingKey(path), key);
    assert.throws(() => readWrappingKey('relative'));
    symlinkSync(path, path + '.link');
    assert.throws(() => readWrappingKey(path + '.link'));
    chmodSync(path, 0o644);
    assert.throws(() => readWrappingKey(path), StorageProtectionError);
    chmodSync(path, 0o600);
    writeFileSync(path, key.toString('hex'));
    assert.throws(() => readWrappingKey(path), StorageProtectionError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('binds keys to owners and ciphertext to its record, version and journal position', () => {
  const master = randomBytes(32);
  const owner = 'a:b';
  const cipher = OwnerCipher.generate(owner);
  const wrapped = cipher.wrap(master);
  assert.throws(() => OwnerCipher.unwrap('b', master, wrapped), StorageProtectionError);
  assert.throws(() => OwnerCipher.unwrap(owner, randomBytes(32), wrapped), StorageProtectionError);
  const other = OwnerCipher.unwrap(owner, master, wrapped);
  const data = { amount: '11.30', note: '🍎' };
  const enc = () => cipher.encrypt('transactions', 'x', '1', data, '42');
  const value = enc();
  assert.notEqual(enc(), value);
  assert.deepEqual(other.decrypt('transactions', 'x', '1', value, '42'), data);
  for (const bad of [value.slice(0, -4), value + '!', 'v2.' + value.slice(3), data, null]) {
    assert.throws(() => other.decrypt('transactions', 'x', '1', bad, '42'), StorageProtectionError);
  }
  assert.throws(() => other.decrypt('transactions', 'x', '1', value), StorageProtectionError);
  assert.throws(() => other.decrypt('transactions', 'y', '1', value, '42'), StorageProtectionError);
  assert.throws(() => other.decrypt('transactions', 'x', '2', value, '42'), StorageProtectionError);
  assert.throws(() => other.decrypt('transactions', 'x', '1', value, '43'), StorageProtectionError);
  assert.throws(() => other.decrypt('templates', 'x', '1', value, '42'), StorageProtectionError);
  assert.notEqual(cipher.fingerprint('a', 'hash'), other.fingerprint('b', 'hash'));
});
