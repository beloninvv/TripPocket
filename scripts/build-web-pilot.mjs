import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
// Dedicated ignored output. Never export over the repository or a database folder.
const outputName = 'dist-web-pilot';
const outputRoot = path.join(projectRoot, outputName);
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

async function listFiles(directory, relative = '') {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const name = path.posix.join(relative, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(path.join(directory, entry.name), name));
    else if (!entry.name.startsWith('.') && !['_headers', '_redirects', 'service-worker.js'].includes(entry.name)) files.push(name);
  }
  return files.sort();
}

const files = await listFiles(outputRoot);
if (!files.includes('index.html') || !files.some((file) => file.endsWith('.wasm'))) {
  throw new Error('Incomplete web export: missing app shell or SQLite WASM');
}
// Personal or test artifacts must never be published, even if they were left in
// public/ or the export directory by a local run.
const forbidden = files.filter((file) =>
  /(^|\/)(claude\.md|\.env[^/]*|trippocket-import\.json|.*\.(db|sqlite|sqlite3|key|pem))$/i.test(file)
);
if (forbidden.length > 0) {
  throw new Error(`Refusing to publish personal/test artifacts: ${forbidden.join(', ')}`);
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
  if (url.pathname === '/login' || url.pathname.startsWith('/login/') || url.pathname.startsWith('/api/') ||
      url.pathname === '/healthz' || url.pathname === '/readyz') {
    // Login, API and probes must report the actual network result. Returning
    // the offline shell for a failed probe would display an unrelated route.
    return;
  }
  if (event.request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(event.request);
        if (response.ok) return response;
      } catch {}
      return (await caches.open(CACHE)).match('/index.html');
    })());
    return;
  }
  const key = cachePath(url.pathname);
  if (FILES.includes(key)) {
    event.respondWith((async () => {
      const cached = await (await caches.open(CACHE)).match(key);
      return cached || fetch(event.request);
    })());
  }
});
`;
await writeFile(path.join(outputRoot, 'service-worker.js'), worker);
console.log(`Web pilot ready: ${outputRoot} (${files.length} offline resources, ${version})`);
