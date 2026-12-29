import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { writePilotWorker } from '../../scripts/build-web-pilot.mjs';

const origin = 'https://pilot.invalid';
const old = 'trippocket-pilot-10b8a9a06627ddba3a2e';
const entry = '/_expo/static/js/web/entry-123.js';
const sqlite = '/_expo/static/js/web/worker-abc.js';
const wasm = '/assets/node_modules/expo-sqlite/sqlite.wasm';
const font = '/assets/@expo/icons.ttf';
const shell = '/index.html';
const mime = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8',
  ttf: 'font/ttf', wasm: 'application/wasm', json: 'application/json', png: 'image/png',
};
const policy = {
  'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp',
  'content-security-policy': "default-src 'self'",
};
const digest = body => 'sha256-' + createHash('sha256').update(body).digest('base64');

// Generate the actual script and tagged document without Expo or a shared export.
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'pilot-worker-'));
  try {
    const paths = [entry, sqlite, wasm, font, shell, '/manifest.json', '/apple-touch-icon.png',
      '/icon-192.png', '/icon-512.png', '/pwa-icon.png'];
    const bodies = new Map();
    for (const url of [...paths, '/login/index.html', '/login/login.js', '/_headers', '/_redirects']) {
      const file = join(dir, url);
      await mkdir(dirname(file), { recursive: true });
      const body = url === shell ? '<html><head></head></html>' : 'fixture ' + url;
      await writeFile(file, body);
      bodies.set(url, body);
    }
    const { version } = await writePilotWorker(dir, { headers: policy });
    bodies.set(shell, await readFile(join(dir, shell), 'utf8'));
    const code = await readFile(join(dir, 'service-worker.js'), 'utf8');
    return { code, paths, bodies, current: 'trippocket-pilot-' + version };
  } finally { await rm(dir, { recursive: true, force: true }); }
}
const { code, paths, bodies, current } = await fixture();

function response(url, { body = bodies.get(url), headers, status = 200, address = origin + url, redirected = false } = {}) {
  const result = new Response(body, {
    status, headers: { ...policy, 'content-type': mime[url.split('.').pop()], ...headers },
  });
  // Synthetic Response objects in Node have no URL. Model actual HTTP responses.
  return Object.defineProperties(result, { url: { value: address }, redirected: { value: redirected } });
}

function browser({ network = url => response(url), put = async () => {}, windows = () => [], active,
  stores = new Map(), timer = setTimeout, registration = { waiting: {}, active } } = {}) {
  const requests = [];
  const handlers = {};
  const actions = [];
  const caches = {
    keys: async () => [...stores.keys()],
    match: async (url, { cacheName }) => {
      const match = stores.get(cacheName)?.get(url);
      return match && !match.url ? match.clone() : match;
    },
    open: async name => {
      if (!stores.has(name)) stores.set(name, new Map());
      const files = stores.get(name);
      return {
        keys: async () => [...files.keys()].map(url => new Request(origin + url)),
        match: async url => files.get(url),
        put: async (url, value) => {
          await put(url, value);
          files.set(url, value);
          actions.push('put ' + url);
        },
      };
    },
    delete: async name => {
      actions.push('delete ' + name);
      return stores.delete(name);
    },
  };
  const self = {
    location: { origin }, registration,
    addEventListener(type, handler) { handlers[type] = handler; },
    clients: { matchAll: windows, claim: async () => actions.push('claim') },
    skipWaiting: async () => actions.push('skipWaiting'),
  };
  runInNewContext(code, {
    self, caches, URL, crypto, btoa, Response, TypeError, AbortController, setTimeout: timer, clearTimeout, MessageChannel, TransformStream,
    Request: class extends Request {
      constructor(url, init) { super(new URL(url, origin), init); }
    },
    fetch: async (request, init) => {
      if (typeof request === 'string') request = new Request(new URL(request, origin), init);
      requests.push(request);
      return network(new URL(request.url).pathname, request);
    },
  });
  function fire(name, fields) {
    let result;
    const waitUntil = promise => { result = promise; };
    handlers[name]({ ...fields, waitUntil, respondWith: waitUntil });
    return result;
  }
  return { stores, requests, actions, fire, install: () => fire('install') };
}

