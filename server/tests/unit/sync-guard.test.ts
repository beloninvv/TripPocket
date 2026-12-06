import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SyncGuard } from '../../src/sync/guard.js';

function guard(overrides: Partial<ConstructorParameters<typeof SyncGuard>[0]> = {}) {
  let now = 1_000_000;
  const instance = new SyncGuard(
    {
      windowMs: 60_000,
      ownerLimit: 2,
      globalLimit: 100,
      maxInflightPerOwner: 1,
      maxInflight: 100,
      maxTrackedOwners: 16,
      ...overrides,
    },
    { now: () => now }
  );
  return {
    instance,
    advance(ms: number) {
      now += ms;
    },
  };
}

describe('SyncGuard', () => {
  it('enforces a per-owner fixed window and logs only the first rejection', () => {
    const { instance } = guard({ ownerLimit: 2, maxInflightPerOwner: 10 });
    const first = instance.admit('user_a');
    const second = instance.admit('user_a');
    const third = instance.admit('user_a');
    assert.equal(first.allowed, true);
    assert.equal(second.allowed, true);
    assert.equal(third.allowed, false);
    if (!third.allowed) {
      assert.equal(third.status, 429);
      assert.equal(third.reason, 'owner_rate');
      assert.equal(third.log, true);
    }
    first.release();
    second.release();
  });

  it('bounds concurrent work per owner and globally, then releases it', () => {
    const { instance } = guard({ ownerLimit: 10, maxInflightPerOwner: 1, maxInflight: 2 });
    const first = instance.admit('user_a');
    const second = instance.admit('user_a');
    assert.equal(first.allowed, true);
    assert.equal(second.allowed, false);
    if (!second.allowed) {
      assert.equal(second.status, 503);
      assert.equal(second.reason, 'owner_inflight');
    }

    const other = instance.admit('user_b');
    assert.equal(other.allowed, true);
    const third = instance.admit('user_c');
    assert.equal(third.allowed, false);
    if (!third.allowed) {
      assert.equal(third.reason, 'global_inflight');
    }

    first.release();
    const retry = instance.admit('user_a');
    assert.equal(retry.allowed, true);
    retry.release();
    other.release();
  });

  it('keeps inflight accounting across window boundaries', () => {
    const { instance, advance } = guard({ maxInflightPerOwner: 1 });
    const first = instance.admit('user_a');
    assert.equal(first.allowed, true);
    advance(60_000);
    const second = instance.admit('user_a');
    assert.equal(second.allowed, false);
    if (!second.allowed) assert.equal(second.reason, 'owner_inflight');
    first.release();
  });

  it('bounds the tracked owner map and sweeps stale entries', () => {
    const { instance, advance } = guard({ ownerLimit: 10, maxInflightPerOwner: 10, maxTrackedOwners: 2 });
    const a = instance.admit('a');
    const b = instance.admit('b');
    assert.equal(a.allowed, true);
    assert.equal(b.allowed, true);
    a.release();
    b.release();

    advance(60_000);
    const c = instance.admit('c');
    const d = instance.admit('d');
    assert.equal(c.allowed, true);
    assert.equal(d.allowed, true);
    assert.equal(instance.trackedOwnerCount(), 2);
  });
});
