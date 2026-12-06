import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isOnLan, isPrivateIPv4, phoneDatabaseUrl, staticPath } from './phone-security';

test('phone test binding and peer checks reject public addresses and other subnets', () => {
  assert.equal(isPrivateIPv4('192.168.1.170'), true);
  for (const ip of ['0.0.0.0', '127.0.0.1', '8.8.8.8', '172.32.0.1', '::1']) {
    assert.equal(isPrivateIPv4(ip), false);
  }
  assert.equal(isOnLan('::ffff:192.168.1.20', '192.168.1.170', '255.255.255.0'), true);
  for (const ip of ['192.168.2.20', '8.8.8.8', undefined]) {
    assert.equal(isOnLan(ip, '192.168.1.170', '255.255.255.0'), false);
  }
});

test('phone database is always dedicated and local', () => {
  const url = new URL(phoneDatabaseUrl('postgres://runtime:fake@127.0.0.1:55433/trippocket?sslmode=require'));
  assert.equal(url.pathname, '/trippocket_test_phone');
  assert.equal(url.search, '');
  assert.equal(url.port, '55433');
  assert.throws(() => phoneDatabaseUrl('postgres://runtime:fake@example.com/trippocket_test'));
});

test('static serving cannot escape the export or read hidden/encoded paths', () => {
  for (const value of ['/../server/.env', '/%2e%2e/server/.env', '/.env', '/assets/.secret', '/a%00.js', '/a%5cb.js', '/%ZZ']) {
    assert.equal(staticPath('/export', value), null);
  }
  assert.equal(staticPath('/export', '/login/'), '/export/login/index.html');
  assert.equal(staticPath('/export', '/'), '/export/index.html');
  assert.equal(staticPath('/export', '/assets/a%20b.js?v=1'), '/export/assets/a b.js');
});