test('build emits deploy-compatible manifests and the exact tagged shell digest once', () => {
  const files = JSON.parse(code.match(/^const FILES = (.*);$/m)[1]);
  assert.deepEqual(files, [...paths].sort());
  assert.deepEqual(JSON.parse(code.match(/^const WALLET_RESOURCES = (.*);$/m)[1]),
    { [sqlite]: digest(bodies.get(sqlite)), [wasm]: digest(bodies.get(wasm)) });
  assert.deepEqual(JSON.parse(code.match(/^const INTEGRITY = (.*);$/m)[1]),
    Object.fromEntries(paths.map(url => [url, digest(bodies.get(url))])));
  assert.ok(code.includes("const CACHE = '" + current + "';"));
  assert.equal(code.split(digest(bodies.get(shell))).length, 2);
});

test('legacy cache needs no metadata, repairs missing and corrupt files and keeps the old wallet offline', async () => {
  const { stores, requests, install, fire, actions } = browser();
  const prior = new Map(paths.map(url => [url, response(url)]));
  prior.set(entry, response(entry, { body: 'same URL, old release' }));
  prior.delete(font);
  stores.set(old, prior);
  stores.set('trippocket-pilot-user', new Map([[font, response(font)]]));
  await install();
  assert.deepEqual(requests.map(r => new URL(r.url).pathname).sort(), [shell, entry, font].sort());
  assert.ok(requests.every(r => r.method === 'GET' && r.credentials === 'omit' && r.redirect === 'manual'));
  assert.equal(await prior.get(entry).text(), 'same URL, old release');
  assert.equal(prior.has(font), false);
  assert.equal(stores.get(current).size, paths.length);
  for (const url of paths) assert.equal(await stores.get(current).get(url).clone().text(), bodies.get(url));
  assert.equal(await (await fire('fetch', { request: { method: 'GET', url: origin + '/settings', mode: 'navigate' } })).text(),
    bodies.get(shell));
  for (const path of ['/login/', '/login/login.js', '/api/me', '/readyz', '/healthz']) {
    assert.equal(fire('fetch', { request: { method: 'GET', url: origin + path, mode: 'navigate' } }), undefined);
  }
  assert.ok(!actions.includes('skipWaiting'));
  await fire('activate');
  assert.ok(!stores.has(old) && stores.has(current) && stores.has('trippocket-pilot-user'));
});

test('rejects stale policy, MIME, URL and body even when prior keys match', async () => {
  const { stores, requests, install } = browser();
  const prior = new Map(paths.map(url => [url, response(url)]));
  prior.set(wasm, response(wasm, { headers: { 'content-type': 'application/octet-stream' } }));
  prior.set(sqlite, response(sqlite, { headers: { 'content-security-policy': 'old' } }));
  prior.set(font, response(font, { address: 'https://elsewhere.invalid' + font }));
  prior.set(entry, response(entry, { body: null }));
  prior.set('/manifest.json', response('/manifest.json', { redirected: true }));
  stores.set(old, prior);
  await install();
  assert.deepEqual(requests.map(r => new URL(r.url).pathname).sort(), [shell, wasm, sqlite, font, entry, '/manifest.json'].sort());
});

test('new shell policy refreshes static responses even for byte-identical assets', async () => {
  const headers = { 'content-security-policy': "default-src 'self'; base-uri 'none'" };
  const { stores, requests, install } = browser({ network: url => response(url, { headers }) });
  stores.set(old, new Map(paths.map(url => [url, response(url)])));
  await install();
  assert.equal(requests.length, paths.length);
  assert.equal(stores.get(current).get(sqlite).headers.get('content-security-policy'), headers['content-security-policy']);
  assert.equal(stores.get(old).get(sqlite).headers.get('content-security-policy'), policy['content-security-policy']);
});

