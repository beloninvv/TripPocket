import assert from 'node:assert/strict';
import { it } from 'node:test';
import { enablePin, needsLock, pinKey, verifyPin } from '../../src/providers/auth/devicePin';

function store() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}

it('locks on minute boundary and fails closed on clock rollback', () => {
  assert.equal(needsLock(5000, 64_999), false);
  assert.equal(needsLock(5000, 65_000), true);
  assert.equal(needsLock(5000, 4000), true);
});

it('limits failures across reloads, handles leading zeroes, and requires the PIN to disable', async () => {
  const db = store();
  let time = 3_000_000;
  const now = () => time;
  await assert.rejects(enablePin(db, 'a', '１２３４'));
  await assert.rejects(enablePin(db, 'a', '01234'));
  await enablePin(db, 'a', '0123');
  const stored = JSON.parse(db.getItem(pinKey('a'))!);
  assert.deepEqual(Object.keys(stored).sort(), ['blockedUntil', 'failures', 'salt', 'verifier']);
  assert.match(stored.verifier, /^[0-9a-f]{64}$/);
  assert.equal(await verifyPin(db, 'b', '0123'), 'changed');
  db.setItem(pinKey('b'), JSON.stringify(stored));
  assert.equal(await verifyPin(db, 'b', '0123'), 'wrong');
  for (let i = 0; i < 4; i++) assert.equal(await verifyPin(db, 'a', '0000', true, now), 'wrong');
  assert.equal(await verifyPin(db, 'a', '0000', false, now), 'blocked');
  time += 29_999;
  assert.equal(await verifyPin(db, 'a', '0123', false, now), 'blocked');
  time++;
  assert.equal(await verifyPin(db, 'a', '0123', false, now), 'ok');
  assert.equal(JSON.parse(db.getItem(pinKey('a'))!).failures, 0);
  assert.equal(await verifyPin(db, 'a', '0123', true, now), 'ok');
  assert.equal(db.getItem(pinKey('a')), null);
  assert.ok(db.getItem(pinKey('b')));
});

it('rejects damaged records and never unlocks after concurrent changes', async () => {
  const db = store();
  await enablePin(db, 'a', '9988');
  const check = verifyPin(db, 'a', '9988');
  db.setItem(pinKey('a'), '{}');
  assert.equal(await check, 'changed');
  await assert.rejects(verifyPin(db, 'a', '9988'));
  assert.equal(db.getItem(pinKey('a')), '{}');
});
