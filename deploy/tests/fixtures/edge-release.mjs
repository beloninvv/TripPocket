// Run from test-edge-release.py on the isolated Docker edge network only.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';

const host = 'trippocket.test';
const ca = readFileSync('/trust.crt');
const funnel = process.env.EDGE === 'funnel';

// Emulate tailscaled's binary PROXY v2 header before the first HTTP byte.
// Only RFC 5737 and RFC 3849 example addresses, inside the disposable network.
function proxyAgent(client) {
  const agent = new http.Agent({ keepAlive: false });
  agent.createConnection = () => {
    const socket = net.createConnection(8944, 'funnel');
    const v6 = client.length === 16;
    socket.write(Buffer.concat([
      Buffer.from('0d0a0d0a000d0a515549540a21', 'hex'),
      Buffer.from(v6 ? [0x21, 0, 36] : [0x11, 0, 12]), client,
      v6 ? Buffer.from('20010db8000000000000000000000001', 'hex') : Buffer.from([192, 0, 2, 1]),
      Buffer.from([0xbb, 0x80, 1, 0xbb]),
    ]));
    return socket;
  };
  return agent;
}

function request(path, { tls = true, gzip = false, client = Buffer.from([192, 0, 2, 11]),
  hostname = host, forged, origin = 'https://' + host } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Host: hostname, 'Accept-Encoding': gzip ? 'gzip' : 'identity' };
    if (forged) Object.assign(headers, {
      Origin: origin, 'Content-Type': 'application/json', 'X-Forwarded-For': forged,
      'CF-Connecting-IP': forged, 'X-Real-IP': forged, 'X-Forwarded-Proto': 'http',
    });
    const service = funnel
      ? { hostname: 'funnel', port: 8944, agent: client ? proxyAgent(client) : false }
      : { hostname: 'direct', servername: host, port: tls ? 8443 : 8081, ca };
    const req = (tls && !funnel ? https : http).request({
      ...service, path, headers, method: forged ? 'POST' : 'GET',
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
    req.end(forged ? JSON.stringify({ email: 'nobody@trippocket.test' }) : undefined);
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
if (funnel) {
  assert.equal(redirect.status, 200);
  assert.equal((await request('/', { hostname: 'other.test' })).status, 421);
  await assert.rejects(request('/healthz', { client: null }), { code: 'ECONNRESET' });
  if (process.env.TEST_LIMITS === '1') {
    const otp = (client, n, origin) => request('/api/otp/request', { client, origin, forged: '198.51.100.' + n });
    for (const client of [Buffer.from([192, 0, 2, 14]), Buffer.from('20010db8000100000000000000000011', 'hex')]) {
      for (let i = 1; i <= 5; i++) {
        const reply = await otp(client, i);
        assert.equal(reply.status, 403);
        assert.equal(JSON.parse(reply.body).error, 'CHALLENGE_FAILED');
      }
      assert.equal((await otp(client, 6)).status, 429);
    }
    assert.equal((await otp(Buffer.from([192, 0, 2, 15]), 6)).status, 403);
    const foreign = await otp(Buffer.from([192, 0, 2, 15]), 7, 'https://other.test');
    assert.equal(foreign.status, 403);
    assert.equal(JSON.parse(foreign.body).error, 'FORBIDDEN_ORIGIN');
    console.log('ok: required PROXY, IPv4/IPv6 OTP limits, independent clients and host validation');
  }
} else {
  assert.ok([301, 308].includes(redirect.status));
  assert.equal(redirect.headers.location, 'https://' + host + '/login/?step=test');
}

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
console.log('ok:', process.env.EDGE, 'document isolation, challenge config and API access');

const worker = readFileSync('/export/service-worker.js', 'utf8');
const paths = JSON.parse(worker.match(/^const FILES = (.*);$/m)[1]);
const walletResources = JSON.parse(worker.match(/^const WALLET_RESOURCES = (.*);$/m)[1]);
assert.equal(paths.length, new Set(paths).size);
assert.ok(paths.includes('/manifest.json') && paths.includes('/apple-touch-icon.png'));
assert.ok(!paths.some(p => p.startsWith('/login/')), 'sign-in must stay network-only');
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
  if (path === '/manifest.json') {
    assert.match(headers['content-type'], /^application\/(?:manifest\+)?json\b/);
    assert.equal(JSON.parse(body).start_url, '/');
  }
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