for (const [label, url, fault] of [
  ['mixed shell', shell, { body: '<html>previous</html>' }],
  ['missing isolation', shell, { headers: { 'cross-origin-embedder-policy': 'unsafe-none' } }],
  ['mixed JavaScript', entry, { body: 'wrong bytes' }],
  ['stale SQLite worker CSP', sqlite, { headers: { 'content-security-policy': "script-src 'unsafe-eval'" } }],
  ['non-isolated SQLite worker', sqlite, { headers: { 'cross-origin-embedder-policy': 'unsafe-none' } }],
  ['HTML fallback', entry, { headers: { 'content-type': 'text/html' } }],
  ['wrong URL', entry, { address: origin + entry + '?other' }],
  ['redirect', entry, { redirected: true }],
  ['partial content', entry, { status: 206 }],
  ['HTTP error', entry, { status: 503 }],
  ['missing body', entry, { body: null }],
  ['invalid WASM', wasm, { body: 'corrupted' }],
  ['invalid WASM MIME', wasm, { headers: { 'content-type': 'text/plain' } }],
]) {
  test('failed install preserves old cache and never retries ' + label, async () => {
    const { stores, requests, install } = browser({ network: key => response(key, key === url ? fault : {}) });
    const prior = new Map([[shell, response(shell)]]);
    stores.set(old, prior);
    await assert.rejects(install(), /Invalid offline resource|Missing offline document isolation|Incompatible SQLite worker policy/);
    assert.deepEqual([...stores.keys()], [old]);
    assert.equal(stores.get(old), prior);
    assert.equal(requests.filter(r => r.url === origin + url).length, 1);
  });
}

test('one retry for a network failure, including a persistent failure', async () => {
  for (const transient of [true, false]) {
    let attempts = 0;
    const { stores, install } = browser({ network: url => {
      if (url === wasm && (++attempts === 1 || !transient)) throw new TypeError('network');
      return response(url);
    } });
    if (transient) await install();
    else await assert.rejects(install(), /network/);
    assert.equal(attempts, 2);
    assert.equal(stores.has(current), transient);
  }
});

test('bounded installation drains pending writes on storage failure before deleting its cache', async () => {
  let pending = 0;
  let peak = 0;
  const { actions, install, requests } = browser({ put: async url => {
    if (url === entry) throw new Error('quota');
    peak = Math.max(peak, ++pending);
    await delay(15);
    pending--;
  } });
  await assert.rejects(install(), /quota/);
  assert.equal(pending, 0);
  assert.ok(peak >= 1 && peak < 4);
  assert.equal(actions.at(-1), 'delete ' + current);
  assert.equal(requests.length, 5);
});

test('an interrupted install can be retried without replacing valid active files on failure', async () => {
  for (const version of [current, old]) {
    const { actions, stores, install } = browser({
      active: incumbent(version),
      network: url => version === current && url !== shell ? offline() : response(url),
    });
    const target = new Map([[entry, response(entry)]]);
    stores.set(current, target);
    if (version === current) {
      await assert.rejects(install(), /offline/);
      assert.deepEqual(actions, []);
      assert.equal(stores.get(current), target);
    } else {
      await install();
      assert.equal(stores.get(current).size, paths.length);
    }
  }
});

test('missing files before activation prevent deletion of the previous cache', async () => {
  const { stores, actions, install, fire } = browser();
  stores.set(old, new Map());
  await install();
  stores.get(current).delete(wasm);
  await assert.rejects(fire('activate'), /Incomplete/);
  assert.ok(stores.has(old) && !actions.includes('claim'));
});

test('old client sees exact readiness, requires permission and a stable set of windows', async () => {
  const source = { type: 'window', url: origin + '/', id: 'source' };
  let windows = [source];
  const { stores, actions, install, fire } = browser({ windows: () => windows });
  await install();
  const status = async ready => {
    let reply;
    await fire('message', { data: { type: 'OFFLINE_STATUS' }, ports: [{ postMessage: value => { reply = value; } }] });
    assert.equal(reply.ready, ready);
    assert.equal(reply.version, current);
  };
  const replies = [];
  const update = () => fire('message', { source, data: { type: 'REQUEST_UPDATE' }, ports: [{
    postMessage(data) {
      replies.push(data);
      if (data === 'UPDATE_INCOMPLETE') return;
      assert.equal(data, 'CONFIRM_UPDATE');
      this.onmessage({ data: 'APPLY_UPDATE' });
    },
    close() {},
  }] });
  await status(true);
  stores.get(current).delete(wasm);
  await status(false);
  await update();
  assert.ok(!actions.includes('skipWaiting'));
  assert.deepEqual(replies, ['UPDATE_INCOMPLETE']);
  assert.ok(stores.get(current).has(wasm));
  const other = { ...source, id: 'other', postMessage({ type }, [port]) {
    assert.equal(type, 'CHECK_PASSIVE_TAB');
    port.postMessage('BUSY');
    port.close();
  } };
  windows = [source, other];
  await update();
  assert.ok(!actions.includes('skipWaiting'));
  other.postMessage = (_, [port]) => {
    windows = [...windows, { ...source, id: 'new' }];
    port.postMessage('NO_WALLET');
    port.close();
  };
  await update();
  assert.ok(!actions.includes('skipWaiting'));
  windows = [source];
  await update();
  assert.equal(actions.at(-1), 'skipWaiting');
});

