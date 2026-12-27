// Run from test-direct-release.py on the isolated Docker edge network only.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';

const host = 'trippocket.test';
const ca = readFileSync('/trust.crt');

function request(path, { tls = true, gzip = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = (tls ? https : http).get({
      hostname: 'direct', servername: host, port: tls ? 8443 : 8081, path, ca,
      headers: { Host: host, 'Accept-Encoding': gzip ? 'gzip' : 'identity' },
      signal: AbortSignal.timeout(10000),
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({
        status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks),
      }));
    });
    req.on('error', reject);
  });
}

// After container recreation Docker DNS and the listeners may take a moment.
async function waitForEdge() {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request('/login/?step=test', { tls: false });
    } catch (error) {
      if (attempt === 40 || !['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN'].includes(error.code)) {
        throw error;
      }
      await delay(250);
    }
  }
}

function sameFile(body, path) {
  const local = decodeURIComponent(path);
  assert.match(local, /^\/[^/]/);
  assert.ok(!local.split('/').includes('..'));
  assert.ok(body.equals(readFileSync('/export' + local)), 'Content mismatch for ' + path);
}

const redirect = await waitForEdge();
assert.ok([301, 308].includes(redirect.status));
assert.equal(redirect.headers.location, 'https://' + host + '/login/?step=test');

const routes = new Map([
  ['/healthz', 200], ['/readyz', 404], ['/api/auth-config', 200], ['/api/me', 401],
  ['/', 200], ['/settings', 200], ['/login/', 200], ['/login/login.js', 200], ['/service-worker.js', 200],
]);
for (const [path, status] of routes) {
  const { status: actual, headers, body } = await request(path);
  assert.equal(actual, status, path);
  assert.match(headers['strict-transport-security'], /max-age=[1-9]\d*/, path);
  assert.equal(headers['x-content-type-options'], 'nosniff', path);
  assert.match(headers['cache-control'], path === '/service-worker.js' ? /no-cache/ : /no-store/, path);
  if (path === '/' || path === '/settings' || path === '/login/') {
    const login = path === '/login/';
    sameFile(body, login ? '/login/index.html' : '/index.html');
    assert.equal(headers['cross-origin-opener-policy'], login ? 'unsafe-none' : 'same-origin');
    assert.equal(headers['cross-origin-embedder-policy'], login ? 'unsafe-none' : 'require-corp');
    const script = headers['content-security-policy'].split(';').find(d => d.trim().startsWith('script-src '));
    assert.ok(script?.includes(login ? 'https://challenges.cloudflare.com' : "'wasm-unsafe-eval'"));
    assert.doesNotMatch(script, /'unsafe-inline'|'unsafe-eval'/);
  } else if (path === '/api/auth-config') {
    const config = JSON.parse(body);
    assert.equal(config.challengeRequired, true);
    assert.equal(config.action, 'trippocket-otp');
    assert.ok(config.siteKey);
  } else if (path === '/login/login.js' || path === '/service-worker.js') {
    sameFile(body, path);
  }
}
console.log('ok: trusted HTTPS, redirect, document isolation, challenge config and API access');

const worker = readFileSync('/export/service-worker.js', 'utf8');
const paths = JSON.parse(worker.match(/^const FILES = (.*);$/m)[1]);
const walletResources = JSON.parse(worker.match(/^const WALLET_RESOURCES = (.*);$/m)[1]);
assert.equal(paths.length, new Set(paths).size);
assert.ok(Object.keys(walletResources).length >= 2 && Object.keys(walletResources).every(p => paths.includes(p)));
let bytes = 0;
let compressed = 0;
let wasm = 0;
for (const path of paths) {
  // The service worker rejects redirects, even when the final file is correct.
  const response = await request(path, { gzip: true });
  assert.equal(response.status, 200, path);
  const { headers } = response;
  let { body } = response;
  if (headers['content-encoding'] === 'gzip') {
    body = gunzipSync(body);
    compressed++;
  }
  sameFile(body, path);
  if (walletResources[path]) {
    assert.equal('sha256-' + createHash('sha256').update(body).digest('base64'), walletResources[path], path);
  }
  if (path.endsWith('.js')) assert.match(headers['content-type'], /javascript/, path);
  if (!path.endsWith('.html')) assert.doesNotMatch(headers['content-type'], /text\/html/i, path);
  if (path.startsWith('/_expo/static/') || path.startsWith('/assets/')) {
    assert.match(headers['cache-control'], /immutable/, path);
  }
  if (path.endsWith('.wasm')) {
    assert.match(headers['content-type'], /^application\/wasm\b/);
    wasm++;
  }
  bytes += body.length;
}
assert.ok(wasm && compressed);
console.log('ok: offline manifest', paths.length, 'files,', bytes, 'bytes,', compressed, 'gzip,', wasm, 'WASM');
