import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { prepareCertificates } from './phone-certificates';
import { bonjourName, isOnLan, isPrivateIPv4, phoneDatabaseUrl, staticPath } from './phone-security';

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
  const passkey = new URL(phoneDatabaseUrl(url.toString(), true));
  assert.equal(passkey.pathname, '/trippocket_test_passkey');
  assert.equal(passkey.hostname, '127.0.0.1');
  assert.throws(() => phoneDatabaseUrl('postgres://runtime:fake@example.com/trippocket_test'));
  assert.throws(() => phoneDatabaseUrl('postgres://runtime:fake@example.com/trippocket_test', true));
});

test('only accepts a single Bonjour hostname label before adding .local', () => {
  assert.equal(bonjourName('QA-Notebook'), 'qa-notebook.local');
  for (const label of ['', '-invalid', 'invalid-', 'a.b', 'a:8443', 'app.local', 'a\n', '*', 'x'.repeat(64)]) {
    assert.throws(() => bonjourName(label));
  }
});

test('Bonjour uses an existing test CA with a separate DNS certificate and leaves IP tests intact', t => {
  const base = mkdtempSync(join(tmpdir(), 'trippocket-test-cert-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = join(base, 'bonjour');
  const name = bonjourName('QA-notebook');
  assert.throws(() => prepareCertificates(dir, name, base), /existing trusted/);
  const original = prepareCertificates(base, '192.168.1.20');
  const root = new X509Certificate(readFileSync(join(base, 'ca.pem')));
  const issued = prepareCertificates(dir, name, base);
  const certificate = new X509Certificate(issued.cert);
  assert.equal(certificate.checkHost(name), name);
  assert.equal(certificate.checkIP('192.168.1.20'), undefined);
  assert.equal(certificate.verify(root.publicKey), true);
  assert.equal(certificate.ca, false);
  assert.equal(new X509Certificate(readFileSync(issued.download)).fingerprint256, root.fingerprint256);
  assert.deepEqual(prepareCertificates(dir, name, base).cert, issued.cert);
  assert.throws(() => prepareCertificates(dir, 'other.example.com', base));
  assert.deepEqual(readFileSync(join(base, 'server.pem')), original.cert);
  assert.deepEqual(readFileSync(join(base, 'server.key')), original.key);
});

test('static serving cannot escape the export or read hidden/encoded paths', () => {
  for (const value of ['/../server/.env', '/%2e%2e/server/.env', '/.env', '/assets/.secret', '/a%00.js', '/a%5cb.js', '/%ZZ']) {
    assert.equal(staticPath('/export', value), null);
  }
  assert.equal(staticPath('/export', '/login/'), '/export/login/index.html');
  assert.equal(staticPath('/export', '/'), '/export/index.html');
  assert.equal(staticPath('/export', '/assets/a%20b.js?v=1'), '/export/assets/a b.js');
});