const oldChunk = '/_expo/static/js/web/[id]-1234567890abcdef1234567890abcdef.js';
const oldFont = '/assets/node_modules/@expo/icons/MaterialIcons.1234567890abcdef1234567890abcdef.ttf';
const oldWasm = '/assets/node_modules/expo-sqlite/web/wa-sqlite.0123456789abcdef0123456789abcdef.wasm';
const waiting = 'trippocket-pilot-0123456789abcdef0123';

function incumbent(version, integrity, ready = true) {
  return { postMessage(data, [port]) {
    assert.equal(data.type, 'OFFLINE_STATUS');
    port.postMessage({ version, ready, integrity });
    port.close();
  } };
}

function previousBuild(legacy = false) {
  const prior = new Map(paths.filter(url => ![entry, wasm].includes(url)).map(url => [url, bodies.get(url)]));
  prior.set(shell, bodies.get(shell).replace(current.slice(-20), old.slice(-20)));
  prior.set('/manifest.json', 'old manifest');
  prior.set(oldChunk, 'old chunk');
  prior.set(oldWasm, 'old wasm');
  prior.set(oldFont, 'old font');
  const files = new Map([...prior].map(([url, body]) => [url, response(url, { body })]));
  const integrity = Object.fromEntries([...prior].map(([url, body]) => [url, digest(body)]));
  const active = incumbent(old, legacy ? undefined : integrity);
  const stores = new Map([[old, files], [waiting, new Map()]]);
  return { stores, active, files, prior };
}

const get = (fire, url, fields = {}) => fire('fetch', { request: {
  method: 'GET', url: origin + url, destination: '', headers: new Headers(), ...fields,
} });
const navigate = fire => get(fire, '/settings', { mode: 'navigate', destination: 'document' });
const offline = () => { throw new TypeError('offline'); };
async function status(fire, source) {
  let reply;
  await fire('message', { source, data: { type: 'OFFLINE_STATUS' }, ports: [{ postMessage: value => { reply = value; } }] });
  return { ...reply };
}

for (const legacy of [true, false]) {
  test('delayed reload keeps only the active predecessor across restarts, legacy=' + legacy, async () => {
    const { stores, active, files } = previousBuild(legacy);
    const { install } = browser({ stores, active });
    await install();
    assert.ok(stores.has(waiting) && stores.has(old));
    await browser({ stores }).fire('activate');
    assert.ok(!stores.has(waiting) && stores.has(old) && stores.has(current));
    const { fire, requests } = browser({ stores, network: offline });
    assert.equal(await (await navigate(fire)).clone().text(), bodies.get(shell));
    assert.equal(await (await get(fire, '/manifest.json')).clone().text(), bodies.get('/manifest.json'));
    assert.equal(await (await get(fire, oldChunk, { destination: 'script' })).clone().text(), 'old chunk');
    assert.equal(await (await get(fire, oldWasm)).clone().text(), 'old wasm');
    for (const [url, fields] of [
      [oldChunk, { mode: 'navigate' }], [oldChunk, { method: 'POST' }],
      [oldChunk, { headers: new Headers({ Authorization: 'test' }) }],
      [oldChunk + '?private', {}], [oldWasm, { destination: 'document' }],
      ['/_expo/static/js/web/private.js', {}], ['/api/me', {}], ['/login/index.html', {}],
    ]) assert.equal(get(fire, url, fields), undefined, url);
    assert.equal(requests.length, 0);
    for (const fault of [
      { address: origin + '/wrong.js' }, { headers: { 'content-type': 'text/html' } },
      { headers: { 'content-security-policy': 'old' } }, { body: 'poisoned' },
    ]) {
      files.set(oldChunk, response(oldChunk, { body: 'old chunk', ...fault }));
      await assert.rejects(get(fire, oldChunk), /offline/);
    }
  });
}

