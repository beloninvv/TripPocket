import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { AccountIdentity } from '../../src/sync/identity';
import {
  assertWriteIdentity,
  captureWriteIdentity,
  installAccountWriteGuard,
  withWriteIdentity,
} from '../../src/services/accountGuard';

const ownerA: AccountIdentity = { ownerId: 'user_a', generation: 1 };
const ownerB: AccountIdentity = { ownerId: 'user_b', generation: 2 };

afterEach(() => {
  installAccountWriteGuard(null);
});

describe('account write guard', () => {
  it('is a no-op on native/legacy where no manager installed a guard', () => {
    assert.equal(captureWriteIdentity(), null);
    assertWriteIdentity(null);
    assertWriteIdentity(ownerA);
  });

  it('delegates the captured identity to the active manager', async () => {
    let assertCalls = 0;
    installAccountWriteGuard({
      getIdentity: () => ownerA,
      assertWritable: (expected) => {
        assertCalls += 1;
        assert.equal(expected, ownerA);
      },
    });

    assert.equal(captureWriteIdentity(), ownerA);
    const result = await withWriteIdentity(async (identity) => {
      assert.equal(identity, ownerA);
      return 'written';
    });
    assert.equal(result, 'written');
    assert.equal(assertCalls, 1);
  });

  it('propagates a stale-account rejection before the write', async () => {
    installAccountWriteGuard({
      getIdentity: () => ownerB,
      assertWritable: () => {
        throw new Error('ACCOUNT_CHANGED');
      },
    });

    assert.throws(() => assertWriteIdentity(ownerA), /ACCOUNT_CHANGED/);
    await assert.rejects(
      () => withWriteIdentity(async () => 'must not run'),
      /ACCOUNT_CHANGED/
    );
  });
});
