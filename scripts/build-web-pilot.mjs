import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { collectWebFiles } from './web-artifacts.mjs';

if (import.meta.main) {
  const projectRoot = fileURLToPath(new URL('../', import.meta.url));
  // Dedicated ignored output. Never export over the repository or a database folder.
  const outputName = 'dist-web-pilot';
  const outputRoot = path.join(projectRoot, outputName);
  await collectWebFiles(path.join(projectRoot, 'public'));
  const result = spawnSync(process.execPath, [
    path.join(projectRoot, 'node_modules/expo/bin/cli'),
    'export', '--platform', 'web', '--output-dir', outputName,
  ], { cwd: projectRoot, stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);

  // EAS Hosting reads its headers from this internal manifest even with SPA output.
  const config = JSON.parse(await readFile(path.join(projectRoot, 'app.json'), 'utf8'));
  const router = config.expo.plugins.find((plugin) => Array.isArray(plugin) && plugin[0] === 'expo-router');
  // Page rules are applied after the global headers. The login document must be
  // exempt from COEP so the cross-origin Turnstile widget can load; it never
  // opens the isolated private wallet. Everything else remains cross-origin
  // isolated for Expo SQLite (SharedArrayBuffer).
  const loginHeaders = {
    'Cross-Origin-Opener-Policy': 'unsafe-none',
    'Cross-Origin-Embedder-Policy': 'unsafe-none',
    'Cache-Control': 'no-store',
  };
  const routeManifest = {
    headers: router[1].headers,
    pageHeaders: [
      { namedRegex: '^/login(?:/)?$', headers: loginHeaders },
      { namedRegex: '^/login/index\\.html$', headers: loginHeaders },
    ],
  };
  await mkdir(path.join(outputRoot, '_expo'), { recursive: true });
  await writeFile(
    path.join(outputRoot, '_expo/.routes.json'),
    JSON.stringify(routeManifest, null, 2)
  );
  const { count, version } = await writePilotWorker(outputRoot, routeManifest);
  console.log(`Web pilot ready: ${outputRoot} (${count} offline resources, ${version})`);
}

export async function writePilotWorker(outputRoot, routeManifest) {
  const files = (await collectWebFiles(outputRoot, true)).filter(
    name => !['_expo/.routes.json', '_headers', '_redirects'].includes(name)
  );
  const walletWorker = files.filter(file => /^_expo\/static\/js\/web\/worker-[a-f0-9]+\.js$/.test(file));
  const walletWasm = files.filter(file => file.includes('/expo-sqlite/') && file.endsWith('.wasm'));
  if (walletWorker.length !== 1 || walletWasm.length !== 1) {
    throw new Error('Expected one Expo SQLite worker and one SQLite WASM file');
  }
  const integrity = {};
  const sha256 = bytes => 'sha256-' + createHash('sha256').update(bytes).digest('base64');
  const hash = createHash('sha256');
  // Worker behavior changes must get a fresh cache, even when app assets are unchanged.
  hash.update(await readFile(fileURLToPath(import.meta.url)));
  hash.update(JSON.stringify(routeManifest));
  for (const file of files) {
    const digest = sha256(await readFile(path.join(outputRoot, file)));
    hash.update(JSON.stringify([file, digest]));
    // Login is network-only. Keep literal '@' (EAS serves HTML at '%40').
    if (file.startsWith('login/')) continue;
    const url = new URL(file, 'https://trippocket.invalid/').pathname;
    if (file.includes('%') || decodeURIComponent(url) !== '/' + file) {
      throw new Error('Ambiguous offline resource URL: ' + file);
    }
    integrity[url] = digest;
  }
  const version = hash.digest('hex').slice(0, 20);
  const shellPath = path.join(outputRoot, 'index.html');
  const shell = await readFile(shellPath, 'utf8');
  if (!shell.includes('</head>')) throw new Error('Missing HTML head');
  const taggedShell = shell.replace('</head>', `<meta name="trippocket-build" content="${version}" /></head>`);
  await writeFile(shellPath, taggedShell);
  integrity['/index.html'] = sha256(taggedShell);
  const urls = Object.keys(integrity);
  // Only these two immutable files may be restored on a wallet cache miss.
  const walletResources = Object.fromEntries([...walletWorker, ...walletWasm].map(file => {
    const url = new URL(file, 'https://trippocket.invalid/').pathname;
    return [url, integrity[url]];
  }));

  const worker = String.raw`const CACHE = 'trippocket-pilot-${version}';
const FILES = ${JSON.stringify(urls)};
const WALLET_RESOURCES = ${JSON.stringify(walletResources)};
const INTEGRITY = ${JSON.stringify(integrity)};
const pilotCache = name => /^trippocket-pilot-[a-f0-9]{20}$/.test(name);
function cachePath(pathname) {
  // Both encoded and literal imports resolve to the standard literal path key.
  try { return new URL(decodeURIComponent(pathname), self.location.origin).pathname; }
  catch { return pathname; }
}
const types = {
  html: ['text/html'],
  js: ['text/javascript', 'application/javascript'],
  wasm: ['application/wasm'],
  json: ['application/json', 'application/manifest+json'],
  png: ['image/png'],
  ico: ['image/x-icon', 'image/vnd.microsoft.icon'],
  ttf: ['font/ttf', 'application/x-font-ttf', 'application/octet-stream'],
};
function validResponse(url, response) {
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  // The SQLite worker also needs isolation to use SharedArrayBuffer.
  if (WALLET_RESOURCES[url] && url.endsWith('.js') &&
      response.headers.get('cross-origin-embedder-policy') !== 'require-corp') return false;
  return response.status === 200 && !response.redirected && response.body &&
    response.url === self.location.origin + url && types[url.split('.').pop()]?.includes(type) &&
    !response.headers.has('content-range');
}
// Allow large files to make progress while bounding stalled headers and
// stalled body reads, even if an aborted stream never settles.
async function monitored(read) {
  let timer;
  let expire;
  const timeout = new Promise((_, reject) => { expire = reject; });
  const progress = () => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = setTimeout(() => expire(new TypeError('Stalled offline resource')), 30000);
  };
  progress();
  try { return await Promise.race([read(progress), timeout]); }
  finally { clearTimeout(timer); timer = null; }
}
async function digest(response, progress) {
  // Hash a clone, preserving the original response URL and headers.
  const stream = response.clone().body.pipeThrough(new TransformStream({
    transform(chunk, output) { progress(); output.enqueue(chunk); },
  }));
  const bytes = await new Response(stream).arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return 'sha256-' + btoa(String.fromCharCode(...new Uint8Array(hash)));
}
async function verified(url, response, expected = INTEGRITY[url]) {
  return validResponse(url, response) && await monitored(progress => digest(response, progress)) === expected;
}
async function download(url, retry = true) {
  // Manual redirects and a separate integrity check distinguish bad releases
  // from a rejected fetch or an interrupted body stream.
  const controller = new AbortController();
  const request = new Request(url, {
    cache: 'no-store', credentials: 'omit', redirect: 'manual', signal: controller.signal,
  });
  try {
    const response = await monitored(() => fetch(request));
    if (!await verified(url, response)) throw new Error('Invalid offline resource: ' + url);
    return response;
  } catch (error) {
    controller.abort();
    if (retry && error instanceof TypeError) return download(url, false);
    throw error;
  }
}
// The pilot sets these site-wide outside /login. If an asset had a different
// policy, fetch it afresh, leaving its own server-supplied headers intact.
const policyHeaders = [
  'content-security-policy', 'cross-origin-embedder-policy', 'cross-origin-opener-policy',
  'cross-origin-resource-policy', 'referrer-policy', 'permissions-policy', 'x-content-type-options',
];
function samePolicy(response, headers) {
  return policyHeaders.every(name => response.headers.get(name) === headers.get(name));
}
function isolated(shell) {
  return shell.headers.get('cross-origin-opener-policy') === 'same-origin' &&
    shell.headers.get('cross-origin-embedder-policy') === 'require-corp';
}
async function resource(url, names, headers) {
  for (const cacheName of names) {
    try {
      const prior = await caches.match(url, { cacheName });
      if (prior && samePolicy(prior, headers) && await verified(url, prior)) return prior;
    } catch { /* An unreadable previous copy is a cache miss. */ }
  }
  const fresh = await download(url);
  if (WALLET_RESOURCES[url] && url.endsWith('.js') && !samePolicy(fresh, headers)) {
    throw new Error('Incompatible SQLite worker policy');
  }
  return fresh;
}
async function batches(files, operation) {
  // Drain all started writes before cleanup. Never buffer the whole release.
  for (let i = 0; i < files.length; i += 4) {
    const results = await Promise.allSettled(files.slice(i, i + 4).map(operation));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
}
function immutable(path) {
  return /^\/_expo\/static\/js\/web\/[\w@()+.\[\]-]+-[a-f0-9]{16,64}\.js$/.test(path) ||
    /^\/assets\/(?:[\w@.-]+\/)*expo-sqlite\/(?:[\w@.-]+\/)*[\w.-]+[.-][a-f0-9]{16,64}\.wasm$/.test(path);
}
function hashedMedia(path) {
  return /^\/assets\/(?:[\w@.-]+\/)*[\w.-]+[.-][a-f0-9]{16,64}\.(ttf|png)$/.test(path);
}
// Store the predecessor separately: a worker can restart, and its entire
// cache can disappear while it waits. Cache creation order includes failed
// and superseded updates, so it cannot identify the last active version.
const stateFor = name => 'trippocket-predecessor-' + name.slice(-20);
const stateName = stateFor(CACHE);
const record = '/.previous-build';
async function predecessor(name = CACHE) {
  const saved = await caches.match(record, { cacheName: stateFor(name) });
  const previous = await saved?.json();
  return pilotCache(previous?.version) && previous.version !== name ? previous : null;
}
function identify(worker) {
  const channel = new MessageChannel();
  return ask(channel.port1,
    () => worker.postMessage({ type: 'OFFLINE_STATUS', manifest: true }, [channel.port2]),
    data => pilotCache(data?.version) && data);
}
// A long-lived draft can outlive many waiting workers. Only prune installs
// known to have replaced the same build, and never guess from cache order.
async function pruneSuperseded(info, active, waiting, installing) {
  const pending = await identify(waiting);
  if (!pending) return;
  const previous = await predecessor(info.version);
  const keep = new Set([CACHE, info.version, info.fallback?.version, previous?.version,
    info.previous, pending.version, pending.fallback?.version, pending.previous]);
  for (const name of await caches.keys()) {
    if (!pilotCache(name) || keep.has(name)) continue;
    const owner = await predecessor(name);
    if (!owner || (owner.version !== info.version && owner.version !== info.fallback?.version)) continue;
    const reg = self.registration;
    if (reg.active !== active || reg.waiting !== waiting || reg.installing !== installing) return;
    await caches.delete(name);
    await caches.delete(stateFor(name));
  }
}
async function activeBuild() {
  const { active, waiting, installing } = self.registration;
  if (!active) return null;
  const info = await identify(active);
  if (!info) throw new Error('Cannot identify active cache');
  if (info.version === CACHE) return info;
  if (waiting && installing) {
    try { await pruneSuperseded(info, active, waiting, installing); }
    catch { /* Leave uncertain entries for activation cleanup. */ }
  }
  if (info.fallback) return info.fallback;
  if (info.integrity) return info;
  // 10b8a9a0 has no manifest reply. Only retain public keys and any SRI
  // metadata preserved by the browser for the original SQLite requests.
  const cache = await caches.open(info.version);
  info.integrity = {};
  await batches(await cache.keys(), async request => {
    const path = new URL(request.url).pathname;
    if (request.url !== self.location.origin + path || (!FILES.includes(path) && !immutable(path) && !hashedMedia(path))) return;
    info.integrity[path] = request.integrity || null;
    // Pin legacy-only bytes for later reads. This detects subsequent damage,
    // but does not confer the authenticity of a release-provided digest.
    if (!request.integrity && (!FILES.includes(path) || path === '/index.html')) {
      try {
        const response = await cache.match(path);
        if (!response || !validResponse(path, response)) throw new Error('Invalid legacy asset');
        info.integrity[path] = await monitored(progress => digest(response, progress));
      } catch {
        delete info.integrity[path];
        info.ready = false;
      }
    }
  });
  return info;
}
async function complete(name = CACHE, files = FILES) {
  const cache = await caches.open(name);
  const available = await Promise.all(files.map(url => cache.match(url)));
  return available.every(Boolean);
}
async function fillMissing(cache, shell, verifyExisting = false) {
  const missing = [];
  async function present(url) {
    const response = await cache.match(url);
    if (!response) return false;
    if (verifyExisting && (!samePolicy(response, shell.headers) || !await verified(url, response))) {
      throw new Error('Invalid active cache: ' + url);
    }
    return true;
  }
  // On rollback, reject damaged live entries before writing any missing ones.
  await batches(FILES, async url => {
    if (!await present(url)) missing.push(url);
  });
  if (missing.length) {
    const names = (await caches.keys()).filter(name => pilotCache(name) && name !== CACHE).reverse();
    await batches(missing.filter(url => url !== '/index.html'), async url => {
      const response = await resource(url, names, shell.headers);
      if (verifyExisting && !samePolicy(response, shell.headers)) {
        throw new Error('Incompatible active cache policy: ' + url);
      }
      // The active worker may have restored the same file during our fetch.
      if (!await present(url)) await cache.put(url, response);
    });
    if (missing.includes('/index.html') && !await present('/index.html')) await cache.put('/index.html', shell);
  }
  if (!await complete()) throw new Error('Incomplete offline repair');
}
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const shell = await download('/index.html');
    if (!isolated(shell)) throw new Error('Missing offline document isolation');
    const active = await activeBuild();
    if (active?.version === CACHE) {
      // A active, B waiting, server back to A. Supersede B without replacing
      // any live entries or the record of A's own predecessor.
      if (typeof active.ready !== 'boolean') throw new Error('Unknown active cache status');
      await fillMissing(await caches.open(CACHE), shell, true);
      return;
    }
    const names = (await caches.keys()).filter(pilotCache).reverse();
    const cache = await caches.open(CACHE);
    try {
      // A retained cache may still serve an old window during rollback.
      // Only replace entries with validated bytes of this very same build.
      await batches(FILES.filter(url => url !== '/index.html'), async url => {
        await cache.put(url, await resource(url, names, shell.headers));
      });
      await cache.put('/index.html', shell);
      if (!await complete()) throw new Error('Incomplete offline installation');
      if (active) {
        const state = await caches.open(stateName);
        await state.put(record, new Response(JSON.stringify(active)));
      } else {
        await caches.delete(stateName);
      }
    } catch (error) {
      if (!names.includes(CACHE)) await caches.delete(CACHE);
      throw error;
    }
  })());
});
let selection;
async function selectBuild() {
  const previous = await predecessor();
  const ready = await complete();
  const fallback = !ready && previous?.ready && previous.integrity['/index.html'] !== undefined &&
    await complete(previous.version, Object.keys(previous.integrity));
  return { previous, fallback, ready };
}
function serving() {
  return selection ??= selectBuild();
}
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    // Rejecting activate does not roll back a worker. Serve the entire last
    // good build if the browser evicted a waiting build before activation.
    selection = selectBuild();
    const { previous, fallback, ready } = await selection;
    if (!fallback && !ready) throw new Error('Incomplete offline cache before activation');
    await self.clients.claim();
    const names = await caches.keys();
    await Promise.all(names.filter(name =>
      (pilotCache(name) && name !== CACHE && name !== previous?.version) ||
      (/^trippocket-predecessor-[a-f0-9]{20}$/.test(name) && name !== stateName)
    ).map(name => caches.delete(name)));
  })());
});
function ask(port, send, accept) {
  return new Promise(resolve => {
    const finish = ok => { clearTimeout(timer); port.close(); resolve(ok); };
    const timer = setTimeout(() => finish(false), 3500);
    port.onmessage = event => finish(accept(event.data));
    try { send(); } catch { finish(false); }
  });
}
async function updateReady(port) {
  if (!repairing && await complete().catch(() => false)) return true;
  // Do not keep a consent channel open during a potentially long transfer.
  // A later request must obtain fresh permission, even if repair succeeds.
  port?.postMessage('UPDATE_INCOMPLETE');
  await tryRepair();
  return false;
}
async function requestUpdate(source, port) {
  const waiting = self.registration.waiting;
  if (source?.type !== 'window' || new URL(source.url).origin !== self.location.origin || !waiting) return;
  const windows = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const before = await windows();
  if (!before.some(client => client.id === source.id) || !await updateReady(port)) return;
  const passive = await Promise.all(before.filter(client => client.id !== source.id).map(client => {
    if (new URL(client.url).pathname.split('/')[1] === 'login') return true;
    const channel = new MessageChannel();
    return ask(channel.port1, () => client.postMessage({ type: 'CHECK_PASSIVE_TAB' }, [channel.port2]),
      data => data === 'NO_WALLET');
  }));
  // An old, unresponsive or editing tab vetoes the switch. Try again later.
  if (!passive.every(Boolean) || self.registration.waiting !== waiting) return;
  if (passive.length && !await updateReady(port)) return;
  if (!await ask(port, () => port.postMessage('CONFIRM_UPDATE'), data => data === 'APPLY_UPDATE')) return;
  if (self.registration.waiting !== waiting || !await updateReady()) return;
  const after = await windows();
  if (self.registration.waiting !== waiting || !after.some(client => client.id === source.id) ||
      after.some(client => !before.some(old => old.id === client.id))) return;
  await self.skipWaiting();
}
// A waiting build can lose files after install. Answer status immediately,
// then repair only missing files in the background. A later check/navigation
// can use the completed build without an update to service-worker.js.
let repairing;
function tryRepair() {
  return repairing ??= repair().catch(() => false).finally(() => { repairing = undefined; });
}
async function repair() {
  const cache = await caches.open(CACHE);
  const shell = await cache.match('/index.html') || await download('/index.html');
  if (!isolated(shell) || !await verified('/index.html', shell)) throw new Error('Invalid repair shell');
  await fillMissing(cache, shell);
  // Keep the open fallback document on its own assets until navigation.
  (await serving()).ready = true;
  return true;
}
self.addEventListener('message', (event) => {
  const port = event.ports[0];
  if (!port) return;
  if (event.data?.type === 'OFFLINE_STATUS') {
    event.waitUntil(complete().then(async ready => {
      const status = { ready, version: CACHE };
      if (event.data.manifest) {
        status.integrity = INTEGRITY;
        const build = await serving();
        status.previous = build.previous?.version;
        if (!ready && build.fallback) status.fallback = build.previous;
      }
      port.postMessage(status);
      if (!ready && !event.data.manifest && event.source?.type === 'window' && await tryRepair()) {
        event.source.postMessage({ type: 'OFFLINE_REPAIRED', version: CACHE });
      }
    }));
  } else if (event.data?.type === 'REQUEST_UPDATE') {
    event.waitUntil(requestUpdate(event.source, port).finally(() => port.close()));
  }
});
// Expo waits for a reply even when its database worker could not load.
// The failed request may belong to a nested worker, so notify controlled
// windows. Only a wallet still opening this build will act on the message.
async function restoreWalletResource(key, cache) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(key, {
      integrity: WALLET_RESOURCES[key], credentials: 'omit', cache: 'reload',
      redirect: 'error', signal: controller.signal,
    });
    const shell = key.endsWith('.js') && await cache?.match('/index.html');
    if (!validResponse(key, response) || (shell && !samePolicy(response, shell.headers))) {
      throw new Error('Invalid wallet resource');
    }
    // A full cache must not prevent online use.
    if (cache) await cache.put(key, response.clone()).catch(() => {});
    return response;
  } catch {
    const windows = await self.clients.matchAll({ type: 'window' });
    for (const client of windows) client.postMessage({ type: 'WALLET_RESOURCE_UNAVAILABLE', version: CACHE });
    return Response.error();
  } finally {
    clearTimeout(timer);
  }
}
async function previousResponse(previous, key) {
  const expected = previous?.integrity[key];
  if (expected === undefined) return null;
  const options = { cacheName: previous.version };
  const shell = await caches.match('/index.html', options);
  if (!shell || !validResponse('/index.html', shell) || !isolated(shell)) return null;
  const response = key === '/index.html' ? shell : await caches.match(key, options);
  if (!response || !samePolicy(response, shell.headers) || !validResponse(key, response)) return null;
  if (expected && !await verified(key, response, expected)) return null;
  return response;
}
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  const path = cachePath(url.pathname);
  // Login, API and probes must always report the real network result.
  if (['login', 'api', 'healthz', 'readyz'].includes(path.split('/')[1])) return;

  // A cold start must not wait for DNS or a stalled server. Serve the HTML
  // and its chunks from the same activated build, even during an update.
  const navigation = event.request.mode === 'navigate' || event.request.destination === 'document';
  const shell = navigation && (path === '/index.html' || !path.split('/').pop().includes('.'));
  const key = shell ? '/index.html' : path;
  const current = FILES.includes(key);
  if (event.request.headers?.has('authorization') || event.request.headers?.has('range')) return;
  // A PIN prompt or input after APPLY_UPDATE can delay a window's reload.
  // Limit that window's compatibility path to exact public, hashed URLs.
  const exact = url.href.replace(/%40/g, '@') === self.location.origin + key;
  const lazy = !navigation && immutable(key) && exact &&
    (key.endsWith('.wasm') ? event.request.destination === '' :
      ['script', 'worker', 'sharedworker', ''].includes(event.request.destination));
  const media = !navigation && hashedMedia(key) && exact &&
    ['', key.endsWith('.ttf') ? 'font' : 'image'].includes(event.request.destination);
  if (!current && !lazy && !media) return;
  event.respondWith((async () => {
    let cache;
    try {
      const build = await serving();
      if (shell && build.ready) build.fallback = false;
      // A restarted worker may need the previous shell for new navigations,
      // while a live page still requests chunks unique to the current build.
      const currentOnly = current && !navigation && build.previous?.integrity[key] === undefined;
      if (!current || (build.fallback && !currentOnly)) {
        if ((!shell && !exact) || (!current && media && !build.fallback)) return fetch(event.request);
        const prior = await previousResponse(build.previous, key).catch(() => null);
        if (prior) return prior;
        if (build.fallback) return Response.error();
        return fetch(event.request);
      }
      cache = await caches.open(CACHE);
      const cached = await cache.match(key);
      if (cached) return cached;
      if (build.fallback && !WALLET_RESOURCES[key]) return Response.error();
    } catch {
      if (!current) return fetch(event.request);
      // Storage may be unavailable. Try the original URL online.
    }
    if (WALLET_RESOURCES[key]) return restoreWalletResource(key, cache);
    return fetch(event.request);
  })());
});
`;
  await writeFile(path.join(outputRoot, 'service-worker.js'), worker);
  return { count: urls.length, version };
}