test('A active, B waiting, A offered again supersedes B without mutating A', async () => {
  const target = new Map(paths.map(url => [url, response(url)]));
  const stores = new Map([[current, target], [waiting, new Map()]]);
  const { install, fire, actions, requests } = browser({ stores, active: incumbent(current) });
  await install();
  assert.deepEqual(actions, []);
  assert.equal(requests.length, 1);
  assert.ok(stores.has(waiting));
  await fire('activate');
  assert.equal(stores.get(current), target);
  assert.equal(stores.has(waiting), false);
  assert.deepEqual(await status(fire), { ready: true, version: current });
});

test('same-name rollback fills only missing A files and preserves the predecessor and waiting B', async () => {
  const missing = [shell, wasm, entry];
  const target = new Map(paths.filter(url => !missing.includes(url)).map(url => [url, response(url)]));
  const healthy = new Map(target);
  const pending = new Map([[wasm, response(wasm)], [entry, response(entry, { body: 'B' })]]);
  const key = 'trippocket-predecessor-' + current.slice(-20);
  const marker = new Response(JSON.stringify({ version: old, ready: true }));
  const stores = new Map([[current, target], [waiting, pending], [key, new Map([['/.previous-build', marker]])]]);
  const { install, fire, actions, requests } = browser({ stores, active: incumbent(current, undefined, false) });
  await install();
  assert.deepEqual(requests.map(r => new URL(r.url).pathname), [shell, entry]);
  assert.deepEqual(actions.sort(), missing.map(url => 'put ' + url).sort());
  assert.equal(stores.get(current), target);
  assert.equal(stores.get(key).get('/.previous-build'), marker);
  assert.equal(stores.get(waiting), pending);
  for (const [url, original] of healthy) assert.equal(target.get(url), original);
  for (const url of missing) assert.equal(await target.get(url).clone().text(), bodies.get(url));
  await fire('activate');
  assert.equal(stores.has(waiting), false);
  assert.deepEqual(await status(fire), { ready: true, version: current });
});

test('same-name rollback cannot substitute wrong bytes, a different policy or a partial cache', async () => {
  for (const failure of ['digest', 'policy', 'eviction']) {
    const target = new Map(paths.filter(url => url !== wasm).map(url => [url, response(url)]));
    const stores = new Map([[current, target], [waiting, new Map()]]);
    const { install, actions } = browser({
      stores, active: incumbent(current, undefined, false),
      network(url) {
        if (url === wasm && failure === 'digest') return response(url, { body: 'not A' });
        if (url === wasm && failure === 'policy') return response(url, { headers: { 'content-security-policy': 'stale' } });
        return response(url);
      },
      put() { if (failure === 'eviction') target.delete(entry); },
    });
    await assert.rejects(install(), /Invalid|Incompatible|Incomplete/);
    assert.ok(!actions.some(action => action.startsWith('delete ')));
    assert.ok(stores.has(waiting) && stores.get(current) === target);
    if (failure !== 'eviction') assert.ok(!target.has(wasm));
  }
});

test('same-name rollback fails closed for corrupt bytes, changed policy or an unreachable active worker', async () => {
  for (const fault of ['body', 'policy', 'unavailable', 'missing status', 'partial damage']) {
    const target = new Map(paths.map(url => [url, response(url)]));
    if (fault === 'partial damage') target.delete(entry);
    if (fault === 'body' || fault === 'partial damage') target.set(wasm, response(wasm, { body: 'wrong' }));
    if (fault === 'policy') target.set(shell, response(shell, { headers: { 'content-security-policy': 'wrong' } }));
    const ready = fault === 'missing status' ? null : fault !== 'partial damage';
    const active = fault === 'unavailable' ? { postMessage() { throw new Error('unavailable'); } } : incumbent(current, undefined, ready);
    const { install, actions, stores } = browser({ active });
    stores.set(current, target);
    await assert.rejects(install(), /active cache/);
    assert.deepEqual(actions, []);
    assert.equal(stores.get(current), target);
  }
});

