import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createTrustedProxyMatcher,
  normalizeIp,
  normalizeIpKey,
} from '../../src/lib/ip.js';

describe('client IP normalization', () => {
  it('normalizes IPv4-mapped IPv6 addresses', () => {
    assert.equal(normalizeIp('::ffff:127.0.0.1'), '127.0.0.1');
    assert.equal(normalizeIp('::ffff:10.1.2.3'), '10.1.2.3');
  });

  it('rejects malformed addresses', () => {
    assert.equal(normalizeIp('not-an-ip'), null);
    assert.equal(normalizeIp(''), null);
  });

  it('buckets IPv6 clients by /64 without merging distinct subnets', () => {
    assert.equal(
      normalizeIpKey('2001:db8:abcd:1234::1'),
      normalizeIpKey('2001:db8:abcd:1234:ffff::beef')
    );
    assert.notEqual(
      normalizeIpKey('2001:db8:abcd:1234::1'),
      normalizeIpKey('2001:db8:abcd:1235::1')
    );
    assert.equal(normalizeIpKey('203.0.113.5'), '203.0.113.5');
    assert.equal(normalizeIpKey('::ffff:203.0.113.5'), '203.0.113.5');
    assert.equal(normalizeIpKey('not-an-ip'), null);
    assert.equal(
      normalizeIpKey('2001:db8:abcd:1::1', 48),
      normalizeIpKey('2001:db8:abcd:ffff::1', 48)
    );
  });
});

describe('trusted proxy matcher', () => {
  it('trusts no address when the allowlist is empty', () => {
    const matcher = createTrustedProxyMatcher([]);
    assert.equal(matcher('127.0.0.1'), false);
    assert.equal(matcher('10.0.0.1'), false);
  });

  it('matches only explicit CIDRs', () => {
    const matcher = createTrustedProxyMatcher(['127.0.0.1', '10.0.0.0/8']);
    assert.equal(matcher('127.0.0.1'), true);
    assert.equal(matcher('10.4.5.6'), true);
    assert.equal(matcher('192.168.1.1'), false);
    assert.equal(matcher('not-an-ip'), false);
  });
});
