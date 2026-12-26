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
if (!files.some((file) => file.endsWith('.wasm'))) {
  throw new Error('Incomplete web export: missing SQLite WASM');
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
await writeFile(shellPath, shell.replace('</head>', `<meta name="trippocket-build" content="${version}" /></head>`));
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
        const request = new Request(url, { cache: 'reload' });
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
  // Updates wait for existing tabs to close before activating; then old builds are safe to remove.
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith('trippocket-pilot-') && name !== CACHE)
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'OFFLINE_STATUS' || !event.ports[0]) return;
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const available = await Promise.all(FILES.map((url) => cache.match(url)));
    event.ports[0].postMessage({ ready: available.every(Boolean), version: CACHE });
  })());
});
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
    try {
      const cached = await (await caches.open(CACHE)).match(key);
      if (cached) return cached;
    } catch { /* Storage may be unavailable. Try the original URL online. */ }
    return fetch(event.request);
  })());
});
`;
await writeFile(path.join(outputRoot, 'service-worker.js'), worker);
console.log(`Web pilot ready: ${outputRoot} (${urls.length} offline resources, ${version})`);