for (const loss of ['wasm', 'cache']) {
  test('eviction before activation uses one complete previous release until repair, loss=' + loss, async () => {
    const { stores, active, prior, files } = previousBuild(loss === 'wasm');
    await browser({ stores, active }).install();
    if (loss === 'wasm') stores.get(current).delete(wasm);
    else stores.delete(current);
    let online = false;
    const { fire, actions } = browser({ stores, network: url => online ? response(url) : offline() });
    await fire('activate');
    assert.ok(actions.includes('claim'));
    assert.deepEqual(await status(fire), { ready: false, version: current });
    assert.equal(await (await navigate(fire)).clone().text(), prior.get(shell));
    assert.equal(await (await get(fire, '/manifest.json')).clone().text(), 'old manifest');
    assert.equal(await (await get(fire, oldChunk)).clone().text(), 'old chunk');
    assert.equal(await (await get(fire, oldWasm)).clone().text(), 'old wasm');
    if (loss === 'cache') assert.equal((await get(fire, entry)).type, 'error');
    else assert.equal(await (await get(fire, entry)).clone().text(), bodies.get(entry));
    for (const url of [oldFont, oldFont.replace('@', '%40')]) {
      assert.equal(await (await get(fire, url, { destination: 'font' })).clone().text(), 'old font');
    }
    const unknownFont = oldFont.replace('MaterialIcons', 'Other');
    files.set(unknownFont, response(unknownFont, { body: 'not in manifest' }));
    assert.equal((await get(fire, unknownFont, { destination: 'font' })).type, 'error');
    for (const url of [oldFont + '?account', '/api' + oldFont, '/login' + oldFont]) {
      assert.equal(get(fire, url, { destination: 'font' }), undefined);
    }
    const messages = [];
    const source = { type: 'window', postMessage: data => messages.push({ ...data }) };
    assert.deepEqual(await status(fire, source), { ready: false, version: current });
    assert.deepEqual(messages, []);
    online = true;
    assert.deepEqual(await status(fire, source), { ready: false, version: current });
    assert.deepEqual(await status(fire, source), { ready: true, version: current });
    assert.deepEqual(messages, [{ type: 'OFFLINE_REPAIRED', version: current }]);
    assert.equal(await (await get(fire, '/manifest.json')).clone().text(), 'old manifest');
    assert.equal(await (await navigate(fire)).clone().text(), bodies.get(shell));
    assert.equal(await (await get(fire, '/manifest.json')).clone().text(), bodies.get('/manifest.json'));
    assert.equal(await (await get(fire, oldChunk)).clone().text(), 'old chunk');
    assert.equal(stores.get(old), files);
  });
}

for (const failure of ['headers', 'body', 'stream error']) {
  test('bounded retry after stalled or interrupted static GET, failure=' + failure, async () => {
    let attempts = 0;
    const signals = [];
    const { stores, install } = browser({
      timer: (fn, ms) => setTimeout(fn, ms === 30000 ? 40 : ms),
      network(url, request) {
        if (url !== wasm) return response(url);
        attempts++;
        signals.push(request.signal);
        if (failure === 'headers') return new Promise(() => {});
        return response(url, { body: new ReadableStream({
          start(controller) {
            if (failure === 'stream error') controller.error(new TypeError('broken stream'));
            else request.signal.addEventListener('abort', () => controller.error(new Error('aborted')));
          },
        }) });
      },
    });
    stores.set(old, new Map());
    await assert.rejects(install(), /Stalled|broken stream/);
    assert.equal(attempts, 2);
    assert.ok(signals.every(signal => signal.aborted));
    assert.deepEqual([...stores.keys()], [old]);
  });
}

test('progress extends the static body deadline without a second request', async () => {
  const { requests, install } = browser({
    timer: (fn, ms) => setTimeout(fn, ms === 30000 ? 100 : ms),
    network(url) {
      if (url !== wasm) return response(url);
      const bytes = new TextEncoder().encode(bodies.get(url));
      return response(url, { body: new ReadableStream({
        async start(controller) {
          for (let i = 0; i < bytes.length; i += 12) {
            await delay(35);
            controller.enqueue(bytes.slice(i, i + 12));
          }
          controller.close();
        },
      }) });
    },
  });
  await install();
  assert.equal(requests.filter(request => request.url === origin + wasm).length, 1);
});

