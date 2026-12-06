import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withReadLock, withWriteLock } from '../../src/sync/db';

describe('write/read serialization', () => {
  it('holds repository reads until already queued writes settle', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const order: string[] = [];

    const write = withWriteLock(async () => {
      order.push('write-start');
      await gate;
      order.push('write-end');
      return 'write';
    });
    let readStarted = false;
    const read = withReadLock(async () => {
      readStarted = true;
      order.push('read');
      return 'read';
    });

    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(order.includes('write-start'), true);
    assert.equal(readStarted, false, 'read must not run inside the open transaction');

    release();
    assert.equal(await write, 'write');
    assert.equal(await read, 'read');
    assert.deepEqual(order, ['write-start', 'write-end', 'read']);
  });

  it('keeps the write queue alive after a failed task', async () => {
    await assert.rejects(
      () =>
        withWriteLock(async () => {
          throw new Error('boom');
        }),
      /boom/
    );
    assert.equal(await withWriteLock(async () => 'after'), 'after');
    assert.equal(await withReadLock(async () => 'read-after'), 'read-after');
  });
});
