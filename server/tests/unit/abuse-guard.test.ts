import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AbuseGuard, type AdmissionRejected } from '../../src/http/abuse-guard.js';

function guard(overrides: Partial<ConstructorParameters<typeof AbuseGuard>[0]> = {}) {
  const clock = { now: 1_000_000 };
  const instance = new AbuseGuard(
    {
      windowMs: 60_000,
      ipLimit: 10,
      globalLimit: 100,
      maxInflight: 10,
      maxTrackedIps: 32,
      ...overrides,
    },
    { now: () => clock.now }
  );
  return { instance, clock };
}

function reject(admission: ReturnType<AbuseGuard['admit']>): AdmissionRejected {
  assert.equal(admission.allowed, false);
  return admission as AdmissionRejected;
}

describe('AbuseGuard', () => {
  it('enforces a per-client fixed window and logs only the first rejection', () => {
    const { instance } = guard({ ipLimit: 2 });
    assert.equal(instance.admit('203.0.113.10').allowed, true);
    assert.equal(instance.admit('203.0.113.10').allowed, true);

    const first = reject(instance.admit('203.0.113.10'));
    assert.equal(first.status, 429);
    assert.equal(first.reason, 'ip_rate');
    assert.equal(first.log, true);
    assert.ok(first.retryAfterSeconds >= 1);

    const second = reject(instance.admit('203.0.113.10'));
    assert.equal(second.log, false, 'repeated rejections must not spam logs');

    // A different client retains its own budget.
    assert.equal(instance.admit('203.0.113.11').allowed, true);
  });

  it('keys IPv6 clients by subnet so address rotation does not bypass limits', () => {
    const { instance } = guard({ ipLimit: 1 });
    assert.equal(instance.admit('2001:db8:abcd:1::1').allowed, true);
    const sameSubnet = reject(instance.admit('2001:db8:abcd:1::9999'));
    assert.equal(sameSubnet.reason, 'ip_rate');

    assert.equal(instance.admit('2001:db8:abcd:2::1').allowed, true);
  });

  it('enforces the global budget across different clients', () => {
    const { instance } = guard({ globalLimit: 2 });
    assert.equal(instance.admit('203.0.113.20').allowed, true);
    assert.equal(instance.admit('203.0.113.21').allowed, true);
    const blocked = reject(instance.admit('203.0.113.22'));
    assert.equal(blocked.reason, 'global_rate');
    assert.equal(blocked.log, true);
  });

  it('bounds concurrent expensive work independently of request rate', () => {
    const { instance } = guard({ maxInflight: 1 });
    const first = instance.admit('203.0.113.30');
    assert.equal(first.allowed, true);
    assert.equal(instance.inflightCount(), 1);

    const busy = reject(instance.admit('203.0.113.31'));
    assert.equal(busy.status, 503);
    assert.equal(busy.reason, 'inflight');
    assert.equal(busy.retryAfterSeconds, 1);
    assert.equal(instance.inflightCount(), 1);

    if (first.allowed) first.release();
    first.release(); // idempotent
    assert.equal(instance.inflightCount(), 0);
    assert.equal(instance.admit('203.0.113.32').allowed, true);
  });

  it('keeps the tracked-client map bounded and sweeps stale windows', () => {
    const { instance, clock } = guard({ maxTrackedIps: 2, ipLimit: 1 });
    assert.equal(instance.admit('203.0.113.40').allowed, true);
    assert.equal(instance.admit('203.0.113.41').allowed, true);
    assert.equal(instance.trackedIpCount(), 2);

    const capacity = reject(instance.admit('203.0.113.42'));
    assert.equal(capacity.reason, 'ip_capacity');
    assert.equal(instance.trackedIpCount(), 2);

    clock.now += 60_000;
    assert.equal(instance.admit('203.0.113.42').allowed, true);
    assert.equal(instance.trackedIpCount(), 1);
  });

  it('resets counters in the next window', () => {
    const { instance, clock } = guard({ ipLimit: 1, globalLimit: 1 });
    assert.equal(instance.admit('203.0.113.50').allowed, true);
    assert.equal(reject(instance.admit('203.0.113.50')).reason, 'global_rate');

    clock.now += 60_000;
    assert.equal(instance.admit('203.0.113.50').allowed, true);
  });
});