test('stalled prior body falls back to one verified download without deleting its cache', async () => {
  const { stores, requests, install } = browser({ timer: (fn, ms) => setTimeout(fn, ms === 30000 ? 50 : ms) });
  const prior = new Map([[wasm, response(wasm, { body: new ReadableStream() })]]);
  stores.set(old, prior);
  await install();
  assert.equal(stores.get(old), prior);
  assert.equal(requests.filter(request => request.url === origin + wasm).length, 1);
  assert.equal(await stores.get(current).get(wasm).text(), bodies.get(wasm));
});

test('a running B can still load its own chunks and restore SQLite while new navigations use A', async () => {
  const { stores, active, prior } = previousBuild();
  const installed = browser({ stores, active });
  await installed.install();
  await installed.fire('activate');
  assert.equal(await (await navigate(installed.fire)).clone().text(), bodies.get(shell));
  stores.get(current).delete('/icon-192.png');
  let online = false;
  const { fire, requests } = browser({ stores, network: url => online ? response(url) : offline() });
  for (const url of [entry, wasm]) {
    assert.equal(await (await get(fire, url)).clone().text(), bodies.get(url));
  }
  assert.equal(await (await navigate(fire)).clone().text(), prior.get(shell));
  assert.equal(await (await get(fire, oldChunk)).clone().text(), 'old chunk');
  assert.equal(await (await get(fire, entry)).clone().text(), bodies.get(entry));
  assert.equal(requests.length, 0);
  stores.get(current).delete(wasm);
  online = true;
  assert.equal(await (await get(fire, wasm)).clone().text(), bodies.get(wasm));
  assert.equal(requests.at(-1).integrity, digest(bodies.get(wasm)));
  assert.ok(stores.get(current).has(wasm));
});

for (const mode of ['active', 'waiting']) {
  test(mode + ' repair restores matching assets from another pilot cache while offline', async () => {
    const target = new Map(paths.filter(url => url !== wasm).map(url => [url, response(url)]));
    const prior = new Map([[wasm, response(wasm)]]);
    const replies = [];
    const source = { type: 'window', url: origin + '/', id: 'page', postMessage: value => replies.push({ ...value }) };
    const { fire, actions, requests } = browser({
      stores: new Map([[old, prior], [current, target]]), network: offline, windows: () => [source],
    });
    if (mode === 'active') {
      assert.deepEqual(await status(fire, source), { ready: false, version: current });
      assert.deepEqual(replies, [{ type: 'OFFLINE_REPAIRED', version: current }]);
    } else {
      await fire('message', { source, data: { type: 'REQUEST_UPDATE' }, ports: [{
        postMessage: value => replies.push(value), close() {},
      }] });
      assert.deepEqual(replies, ['UPDATE_INCOMPLETE']);
    }
    assert.equal(requests.length, 0);
    assert.deepEqual(actions, ['put ' + wasm]);
    assert.deepEqual(await status(fire), { ready: true, version: current });
    assert.equal(await target.get(wasm).clone().text(), bodies.get(wasm));
    assert.equal(await prior.get(wasm).clone().text(), bodies.get(wasm));
  });
}

test('repair requires fresh verified HTML and downloads misses, including untrusted cache entries', async () => {
  const missing = [shell, wasm, entry, font];
  const target = new Map(paths.filter(url => !missing.includes(url)).map(url => [url, response(url)]));
  const prior = new Map([
    [shell, response(shell)],
    [wasm, response(wasm, { headers: { 'content-security-policy': 'stale' } })],
    [entry, response(entry, { body: 'stale' })],
  ]);
  const stores = new Map([[current, target], [old, prior], ['trippocket-pilot-user', new Map([[font, response(font)]])]]);
  const messages = [];
  const source = { type: 'window', postMessage: value => messages.push({ ...value }) };
  let wrongShell = true;
  const { fire, requests } = browser({ stores, network: url =>
    response(url, url === shell && wrongShell ? { body: 'old document' } : {}) });
  await status(fire, source);
  assert.deepEqual(messages, []);
  assert.ok(!target.has(shell));
  wrongShell = false;
  await status(fire, source);
  assert.deepEqual(requests.map(r => new URL(r.url).pathname).sort(), [shell, ...missing].sort());
  assert.deepEqual(messages, [{ type: 'OFFLINE_REPAIRED', version: current }]);
  for (const url of missing) assert.equal(await target.get(url).clone().text(), bodies.get(url));
});

