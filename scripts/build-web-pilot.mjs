import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { collectWebFiles } from './web-artifacts.mjs';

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

const files = (await collectWebFiles(outputRoot, true)).filter(
  name => !['_expo/.routes.json', '_headers', '_redirects'].includes(name)
);
const walletWorker = files.filter(file => /^_expo\/static\/js\/web\/worker-[a-f0-9]+\.js$/.test(file));
const walletWasm = files.filter(file => file.includes('/expo-sqlite/') && file.endsWith('.wasm'));
if (walletWorker.length !== 1 || walletWasm.length !== 1) {
  throw new Error('Expected one Expo SQLite worker and one SQLite WASM file');
}
// Only these two immutable files may be restored on a cache miss. An active
// wallet must never pick up a different build's code or an HTML fallback.
const walletResources = {};
for (const file of [...walletWorker, ...walletWasm]) {
  const digest = createHash('sha256').update(await readFile(path.join(outputRoot, file))).digest('base64');
  walletResources['/' + file] = 'sha256-' + digest;
}
const hash = createHash('sha256');
// Worker behavior changes must get a fresh cache, even when app assets are unchanged.
hash.update(await readFile(fileURLToPath(import.meta.url)));
hash.update(JSON.stringify(routeManifest));
for (const file of files) hash.update(file).update(await readFile(path.join(outputRoot, file)));
const version = hash.digest('hex').slice(0, 20);
const shellPath = path.join(outputRoot, 'index.html');
const shell = await readFile(shellPath, 'utf8');
if (!shell.includes('</head>')) throw new Error('Missing HTML head');
const taggedShell = shell.replace('</head>', `<meta name="trippocket-build" content="${version}" /></head>`);
await writeFile(shellPath, taggedShell);
const shellIntegrity = 'sha256-' + createHash('sha256').update(taggedShell).digest('base64');
// Match the browser's URLs exactly. EAS Hosting treats literal '@' differently
// from '%40' and falls back to index.html for the latter, even with HTTP 200.
// The login document is deliberately not precached: it is network-only and must
// never be served as an offline copy of the private application.
const urls = files
  .filter((file) => !file.startsWith('login/'))
  .map((file) => new URL(file, 'https://trippocket.invalid/').pathname);

// Precache the complete export, including lazy chunks, SQLite worker/WASM and fonts.
// Installation fails atomically if any resource cannot be fetched or cached.
const worker = `const CACHE = 'trippocket-pilot-${version}';
const FILES = ${JSON.stringify(urls)};
const WALLET_RESOURCES = ${JSON.stringify(walletResources)};
function cachePath(pathname) {
  // Both encoded and literal imports resolve to the standard literal path key.
  try { return new URL(decodeURIComponent(pathname), self.location.origin).pathname; }
  catch { return pathname; }
}
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    try {
      // Fetch sequentially so failure cannot leave background writes racing cache deletion.
      for (const url of FILES) {
        // A release can change on the server while this worker is installing.
        // Never put a different shell (or an HTML fallback) in this version.
        const integrity = url === '/index.html' ? '${shellIntegrity}' : WALLET_RESOURCES[url] || '';
        const request = new Request(url, { cache: 'reload', integrity });
        const response = await fetch(request);
        const contentType = response.headers.get('content-type') || '';
        if (!response.ok || response.redirected || (!url.endsWith('.html') && contentType.toLowerCase().includes('text/html'))) {
          throw new Error('Invalid offline resource: ' + url + ' (' + response.status + ', ' + contentType + ')');
        }
        await cache.put(request, response);
      }
    } catch (error) {
      await caches.delete(CACHE);
      throw error;
    }
  })());
});
self.addEventListener('activate', (event) => {
  // Normally the last tab closed. An open wallet can also explicitly approve
  // activation below, but only when there are no other live wallets.
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith('trippocket-pilot-') && name !== CACHE)
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});
async function complete() {
  const cache = await caches.open(CACHE);
  const available = await Promise.all(FILES.map((url) => cache.match(url)));
  return available.every(Boolean);
}
function ask(port, send, expected) {
  return new Promise(resolve => {
    const finish = ok => { clearTimeout(timer); port.close(); resolve(ok); };
    const timer = setTimeout(() => finish(false), 3500);
    port.onmessage = event => finish(event.data === expected);
    try { send(); } catch { finish(false); }
  });
}
async function requestUpdate(source, port) {
  if (source?.type !== 'window' || new URL(source.url).origin !== self.location.origin ||
      !self.registration.waiting || !await complete()) return;
  const windows = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const before = await windows();
  if (!before.some(client => client.id === source.id)) return;
  const passive = await Promise.all(before.filter(client => client.id !== source.id).map(client => {
    if (new URL(client.url).pathname.split('/')[1] === 'login') return true;
    const channel = new MessageChannel();
    return ask(channel.port1, () => client.postMessage({ type: 'CHECK_PASSIVE_TAB' }, [channel.port2]), 'NO_WALLET');
  }));
  // An old, unresponsive or editing tab vetoes the switch. Try again later.
  if (!passive.every(Boolean) || !await ask(port, () => port.postMessage('CONFIRM_UPDATE'), 'APPLY_UPDATE')) return;
  const after = await windows();
  if (!after.some(client => client.id === source.id) ||
      after.some(client => !before.some(old => old.id === client.id))) return;
  await self.skipWaiting();
}
self.addEventListener('message', (event) => {
  const port = event.ports[0];
  if (!port) return;
  if (event.data?.type === 'OFFLINE_STATUS') {
    event.waitUntil(complete().then(ready => port.postMessage({ ready, version: CACHE })));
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
    if (response.status !== 200) throw new Error('Missing wallet resource');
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
  if (!FILES.includes(key)) return;
  event.respondWith((async () => {
    let cache;
    try {
      cache = await caches.open(CACHE);
      const cached = await cache.match(key);
      if (cached) return cached;
    } catch { /* Storage may be unavailable. Try the original URL online. */ }
    if (WALLET_RESOURCES[key]) return restoreWalletResource(key, cache);
    return fetch(event.request);
  })());
});
`;
await writeFile(path.join(outputRoot, 'service-worker.js'), worker);
console.log(`Web pilot ready: ${outputRoot} (${urls.length} offline resources, ${version})`);