test('manual waiting update reports missing files before repair, requires another confirmed attempt', async () => {
  const source = { type: 'window', url: origin + '/', id: 'source' };
  let release;
  let mode = 'online';
  const { stores, actions, fire, install } = browser({ windows: () => [source], network: url => {
    if (mode === 'stalled') return new Promise(resolve => { release = () => resolve(response(url)); });
    if (mode === 'offline') return offline();
    return response(url);
  } });
  await install();
  const replies = [];
  const request = () => fire('message', { source, data: { type: 'REQUEST_UPDATE', manual: true }, ports: [{
    postMessage(data) {
      replies.push(data);
      if (data === 'CONFIRM_UPDATE') this.onmessage({ data: 'APPLY_UPDATE' });
    },
    close() {},
  }] });
  stores.get(current).delete(entry);
  mode = 'offline';
  await request();
  assert.deepEqual(replies, ['UPDATE_INCOMPLETE']);
  assert.ok(!actions.includes('skipWaiting'));
  mode = 'stalled';
  const pending = request();
  for (let attempt = 0; attempt < 100 && !release; attempt++) await delay(5);
  assert.deepEqual(replies, ['UPDATE_INCOMPLETE', 'UPDATE_INCOMPLETE']);
  release();
  await pending;
  assert.ok(!actions.includes('skipWaiting'));
  assert.ok(stores.get(current).has(entry));
  await request();
  assert.equal(replies.at(-1), 'CONFIRM_UPDATE');
  assert.equal(actions.at(-1), 'skipWaiting');
});

test('waiting must still be complete after the last client confirmation', async () => {
  const source = { type: 'window', url: origin + '/', id: 'source' };
  const { stores, actions, fire, install } = browser({ windows: () => [source] });
  await install();
  await fire('message', { source, data: { type: 'REQUEST_UPDATE' }, ports: [{
    postMessage(data) {
      assert.equal(data, 'CONFIRM_UPDATE');
      stores.get(current).delete(wasm);
      this.onmessage({ data: 'APPLY_UPDATE' });
    },
    close() {},
  }] });
  assert.ok(!actions.includes('skipWaiting'));
});

test('only proven superseded waiting releases are pruned while the wallet remains on A', async () => {
  const name = digit => 'trippocket-pilot-' + digit.repeat(20);
  const marker = version => 'trippocket-predecessor-' + version.slice(-20);
  for (const scenario of ['normal', 'fallback', 'unreachable', 'changed']) {
    const { stores, active } = previousBuild();
    const previous = name('1');
    const obsolete = [name('b'), name('c'), name('d')];
    const unknown = name('9');
    const state = version => new Map([['/.previous-build', new Response(JSON.stringify({ version }))]]);
    stores.set(unknown, new Map());
    stores.set(previous, new Map());
    stores.set(marker(old), state(previous));
    for (const version of [previous, ...obsolete, waiting]) {
      stores.set(version, new Map());
      stores.set(marker(version), state(scenario === 'fallback' ? previous : old));
    }
    const registration = { active, installing: {}, waiting: { postMessage(_, [port]) {
      if (scenario === 'unreachable') throw new Error('unknown');
      if (scenario === 'changed') registration.waiting = {};
      port.postMessage({ version: waiting, ready: true });
      port.close();
    } } };
    if (scenario === 'fallback') registration.active = { postMessage(_, [port]) {
      port.postMessage({ version: old, ready: false, fallback: { version: previous, ready: true, integrity: {} } });
      port.close();
    } };
    await browser({ registration, stores }).install();
    for (const version of [old, previous, waiting, current, unknown]) assert.ok(stores.has(version), version);
    for (const version of obsolete) {
      const retained = scenario === 'unreachable' || scenario === 'changed';
      assert.equal(stores.has(version), retained, scenario + ': ' + version);
      assert.equal(stores.has(marker(version)), retained);
    }
  }
});
