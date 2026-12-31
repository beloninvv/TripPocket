/**
 * Real-headless-browser smoke test for the web PWA.
 *
 * It serves the production `dist-web-pilot/` export and proxies `/api/*` to a
 * real Fastify app backed by the disposable `trippocket_test` database. The
 * pages run in Playwright Chromium by default. PWA_BROWSER=webkit selects a local
 * Playwright WebKit installation with a fresh temporary profile. Set
 * PWA_WEBAUTHN=1 for Chromium's virtual platform authenticator on localhost.
 * PWA_HANDOFF=1 runs only the two-profile WebKit to Chromium transfer check.
 * PWA_SIGNUP=1 exercises enrollment with a test challenge and in-memory mail.
 * PWA_HISTORY=1 imports a synthetic multi-year wallet and exercises its reports.
 * PWA_DAILY=1 checks calculator edits, local dates, swipe cancellation and the saved record.
 * PWA_GUIDE=1 checks the offline examples and the local feedback composer, with fake share and clipboard.
 * PWA_RECOVERY=1 interrupts first setup and isolates a server copy from unsent local edits.
 * PWA_AUTOUPDATE=1 checks fast delivery and a hands-free upgrade with a draft and a second tab.
 * Pair it with PWA_UPGRADE_FROM for a real previous release that supports auto-update.
 * PWA_CONFLICTS=1 checks device preferences and shared settings in two signed-in profiles.
 * With PWA_UPGRADE_FROM it checks offline cleanup of three legacy conflicts after a worker upgrade.
 * PWA_UPGRADE_FROM points at the previous local dist-web-pilot for an offline update.
 *
 * Run `npm run build:web:pilot` first, then `npm run test:web:e2e`.
 */
import type { BackupV2 } from '../../src/services/backupImport';
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, webkit, type Browser, type BrowserContext, type Dialog, type Page } from 'playwright-core';
import assert from 'node:assert/strict';

import { buildApp } from '../../server/src/app';
import type { Mailer, OtpMessage, SignupNotice } from '../../server/src/auth/mailer';
import { parseEnv } from '../../server/src/config/env';
import { runMigrations as runServerMigrations } from '../../server/src/db/migrate';
import { createPool } from '../../server/src/db/pool';
import { withTenant } from '../../server/src/db/tenant';
import { actions, tabs } from '../../server/src/metrics/events';
import { assertDisposableTestDatabase } from '../../server/tests/helpers/test-database';
import { runResponsiveSuite } from './responsive';
import { checkCategorySearch } from './category-search';
import { checkDailyEntry } from './daily-entry';
import { checkFutureEntries } from './future-entries';
import { checkAccountRecovery, interruptFirstSetup } from './account-recovery';
import { checkFirstUse } from './first-use';
import { checkAutoUpdate, nextRelease, watchHourlyCheck } from './auto-update';
import { checkUpdateActions } from './update-actions';
import { checkLongHistory } from './long-history';
import { checkSettingConflicts } from './settings-conflicts';
import { checkUpgrade, upgradeVersions } from './upgrade';
import { checkWalletStartup } from './wallet-startup';
import { challengeFixture, checkLoginChallenge } from './login-challenge';
import { checkEmbeddedWallet, checkOfflineRetry, simulateEmbeddedBrowser } from './offline-hint';
import { assertViewportTheme, checkWalletThemes } from './viewport-theme';

async function approveBackup(page: Page) {
  const preview = page.getByTestId('backup-preview');
  await preview.waitFor({ timeout: 30_000 });
  const confirm = preview.getByTestId('backup-confirm');
  await confirm.waitFor({ state: 'attached' });
  assert.equal(await confirm.getAttribute('aria-disabled'), 'true');
  await preview.getByTestId('backup-months').click();
  await preview.getByText('Расходы', { exact: true }).first().waitFor();
  await preview.getByTestId('backup-months').click();
  await preview.getByTestId('backup-acknowledge').click();
  await confirm.click();
}

if (!process.env.TEST_DATABASE_URL?.trim() || !process.env.TEST_MIGRATION_DATABASE_URL?.trim()) {
  process.loadEnvFile(path.join(process.cwd(), 'server/.env'));
}

const STATIC_PORT = 8787;
const API_PORT = 8788;
const useDeviceKey = process.env.PWA_WEBAUTHN === '1';
const STATIC_ORIGIN = `http://${useDeviceKey ? 'localhost' : '127.0.0.1'}:${STATIC_PORT}`;
const currentDist = path.join(process.cwd(), 'dist-web-pilot');
const upgradeFrom = process.env.PWA_UPGRADE_FROM;
let servedDist = path.resolve(upgradeFrom || currentDist);
const handoff = process.env.PWA_HANDOFF === '1';
const signup = process.env.PWA_SIGNUP === '1';
const history = process.env.PWA_HISTORY === '1';
const conflicts = process.env.PWA_CONFLICTS === '1';
const daily = process.env.PWA_DAILY === '1';
const guide = process.env.PWA_GUIDE === '1';
const updateActions = process.env.PWA_AUTOUPDATE === 'actions';
const autoUpdate = process.env.PWA_AUTOUPDATE === '1' || updateActions;
assert.ok(!updateActions || !upgradeFrom, 'Use the current build to test update actions');
const recovery = process.env.PWA_RECOVERY === '1';
assert.ok(!recovery || (!guide && !daily && !history && !signup && !handoff && !conflicts && !autoUpdate && !upgradeFrom &&
  !useDeviceKey && !process.env.PWA_IMPORT_FILE && process.env.PWA_RESPONSIVE !== '1'),
  'Run server copy recovery in its own disposable profile');
assert.ok(!guide || (!daily && !history && !signup && !handoff && !conflicts && !autoUpdate && !upgradeFrom &&
  !useDeviceKey && !process.env.PWA_IMPORT_FILE && process.env.PWA_RESPONSIVE !== '1'),
  'Run first-use examples separately from the other browser scenarios');
assert.ok(!autoUpdate || (!daily && !history && !signup && !handoff && !conflicts &&
  !useDeviceKey && !process.env.PWA_IMPORT_FILE && process.env.PWA_RESPONSIVE !== '1'),
  'Run automatic update checks separately from the other browser scenarios');
assert.ok(!daily || (!history && !signup && !handoff && !conflicts && !upgradeFrom && !useDeviceKey &&
  !process.env.PWA_IMPORT_FILE && process.env.PWA_RESPONSIVE !== '1'),
  'Run daily entry checks separately from the other browser scenarios');
assert.ok(!conflicts || (!history && !signup && !handoff && !useDeviceKey &&
  !process.env.PWA_IMPORT_FILE && process.env.PWA_RESPONSIVE !== '1'),
  'Run synthetic setting conflicts separately from the other browser scenarios');
assert.ok(!upgradeFrom || (!handoff && !history && !signup && !useDeviceKey && !process.env.PWA_IMPORT_FILE && process.env.PWA_RESPONSIVE !== '1'),
  'Run the upgrade separately from the other browser scenarios');
assert.ok(!history || (!handoff && !signup && !useDeviceKey && !process.env.PWA_IMPORT_FILE && process.env.PWA_RESPONSIVE !== '1'),
  'Run synthetic history separately from the other browser scenarios');
assert.ok(!signup || (!handoff && !useDeviceKey && !process.env.PWA_IMPORT_FILE && process.env.PWA_RESPONSIVE !== '1'),
  'Run synthetic signup separately from the other browser scenarios');
const useWebKit = handoff || process.env.PWA_BROWSER === 'webkit';
assert.ok(!handoff || (!process.env.PWA_IMPORT_FILE && process.env.PWA_RESPONSIVE !== '1'),
  'Run the synthetic device transfer separately from import and responsive tests');
assert.ok(!useDeviceKey || !useWebKit, 'The virtual WebAuthn fixture requires Chromium');
const ARTIFACTS = path.join(process.cwd(), 'artifacts', useDeviceKey ? 'pwa-passkey' : useWebKit ? 'pwa-webkit' : 'pwa-smoke');
const CHROMIUM = chromium.executablePath();
// Keep Caddy's policies, restricting only the app's rate requests in the test server.
let securityPolicies: { login: string; app: string };

function toTestUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    url.pathname = '/trippocket_test';
    return url.toString();
  } catch {
    return undefined;
  }
}

function assertTestUrl(raw: string): string {
  const url = new URL(raw);
  if (url.pathname !== '/trippocket_test') {
    throw new Error('Refusing to run browser E2E against a non-test database');
  }
  if (!['127.0.0.1', 'localhost'].includes(url.hostname)) {
    throw new Error('Refusing to run browser E2E against a remote database');
  }
  return raw;
}

const TABLES = [
  'sync_operations',
  'sync_journal',
  'sync_records',
  'sync_state',
  'otp_send_events',
  'otp_verify_events',
  'allowed_emails',
  'blocked_emails',
  '"session"',
  'account',
  'verification',
  '"rateLimit"',
  '"user"',
  'spheres',
  'categories',
  'trips',
  'transactions',
  'templates',
  'rates',
  'funds',
  'fund_entries',
  'settings',
].join(', ');

class FakeMailer implements Mailer {
  messages: OtpMessage[] = [];
  notices: SignupNotice[] = [];

  async sendOtp(message: OtpMessage): Promise<void> {
    this.messages.push(message);
  }

  async sendSignupNotice(notice: SignupNotice): Promise<void> {
    this.notices.push(notice);
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function isLoginPath(pathname: string): boolean {
  return pathname === '/login' || pathname === '/login/' || pathname.startsWith('/login/');
}

function resolveStatic(pathname: string, root: string): string {
  if (pathname === '/') return path.join(root, 'index.html');
  if (pathname === '/login' || pathname === '/login/') {
    return path.join(root, 'login', 'index.html');
  }
  const clean = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
  const candidate = path.join(root, clean);
  if (!candidate.startsWith(root + path.sep)) return path.join(root, 'index.html');
  return candidate;
}

let nextBuild: Awaited<ReturnType<typeof nextRelease>> | undefined;
let rollout: 'current' | 'wrong-shell' | 'ready' = 'current';
let delayStartDocument: Promise<void> | null = null;
let delayUpdateDocument: Promise<void> | undefined;
const updateRequests: string[] = [];
let changedAsset: { path: string; offline: boolean } | null = null;

async function serveStatic(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const url = new URL(req.url ?? '/', STATIC_ORIGIN);
  if (url.pathname === '/' && delayStartDocument) await delayStartDocument;
  if (updateActions && rollout === 'ready') {
    updateRequests.push(url.pathname);
    if (url.pathname === '/index.html') await delayUpdateDocument;
  }
  if (changedAsset?.path === url.pathname && changedAsset.offline) {
    req.socket.destroy();
    return;
  }
  // During a mixed real rollout the new worker sees the prior HTML with new assets.
  const root = rollout === 'wrong-shell' && upgradeFrom && url.pathname === '/index.html' ? upgradeFrom : servedDist;
  let file = resolveStatic(decodeURIComponent(url.pathname), root);
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error('not a file');
  } catch {
    // SPA fallback for application routes; /login already resolved above.
    file = path.join(root, 'index.html');
  }
  let source = await readFile(file);
  if (nextBuild && rollout !== 'current') {
    if (url.pathname === '/service-worker.js') source = nextBuild.worker;
    if (file === path.join(root, 'index.html') && rollout === 'ready') source = nextBuild.html;
  }
  if (url.pathname === changedAsset?.path) source = Buffer.concat([source, Buffer.from('\n')]);
  const login = isLoginPath(url.pathname);
  res.writeHead(200, {
    'Content-Security-Policy': login ? securityPolicies.login : securityPolicies.app,
    'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
    'Cross-Origin-Opener-Policy': login ? 'unsafe-none' : 'same-origin',
    'Cross-Origin-Embedder-Policy': login ? 'unsafe-none' : 'require-corp',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    // Match the phone test for SQLite. A warm HTTP cache would hide the
    // controlled loss of the service worker's own copy on WebKit.
    'Cache-Control': login || file.endsWith('.wasm') || path.basename(file).startsWith('worker-')
      ? 'no-store'
      : file.endsWith('index.html') || file.endsWith('service-worker.js')
        ? 'no-cache'
        : 'public, max-age=60',
  });
  res.end(source);
}

function proxyApi(req: IncomingMessage, res: ServerResponse): void {
  const forwarded = httpRequest(
    {
      host: '127.0.0.1',
      port: API_PORT,
      path: req.url,
      method: req.method,
      headers: { ...req.headers, host: `127.0.0.1:${API_PORT}` },
    },
    (upstream) => {
      res.writeHead(upstream.statusCode ?? 502, upstream.headers);
      upstream.pipe(res);
    }
  );
  forwarded.on('error', (error) => {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'PROXY_FAILED', message: error.message }));
  });
  req.pipe(forwarded);
}

async function waitForOtp(mailer: FakeMailer, email: string, from: number): Promise<string> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const message = mailer.messages.slice(from).find((item) => item.email === email);
    if (message) return message.otp;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`No OTP message for ${email}`);
}

function assertLocalConnections(policy: string): void {
  const directives = policy.split(';').map(part => part.trim()).filter(part => /^connect-src\b/i.test(part));
  assert.deepEqual(directives, ["connect-src 'self'"], 'The test app must block all external rate requests');
}

const checkedRateContexts = new WeakSet<BrowserContext>();

async function checkRateIsolation(page: Page): Promise<void> {
  if (checkedRateContexts.has(page.context())) return;
  // Use a different loopback port so a broken CSP cannot send the probe to the provider.
  // A rejected fetch alone could just be CORS or a network failure.
  const policy = await page.evaluate(origin => new Promise<string>((resolve, reject) => {
    const stop = new AbortController();
    const timer = setTimeout(() => {
      stop.abort();
      reject(new Error('Missing enforced connect-src violation'));
    }, 5000);
    document.addEventListener('securitypolicyviolation', event => {
      if (event.effectiveDirective !== 'connect-src' || event.disposition !== 'enforce' ||
          new URL(event.blockedURI).origin !== origin) return;
      clearTimeout(timer);
      stop.abort();
      resolve(event.originalPolicy);
    }, { signal: stop.signal });
    void fetch(origin + '/v6/latest/RUB', { credentials: 'omit' }).then(
      () => reject(new Error('Cross-origin rates probe escaped the app CSP')),
      () => { /* Wait for the browser's CSP event. */ },
    );
  }), `http://127.0.0.1:${API_PORT}`);
  assertLocalConnections(policy);
  checkedRateContexts.add(page.context());
}

async function login(page: Page, mailer: FakeMailer, email: string, locked = false): Promise<void> {
  const before = mailer.messages.length;
  await page.locator('#email').waitFor({ timeout: 60_000 });
  await page.locator('#email').fill(email);
  await page.locator('#request-btn').click();
  const otp = await waitForOtp(mailer, email, before);
  await page.locator('#code-step:not([hidden])').waitFor({ timeout: 30_000 });
  await page.locator('#code').fill(otp);
  await page.locator('#verify-btn').click();
  await page.waitForFunction(() => window.location.pathname === '/', undefined, {
    timeout: 60_000,
  });
  await page.getByText(locked ? 'Введите PIN' : 'Новая запись', { exact: true }).waitFor({ timeout: 90_000 });
  await checkRateIsolation(page);
}

function tab(page: Page, name: string) {
  return page.getByRole('tab', { name, exact: true });
}

async function addTransaction(page: Page, amount: string, note: string, category = 'Еда'): Promise<void> {
  await tab(page, 'Добавить').click();
  await page.getByText('Новая запись', { exact: true }).waitFor();
  await page.locator('input[placeholder="0"]:visible').fill(amount);
  await page.locator('input[placeholder="На что потратил?"]').fill(note);
  await page.getByText(category, { exact: true }).first().click();
  await page.getByText('Сохранить', { exact: true }).click();
  await page.getByText('Записано').waitFor({ timeout: 30_000 });
}

async function waitForController(page: Page): Promise<void> {
  await page.waitForFunction(
    () => !!navigator.serviceWorker?.controller,
    undefined,
    { timeout: 90_000 }
  );
}

// Neither the browser profiles nor any storage state are copied. The only
// common resource is the disposable API used by both independently logged-in wallets.
async function checkDeviceTransfer(first: Page, mailer: FakeMailer, email: string) {
  const kept = 'Transfer · keep';
  const removed = 'Transfer · remove offline';
  const settings = (page: Page) => page.getByRole('button', { name: 'Настройки', exact: true }).click();
  const enterPin = async (page: Page, digits: string) => {
    await page.getByTestId('device-pin').fill(digits);
    await page.getByTestId('submit-pin').click();
  };
  const sync = async (page: Page) => {
    await page.getByText('Синхронизировать', { exact: true }).click();
    await page.getByText('Синхронизировано', { exact: true }).waitFor({ timeout: 60_000 });
  };
  const prepare = async (page: Page, digits: string) => {
    await waitForController(page);
    await settings(page);
    await page.getByText('✓ Можно открыть без интернета', { exact: true }).waitFor();
    await page.getByText('Включить PIN', { exact: true }).click();
    await enterPin(page, digits);
    await page.getByText('Повторите PIN').waitFor();
    await enterPin(page, digits);
    await page.getByText('Заблокировать', { exact: true }).waitFor();
    await sync(page);
  };
  const reopen = async (context: BrowserContext, digits: string) => {
    const page = await context.newPage();
    await page.goto(STATIC_ORIGIN, { waitUntil: 'domcontentloaded' });
    await page.getByText('Введите PIN', { exact: true }).waitFor();
    assert.equal(await tab(page, 'Журнал').count(), 0);
    await enterPin(page, digits);
    await tab(page, 'Добавить').waitFor();
    return page;
  };
  const checkJournal = async (page: Page, expectBoth: boolean) => {
    await tab(page, 'Журнал').click();
    const saved = page.locator('.journal-record').filter({ hasText: kept });
    await saved.waitFor();
    assert.equal(await saved.count(), 1);
    assert.match(await saved.locator('.journal-amount').innerText(), /307,45\s*₽/);
    await page.getByText(removed, { exact: true }).waitFor({ state: expectBoth ? 'visible' : 'detached' });
    assert.equal(await page.locator('.journal-record').count(), expectBoth ? 2 : 1);
  };

  const original = first.context();
  await addTransaction(first, '307,45', kept);
  await addTransaction(first, '1', removed);
  await checkJournal(first, true);
  await prepare(first, '0123');
  await first.close();
  console.log('Transfer: first profile closed after syncing both records');
  const other = await chromium.launch({ executablePath: CHROMIUM, headless: true });
  try {
    const clean = await other.newContext({
      viewport: { width: 412, height: 915 }, locale: 'ru-RU', isMobile: true, hasTouch: true,
    });
    const second = await clean.newPage();
    await second.goto(STATIC_ORIGIN, { waitUntil: 'domcontentloaded' });
    await login(second, mailer, email);
    if (await second.getByTestId('metrics-notice-dismiss').isVisible()) {
      await second.getByTestId('metrics-notice-dismiss').click();
    }
    await checkJournal(second, true);
    await prepare(second, '8046');
    await second.close();
    console.log('Transfer: clean profile restored both records and set its own PIN');
    await clean.setOffline(true);
    const offline = await reopen(clean, '8046');
    offline.on('dialog', dialog => void dialog.accept());
    await checkJournal(offline, true);
    await offline.getByText(removed, { exact: true }).click();
    await offline.getByRole('button', { name: 'Удалить', exact: true }).click();
    await checkJournal(offline, false);
    await clean.setOffline(false);
    await offline.evaluate(() => window.dispatchEvent(new Event('online')));
    await settings(offline);
    await sync(offline);
  } finally {
    await other.close();
  }
  const back = await reopen(original, '0123');
  await settings(back);
  await sync(back);
  await checkJournal(back, false);
  await back.close();
  await original.setOffline(true);
  const final = await reopen(original, '0123');
  await checkJournal(final, false);
  console.log('Transfer passed: WebKit → clean Chromium → WebKit, distinct PINs, offline deletion persisted');
}

// People install from the sign-in page as well as from the wallet. A shortcut
// to /login/ would need the network even when the wallet is cached.
async function homeScreenStart(page: Page): Promise<string> {
  const links = await page.evaluate(() => ({
    manifests: Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="manifest"]'), link => link.href),
    icon: document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]')?.href,
  }));
  assert.deepEqual(links.manifests, [STATIC_ORIGIN + '/manifest.json']);
  assert.equal(links.icon, STATIC_ORIGIN + '/apple-touch-icon.png');
  const response = await page.request.get(links.manifests[0]!, { maxRedirects: 0 });
  assert.equal(response.status(), 200);
  const manifest = await response.json();
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.id, '/');
  assert.equal(manifest.start_url, '/');
  return new URL(manifest.start_url, response.url()).href;
}

async function main(): Promise<void> {
  const versions = upgradeFrom && await upgradeVersions(upgradeFrom, currentDist);
  if (autoUpdate && !versions) nextBuild = await nextRelease(currentDist);
  const caddy = await readFile(path.join(process.cwd(), 'deploy/Caddyfile'), 'utf8');
  const policies = [...caddy.matchAll(/Content-Security-Policy "([^"\n]+)"/g)];
  if (policies.length !== 2) throw new Error('Expected the login and app Caddy security policies');
  // Serve the same restriction to every profile and cached shell. Playwright routing
  // would disable the HTTP cache and interfere with WebKit's SQLite worker.
  const appPolicy = policies[1]![1]!.replace("connect-src 'self' https://open.er-api.com;", "connect-src 'self';");
  assertLocalConnections(appPolicy);
  securityPolicies = { login: policies[0]![1]!, app: appPolicy };
  const runtimeUrl = assertTestUrl(
    (process.env.TEST_DATABASE_URL ?? '').trim() ||
      toTestUrl(process.env.DATABASE_URL) ||
      ''
  );
  const migrationUrl = assertTestUrl(
    (process.env.TEST_MIGRATION_DATABASE_URL ?? '').trim() ||
      toTestUrl(process.env.MIGRATION_DATABASE_URL ?? process.env.ADMIN_DATABASE_URL) ||
      ''
  );
  const targets = assertDisposableTestDatabase(runtimeUrl, migrationUrl);
  await mkdir(ARTIFACTS, { recursive: true });

  await runServerMigrations({
    connectionString: targets.migrationUrl,
    sslMode: 'disable',
    sslCaPath: null,
  });
  const admin = createPool({
    connectionString: targets.migrationUrl,
    sslMode: 'disable',
    sslCaPath: null,
    max: 4,
    connectionTimeoutMs: 5_000,
    statementTimeoutMs: 10_000,
    applicationName: 'trippocket-browser-e2e-admin',
  });
  const runtime = createPool({
    connectionString: targets.runtimeUrl,
    sslMode: 'disable',
    sslCaPath: null,
    max: 8,
    connectionTimeoutMs: 5_000,
    statementTimeoutMs: 15_000,
    applicationName: 'trippocket-browser-e2e-runtime',
  });

  let app: Awaited<ReturnType<typeof buildApp>>['app'] | null = null;
  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  let webKitHome: string | undefined;
  let staticServer: ReturnType<typeof createServer> | null = null;

  try {
    await admin.query(`TRUNCATE TABLE ${TABLES} RESTART IDENTITY CASCADE`);
    const env = parseEnv({
      NODE_ENV: 'test',
      AUTH_TEST_MODE: 'true',
      ...(signup ? { TURNSTILE_SITE_KEY: 'fixture-key', TURNSTILE_SECRET_KEY: 'local-fixture' } : {}),
      PUBLIC_ORIGIN: STATIC_ORIGIN,
      DATABASE_URL: runtimeUrl,
      BETTER_AUTH_SECRET: 'browser-e2e-secret-with-enough-entropy-1234567890',
      OTP_MIN_RESPONSE_MS: '0',
      OTP_COOLDOWN_SECONDS: '0',
      OTP_EMAIL_HOURLY_LIMIT: '100',
      OTP_IP_HOURLY_LIMIT: '100',
      OTP_GLOBAL_DAILY_LIMIT: '1000',
      OTP_VERIFY_EMAIL_MAX: '100',
      OTP_VERIFY_IP_MAX: '100',
      SYNC_HTTP_OWNER_LIMIT: '100000',
      SYNC_HTTP_GLOBAL_LIMIT: '100000',
      SYNC_HTTP_MAX_INFLIGHT_PER_OWNER: '32',
      SYNC_HTTP_MAX_INFLIGHT: '128',
      SYNC_HTTP_MAX_TRACKED_OWNERS: '1024',
    });
    const mailer = new FakeMailer();
    const built = await buildApp({
      env, pool: runtime, mailer,
      turnstile: signup ? { verify: async token => token === 'fixture-response' } : null,
    });
    app = built.app;
    await app.listen({ host: '127.0.0.1', port: API_PORT });

    staticServer = createServer((req, res) => {
      const url = new URL(req.url ?? '/', STATIC_ORIGIN);
      if (
        url.pathname.startsWith('/api/') ||
        url.pathname === '/healthz' ||
        url.pathname === '/readyz'
      ) {
        proxyApi(req, res);
        return;
      }
      void serveStatic(req, res).catch((error) => {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end(String(error));
      });
    });
    await new Promise<void>((resolve) => staticServer!.listen(STATIC_PORT, '127.0.0.1', resolve));

    const emailA = `browser-e2e-a-${Date.now()}@example.com`;
    const emailB = `browser-e2e-b-${Date.now()}@example.com`;
    if (signup) {
      // Only B is a member. A has to enroll through the real request and verification routes.
      await admin.query(`INSERT INTO "user"(id, name, email, "emailVerified") VALUES ('owner','Owner',$1,true)`, [emailB]);
      await admin.query('INSERT INTO allowed_emails (email) VALUES ($1)', [emailB]);
      await admin.query('INSERT INTO registration_policy (recipient, origin, enabled) VALUES ($1,$2,true)', [emailB, STATIC_ORIGIN]);
    } else {
      await admin.query('INSERT INTO allowed_emails (email) VALUES ($1), ($2)', [emailA, emailB]);
    }

    const responsive = process.env.PWA_RESPONSIVE === '1';
    const options = {
      isMobile: responsive || useWebKit || history || conflicts || daily || guide,
      hasTouch: responsive || useWebKit || history || conflicts || daily || guide,
      ...(daily ? { timezoneId: 'America/New_York' } : {}),
      viewport: { width: 390, height: 844 },
      locale: 'ru-RU',
      permissions: [],
      acceptDownloads: true,
    };
    if (useWebKit) {
      // Private WebKit contexts reject OPFS getDirectory(), which Expo SQLite needs.
      // On macOS, OPFS survives even a fresh userDataDir. Isolate Cocoa's home
      // as well, so each run gets a new file pool without deleting shared data.
      webKitHome = await mkdtemp(path.join(tmpdir(), 'trippocket-webkit-'));
      context = await webkit.launchPersistentContext(path.join(webKitHome, 'profile'), {
        ...options,
        headless: true,
        env: { ...process.env, HOME: webKitHome, CFFIXED_USER_HOME: webKitHome },
      });
    } else {
      browser = await chromium.launch({
        executablePath: CHROMIUM,
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
      });
      context = await browser.newContext(options);
    }
    if (!responsive) await checkLoginChallenge(context, STATIC_ORIGIN);
    const page = await context.newPage();
    if (autoUpdate) await watchHourlyCheck(page);
    if (signup) {
      await simulateEmbeddedBrowser(page, STATIC_ORIGIN);
      // Only the loopback login page uses the fake provider. Keeping a
      // Playwright route active can prevent WebKit loading SQLite's Blob worker.
      await page.addInitScript({ content: `
        if (location.origin === ${JSON.stringify(STATIC_ORIGIN)} && location.pathname.startsWith('/login/')) {
          ${challengeFixture}
        }
      ` });
    }
    const cdp = useDeviceKey ? await context.newCDPSession(page) : null;
    let authenticatorId = '';
    if (cdp) {
      await cdp.send('WebAuthn.enable');
      const virtual = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
        protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
        hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
      } });
      authenticatorId = virtual.authenticatorId;
    }
    // Install before the production transport captures its fetch function.
    await page.addInitScript(() => {
      const original = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const stall = sessionStorage.getItem('test-hang-me');
        if (String(input) === '/api/me' && stall) {
          if (stall === 'twice') sessionStorage.setItem('test-hang-me', 'once');
          else sessionStorage.removeItem('test-hang-me');
          performance.mark('test-me-stalled');
          return new Promise<Response>(() => {});
        }
        return original(input, init);
      };
    });
    const acceptDialog = (dialog: Dialog) => void dialog.accept().catch(() => {});
    if (!conflicts && !daily) page.on('dialog', acceptDialog);
    page.on('console', (message) => {
      if (message.type() === 'error') {
        console.log(`[browser console] ${message.text()}`);
      }
    });

    console.log(signup ? 'Opening the app as a new user' : '1. opening the app with an invitation');
    await page.goto(STATIC_ORIGIN, { waitUntil: 'domcontentloaded' });
    await page.waitForURL('**/login/**', { timeout: 60_000 });
    await page.locator('#email').waitFor({ timeout: 60_000 });
    const installedStart = await homeScreenStart(page);
    await page.locator('#metrics-notice').filter({ hasText: 'События связаны с аккаунтом до 90 дней' }).waitFor();
    await page.screenshot({ path: path.join(ARTIFACTS, '00-login.png'), animations: 'disabled' });
    if (responsive) return await runResponsiveSuite(page, path.join(ARTIFACTS, 'responsive'), () => login(page, mailer, emailA));
    if (signup) {
      const notice = page.locator('#signup-notice');
      await notice.waitFor();
      await page.locator('#browser-hint').filter({ hasText: 'Safari' }).waitFor();
      assert.ok(await page.locator('[data-i18n="installHint"]').isHidden());
      assert.match(await notice.innerText(), /владельцу TripPocket/);
      assert.equal((await page.locator('body').innerText()).includes(emailB), false);
      const signIn = async () => {
        await page.locator('#fixture-verify').click();
        await login(page, mailer, emailA);
      };
      await signIn();
      await page.getByTestId('metrics-notice-dismiss').click();
      await checkEmbeddedWallet(page, ARTIFACTS);
      await page.getByText('Выйти', { exact: true }).click();
      await page.waitForURL('**/login/**', { timeout: 60_000 });
      await page.locator('#email').waitFor();
      assert.ok(await page.locator('#browser-hint').isHidden());
      await signIn();
      await checkOfflineRetry(page);
      assert.deepEqual(mailer.messages.map(m => m.email), [emailA, emailA]);
      assert.equal(mailer.notices.length, 1);
      assert.equal(mailer.notices[0]!.address, emailA);
      assert.equal(mailer.notices[0]!.recipient, emailB);
      assert.deepEqual((await admin.query('SELECT state, attempts FROM signup_notices')).rows, [{ state: 'sent', attempts: 1 }]);
      console.log('Signup passed: uninvited user, sync, logout, second sign-in, one owner notification.');
      return;
    }
    for (const colorScheme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme });
      await assertViewportTheme(page, colorScheme);
    }
    if (recovery) await interruptFirstSetup(page, STATIC_ORIGIN);
    await login(page, mailer, emailA);
    await page.getByTestId('metrics-notice').waitFor();
    assert.equal(await homeScreenStart(page), installedStart);
    await page.screenshot({ path: path.join(ARTIFACTS, 'metrics-notice.png'), animations: 'disabled' });
    await page.getByTestId('metrics-notice-dismiss').click();
    await page.getByTestId('metrics-notice').waitFor({ state: 'detached' });
    const form = page.locator('.tp-entry');
    await form.getByText('Еда', { exact: true }).waitFor();
    if (handoff) return await checkDeviceTransfer(page, mailer, emailA);
    if (recovery) {
      await waitForController(page);
      const owner: string = await page.evaluate(async () => (await (await fetch('/api/me')).json()).user.id);
      return await checkAccountRecovery(page, STATIC_ORIGIN, ARTIFACTS,
        (amount, note) => addTransaction(page, amount, note),
        () => withTenant(runtime, owner, async client => {
          const records = await client.query('SELECT amount FROM transactions WHERE owner_id=$1', [owner]);
          assert.deepEqual(records.rows.map(row => Number(row.amount)), [125]);
        }));
    }
    if (guide) {
      await waitForController(page);
      const owner: string = await page.evaluate(async () => (await (await fetch('/api/me')).json()).user.id);
      await checkFirstUse(page, ARTIFACTS);
      await withTenant(runtime, owner, async client => {
        for (const table of ['trips', 'funds', 'fund_entries', 'transactions']) {
          const result = await client.query('SELECT count(*) AS n FROM ' + table + ' WHERE owner_id=$1', [owner]);
          assert.equal(Number(result.rows[0].n), 0, 'demo must not write ' + table);
        }
      });
      console.log('Offline guides, sharing, clipboard and absence of wallet writes verified.');
      return;
    }
    if (autoUpdate) {
      await waitForController(page);
      const owner: string = await page.evaluate(async () => (await (await fetch('/api/me')).json()).user.id);
      if (updateActions) {
        await checkUpdateActions(page, installedStart, currentDist, ARTIFACTS, (release, gate) => {
          nextBuild = release;
          delayUpdateDocument = gate;
          rollout = 'ready';
          updateRequests.length = 0;
          return updateRequests;
        });
        await withTenant(runtime, owner, async client => {
          const records = await client.query('SELECT count(*) AS n FROM transactions WHERE owner_id=$1', [owner]);
          assert.equal(Number(records.rows[0].n), 0);
        });
        console.log('Update actions passed without adding a purchase.');
        return;
      }
      const update = versions ? { current: versions.before, next: versions.after } : nextBuild;
      assert.ok(update);
      await checkAutoUpdate(page, installedStart, update, mode => { servedDist = currentDist; rollout = mode; },
        amounts => withTenant(runtime, owner, async client => {
          const records = await client.query('SELECT amount FROM transactions WHERE owner_id=$1 ORDER BY amount', [owner]);
          assert.deepEqual(records.rows.map(row => Number(row.amount)), amounts);
          const journal = await client.query(
            "SELECT count(*) AS n FROM sync_journal WHERE owner_id=$1 AND entity='transactions'", [owner]);
          assert.equal(Number(journal.rows[0].n), amounts.length);
        }));
      await context.setOffline(true);
      await tab(page, 'Обзор').click();
      await page.locator('.report-details').click();
      await page.getByRole('group', { name: 'Доли расходов по категориям' }).getByRole('button', { name: /Еда, 100%/ }).waitFor();
      await tab(page, 'Копилки').click();
      await page.locator('.tp-funds .tp-how').click();
      await page.locator('.tp-sheet .sheet-main').click();
      await page.getByText('Деньги отложены', { exact: true }).waitFor();
      console.log('Offline report and fund guide opened after automatic upgrade:', update.current, '→', update.next);
      return;
    }
    if (daily) {
      const owner: string = await page.evaluate(async () => (await (await fetch('/api/me')).json()).user.id);
      const expected = await checkDailyEntry(page, ARTIFACTS);
      await withTenant(runtime, owner, async client => {
        const { rows } = await client.query('SELECT amount, spent_at FROM transactions WHERE owner_id=$1', [owner]);
        assert.equal(rows.length, 1);
        assert.equal(Number(rows[0].amount), 15.5);
        assert.equal(Number(rows[0].spent_at), expected.spentAt);
        const trips = await client.query('SELECT budget, start_date, end_date FROM trips WHERE owner_id=$1', [owner]);
        assert.equal(trips.rows.length, 1);
        assert.equal(Number(trips.rows[0].budget), 1234.56);
        assert.equal(Number(trips.rows[0].start_date), expected.tripStart);
        assert.equal(Number(trips.rows[0].end_date), expected.tripEnd);
        const funds = await client.query('SELECT budget, goal, target_date FROM funds WHERE owner_id=$1', [owner]);
        assert.equal(funds.rows.length, 1);
        assert.equal(funds.rows[0].budget, null);
        assert.equal(Number(funds.rows[0].goal), 1510);
        assert.equal(funds.rows[0].target_date, null);
        const deposits = await client.query('SELECT type, amount, source, personal_amount, spent_at FROM fund_entries WHERE owner_id=$1', [owner]);
        assert.equal(deposits.rows.length, 1);
        assert.equal(deposits.rows[0].type, 'deposit');
        assert.equal(deposits.rows[0].source, 'me');
        assert.equal(deposits.rows[0].personal_amount, null);
        assert.equal(Number(deposits.rows[0].amount), 50);
        assert.equal(Number(deposits.rows[0].spent_at), expected.depositedAt);
      });
      console.log('Daily entry passed: one purchase, trip, fund and deposit synced with exact amounts and local times');
      const { salaryAt, purchaseAt } = await checkFutureEntries(page, ARTIFACTS);
      await withTenant(runtime, owner, async client => {
        const { rows } = await client.query(
          'SELECT type, amount, spent_at FROM transactions WHERE owner_id=$1 ORDER BY spent_at', [owner]);
        assert.equal(rows.length, 3);
        assert.deepEqual(rows.slice(1).map(row => [row.type, Number(row.amount), Number(row.spent_at)]),
          [['income', 7811, salaryAt], ['expense', 246, purchaseAt]]);
        const remaining = await client.query('SELECT type FROM fund_entries WHERE owner_id=$1', [owner]);
        assert.deepEqual(remaining.rows, [{ type: 'deposit' }]);
      });
      console.log('Future entries passed: January totals, year rollover and exactly one synced row per entry');
      return;
    }
    if (conflicts) {
      const owner: string = await page.evaluate(async () => (await (await fetch('/api/me')).json()).user.id);
      return await checkSettingConflicts(page, CHROMIUM, ARTIFACTS, p => login(p, mailer, emailA), addTransaction,
        (entity, key) => withTenant(runtime, owner, async client => {
          const journal = await client.query(
            'SELECT count(*) AS n FROM sync_journal WHERE owner_id=$1 AND entity=$2 AND ($3::text IS NULL OR record_key=$3)',
            [owner, entity, key ?? null]);
          return Number(journal.rows[0].n);
        }), versions ? { ...versions, serve: () => { servedDist = currentDist; } } : undefined);
    }
    if (history) return await checkLongHistory(page, approveBackup, ARTIFACTS);
    if (versions) {
      await waitForController(page);
      const owner: string = await page.evaluate(async () => (await (await fetch('/api/me')).json()).user.id);
      return await checkUpgrade(page, installedStart, versions, () => { servedDist = currentDist; },
        addTransaction, expected => withTenant(runtime, owner, async client => {
          const rows = await client.query('SELECT amount FROM transactions WHERE owner_id=$1', [owner]);
          assert.equal(rows.rows.length, expected);
          if (expected) assert.equal(Number(rows.rows[0].amount), 18.75);
          const journal = await client.query(
            "SELECT count(*) AS n FROM sync_journal WHERE owner_id=$1 AND entity='transactions'", [owner]);
          assert.equal(Number(journal.rows[0].n), expected);
        }));
    }
    await checkWalletThemes(page);
    assert.equal(await form.getByRole('switch').count(), 0);
    const amountInput = form.getByLabel('Сумма', { exact: true });
    const dateButton = form.getByRole('button', { name: 'Дата и время' });
    await dateButton.click();
    const dayInput = form.locator('input[type=datetime-local]');
    await form.getByRole('button', { name: 'Вчера', exact: true }).click();
    assert.match(await dateButton.innerText(), /Вчера/);
    await dateButton.click();
    const previousDate = new Date();
    previousDate.setDate(previousDate.getDate() - 1);
    assert.equal(new Date(await dayInput.inputValue()).toDateString(), previousDate.toDateString());
    await dayInput.fill('2026-03-20T14:50');
    await page.screenshot({ path: path.join(ARTIFACTS, 'entry-calendar.png') });
    await form.getByRole('button', { name: 'Готово', exact: true }).click();
    await dateButton.click();
    assert.equal(await dayInput.inputValue(), '2026-03-20T14:50');
    await dayInput.fill('2024-02-29T23:59');
    await form.getByRole('button', { name: 'Готово', exact: true }).click();
    assert.match(await dateButton.innerText(), /29\.02\.24/);
    await dateButton.click();
    assert.equal(await dayInput.inputValue(), '2024-02-29T23:59');
    await form.getByRole('button', { name: 'Сегодня', exact: true }).click();
    assert.match(await dateButton.innerText(), /Сегодня/);
    assert.equal(await amountInput.getAttribute('inputmode'), 'decimal');
    await amountInput.fill('10,50');
    await amountInput.pressSequentially('abc');
    assert.equal(await amountInput.inputValue(), '10,50');
    await form.getByText('Доход', { exact: true }).click();
    assert.equal(await form.getByLabel('Сфера', { exact: true }).count(), 0);
    await form.getByPlaceholder('Откуда доход?').waitFor();
    await form.getByText('Расход', { exact: true }).click();
    const currencyPicker = form.getByRole('combobox', { name: 'Валюта', exact: true });
    await currencyPicker.selectOption('EUR');
    await currencyPicker.selectOption('RUB');
    const method = form.getByLabel('Откуда платим', { exact: true });
    assert.equal(await method.inputValue(), 'card');
    await form.getByText('Еда', { exact: true }).click();
    await amountInput.fill('1250');
    await page.screenshot({ path: path.join(ARTIFACTS, 'apple-entry.png'), animations: 'disabled' });
    assert.equal(await form.locator('.entry-chips button').count(), 8);
    assert.equal(await form.getByRole('button', { name: 'Ещё', exact: true }).count(), 0);
    assert.equal(await form.getByText('Шаблоны', { exact: true }).count(), 0);
    await form.getByRole('button', { name: 'Калькулятор', exact: true }).click();
    await amountInput.fill('150');
    await form.getByRole('button', { name: '+', exact: true }).click();
    assert.equal(await amountInput.inputValue(), '150+');
    assert.ok(await amountInput.evaluate((node) => document.activeElement === node));
    await amountInput.press('End');
    await amountInput.pressSequentially('30');
    await form.getByText('= 180 ₽', { exact: true }).waitFor();
    // Editing an expression must not append to the wrong end or commit it.
    await amountInput.evaluate((input: HTMLInputElement) => input.setSelectionRange(3, 4));
    await form.getByRole('button', { name: '−', exact: true }).click();
    assert.equal(await amountInput.inputValue(), '150-30');
    await form.getByText('= 120 ₽', { exact: true }).waitFor();
    await form.locator('.entry-math button').last().click();
    assert.equal(await amountInput.inputValue(), '15030');
    await form.getByRole('button', { name: '+', exact: true }).click();
    assert.equal(await amountInput.inputValue(), '150+30');
    await amountInput.press('Enter');
    assert.ok(await amountInput.evaluate(node => document.activeElement !== node));
    assert.equal(await amountInput.inputValue(), '150+30');
    assert.equal(await form.locator('.entry-saved').count(), 0);
    await form.getByText('Еда', { exact: true }).click();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(ARTIFACTS, '01-signed-in.png') });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => document.querySelector<HTMLElement>('.tp-entry')?.style.colorScheme === 'dark');
    assert.equal(await form.evaluate((node) => getComputedStyle(node).backgroundColor), 'rgb(8, 9, 11)');
    await page.screenshot({ path: path.join(ARTIFACTS, 'entry-dark.png') });
    await page.setViewportSize({ width: 320, height: 640 });
    await page.waitForFunction(() => document.querySelectorAll('[role=tab]')[0]?.getBoundingClientRect().bottom <= 640);
    await form.getByRole('button', { name: 'Сохранить' }).waitFor();
    assert.ok(await form.locator('.entry-scroll').evaluate((node) => node.scrollWidth <= node.clientWidth));
    await page.screenshot({ path: path.join(ARTIFACTS, 'entry-320.png') });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 390, height: 844 });

    console.log('2. adding a transaction through the real UI');
    await form.getByRole('button', { name: 'Калькулятор', exact: true }).click();
    await method.selectOption('cash');
    await addTransaction(page, '123.45', 'Browser smoke');
    assert.equal(await method.inputValue(), 'card');
    await tab(page, 'Журнал').click();
    await page.getByText('Browser smoke').waitFor({ timeout: 30_000 });
    await page.screenshot({ path: path.join(ARTIFACTS, '02-journal.png') });
    const journal = page.locator('.tp-journal');
    await journal.locator('[aria-controls="journal-search"]').click();
    await journal.getByRole('searchbox').fill('missing text');
    await journal.getByText('Ничего не найдено').waitFor();
    await journal.getByRole('button', { name: 'Очистить поиск' }).click();
    await journal.getByText('Browser smoke').waitFor();

    console.log('2b. editing the transaction and checking the other tabs render');
    await page.getByText('Browser smoke').click();
    await page.getByText('Изменить', { exact: true }).waitFor({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Удалить', exact: true }).waitFor({ timeout: 30_000 });
    assert.equal(await page.locator('.tp-edit-entry').getByRole('button', { name: 'Наличные', exact: true }).getAttribute('aria-pressed'), 'true');
    const editAmount = page.locator('input:visible').first();
    await editAmount.fill('130');
    await page.screenshot({ path: path.join(ARTIFACTS, 'edit-entry.png'), animations: 'disabled' });
    await page.getByText('Сохранить', { exact: true }).filter({ visible: true }).click();
    await tab(page, 'Журнал').click();
    await page.getByText(/130/).first().waitFor({ timeout: 30_000 });
    await tab(page, 'Обзор').click();
    const report = page.locator('.report');
    const total = page.getByTestId('report-total');
    await total.filter({ hasText: '130 ₽' }).waitFor({ timeout: 30_000 });
    const monthTab = report.getByRole('button', { name: 'Месяц', exact: true });
    assert.equal(await monthTab.getAttribute('aria-pressed'), 'true');
    await report.getByTestId('report-saved').waitFor();
    await report.getByRole('button', { name: '7 дней' }).click();
    assert.equal(await report.locator('.report-bars').first().getByRole('button').count(), 7);
    await report.locator('.report-bars').first().getByRole('button').last().click();
    await report.locator('.report-entries').getByText(/Browser smoke/).waitFor();
    const barArea = await report.locator('.report-bars').first().boundingBox();
    assert.ok(barArea);
    await page.mouse.move(barArea.x + 7, barArea.y + 24);
    await page.mouse.down();
    await page.mouse.move(barArea.x + barArea.width / 2, barArea.y + 24, { steps: 6 });
    await page.mouse.up();
    assert.equal(await report.locator('.report-bars').first().getByRole('button').nth(3).getAttribute('aria-pressed'), 'true');
    await report.getByRole('button', { name: 'Сегодня' }).click();
    assert.equal(await report.locator('.report-bars').count(), 0);
    await monthTab.click();
    await report.getByTestId('report-saved').waitFor();
    await report.getByRole('button', { name: '30 дней' }).click();
    await page.screenshot({ path: path.join(ARTIFACTS, '07-overview.png') });
    await tab(page, 'Поездки').click();
    await page.getByText('Во сколько обойдётся поездка?', { exact: true }).waitFor({ timeout: 30_000 });
    await tab(page, 'Копилки').click();
    await page.getByText('На что хотите накопить?', { exact: true }).waitFor({ timeout: 30_000 });

    console.log('2b-extra. creating and editing a trip and a savings fund');
    await tab(page, 'Поездки').click();
    await page.screenshot({ path: path.join(ARTIFACTS, 'trips-empty.png') });
    await page.getByRole('button', { name: 'Новая поездка', exact: true }).click();
    await page.getByPlaceholder('Например, Аргентина 2026').fill('Browser trip');
    await page.screenshot({ path: path.join(ARTIFACTS, 'trip-form.png'), animations: 'disabled' });
    await page.getByText('Создать', { exact: true }).filter({ visible: true }).click();
    await page.getByText('Browser trip', { exact: true }).waitFor();
    await page.locator('.tp-trips .tp-how').waitFor();
    await page.locator('.tp-trip-intro').filter({ hasText: /Отмечайте каждую покупку отдельно/ }).waitFor();
    await tab(page, 'Добавить').click();
    const link = form.getByRole('switch', { name: /Добавить в поездку.*Browser trip/ });
    await link.waitFor();
    assert.equal(await link.getAttribute('aria-checked'), 'false');
    const sphereSelect = form.getByLabel('Сфера', { exact: true });
    const ordinary = await sphereSelect.inputValue();
    await link.click();
    assert.equal(await link.getAttribute('aria-checked'), 'true');
    assert.notEqual(await sphereSelect.inputValue(), ordinary);
    await amountInput.fill('85');
    await form.getByText('Еда', { exact: true }).click();
    await page.screenshot({ path: path.join(ARTIFACTS, 'entry-trip.png') });
    await addTransaction(page, '85', 'Trip entry');
    assert.equal(await link.getAttribute('aria-checked'), 'false');
    assert.equal(await sphereSelect.inputValue(), ordinary);
    await tab(page, 'Журнал').click();
    await journal.locator('.journal-record').filter({ hasText: /✈.*Trip entry/ }).waitFor();
    await tab(page, 'Поездки').click();
    await page.locator('.tp-trip-numbers').getByText('85 ₽').waitFor();
    assert.equal(await page.locator('.tp-trip-intro').count(), 0, 'hide the hint after recording the first trip expense');
    await page.screenshot({ path: path.join(ARTIFACTS, 'postcard.png') });
    await page.getByRole('button', { name: 'Обзор поездки' }).click();
    await report.locator('.report-amount').filter({ hasText: '85 ₽' }).waitFor();
    await report.getByLabel('Кошелёк или поездка').selectOption('');
    await total.filter({ hasText: '215 ₽' }).waitFor();
    await report.getByRole('button', { name: 'Фильтры' }).click();
    await report.getByText('Без поездок', { exact: true }).click();
    await total.filter({ hasText: '130 ₽' }).waitFor();
    await report.getByRole('button', { name: '30 дней' }).click();
    await report.locator('.report-details').click();
    await report.locator('.report-section').filter({ hasText: 'Движение денег' }).getByText('215 ₽', { exact: true }).waitFor();
    await report.getByRole('button', { name: 'К обзору' }).click();
    await report.getByRole('button', { name: 'Фильтры' }).click();
    await report.getByRole('checkbox', { name: 'Без поездок' }).uncheck();
    await total.filter({ hasText: '215 ₽' }).waitFor();
    await page.getByRole('button', { name: 'Настройки', exact: true }).click();
    const tripExport = page.waitForEvent('download');
    await page.getByText('Экспорт данных (JSON)', { exact: true }).click();
    const exportFile = await (await tripExport).path();
    const tripBackup = JSON.parse(await readFile(exportFile, 'utf8')) as {
      trips: { id: string }[];
      transactions: { payment_method?: string | null; note: string; trip_id: string | null; amount_home: number; amount_base: number | null }[];
    };
    const linkedRow = tripBackup.transactions.find((row) => row.note === 'Trip entry');
    assert.ok(linkedRow);
    assert.equal(linkedRow.trip_id, tripBackup.trips[0].id);
    assert.equal(linkedRow.payment_method, 'card');
    assert.equal(tripBackup.transactions.find(row => row.note === 'Browser smoke')?.payment_method, 'cash');
    assert.equal(linkedRow.amount_base, 85);
    assert.equal(linkedRow.amount_home, 85);
    assert.equal(tripBackup.transactions.find((row) => row.note === 'Browser smoke')?.trip_id, null);
    await tab(page, 'Поездки').click();
    await page.getByRole('button', { name: 'Изменить: Browser trip', exact: true }).click();
    await page.getByPlaceholder('Например, Аргентина 2026').fill('Updated trip');
    await page.getByText('Сохранить', { exact: true }).filter({ visible: true }).click();
    await page.getByRole('button', { name: 'Изменить: Updated trip', exact: true }).click();
    await page.getByRole('button', { name: 'Удалить', exact: true }).filter({ visible: true }).click();
    await tab(page, 'Поездки').click();
    await page.getByText('Во сколько обойдётся поездка?', { exact: true }).waitFor();

    await tab(page, 'Копилки').click();
    await page.getByRole('alert').waitFor({ state: 'hidden' });
    await page.screenshot({ path: path.join(ARTIFACTS, 'funds-empty.png') });
    await page.getByRole('button', { name: 'Новая копилка', exact: true }).click();
    await page.getByPlaceholder('Например, ремонт').fill('Свадьба');
    await page.getByPlaceholder('100000').fill('1000');
    await page.screenshot({ path: path.join(ARTIFACTS, 'fund-form.png'), animations: 'disabled' });
    await page.getByText('Сохранить', { exact: true }).filter({ visible: true }).click();
    await page.getByText('Свадьба', { exact: true }).waitFor();
    await page.locator('.tp-funds .tp-how').waitFor();
    await page.screenshot({ path: path.join(ARTIFACTS, 'fund-card.png') });
    await page.getByText('Свадьба', { exact: true }).click();
    await page.getByText('Отложить', { exact: true }).click();
    await page.locator('input[placeholder="0"]:visible').fill('500');
    await page.getByPlaceholder('Например, с зарплаты').fill('С зарплаты');
    const assertPersonalOnly = async () => {
      assert.equal(await page.getByText(/^(Чьи деньги|Мои родители|Родители невесты|Мои|Всё я|Не я|Сколько здесь моих денег\?)$/)
        .filter({ visible: true }).count(), 0);
      assert.equal(await page.getByPlaceholder('Укажите сумму, даже если это 0').count(), 0);
    };
    await assertPersonalOnly();
    await page.getByText('Остаток и ваши накопления вырастут на 500 ₽. Расходов не будет.').waitFor();
    await page.screenshot({ path: path.join(ARTIFACTS, 'fund-entry.png'), animations: 'disabled' });
    await page.getByText('Сохранить', { exact: true }).filter({ visible: true }).click();
    await page.locator('.fd-entry-list').getByText('С зарплаты', { exact: true }).waitFor();
    const detail = page.locator('.fund-detail');
    await detail.locator('.tp-how').click();
    await page.locator('.tp-sheet .sheet-main').click();
    await page.locator('.tp-sheet-close').click();
    await detail.locator('.fd-balance').filter({ hasText: '500 ₽' }).waitFor();
    await detail.locator('.fd-actions').getByText('Потратить').click();
    await page.locator('input[placeholder="0"]:visible').fill('40');
    const saveFund = page.getByText('Сохранить', { exact: true }).filter({ visible: true });
    await page.getByPlaceholder('Например, краска для стен').fill('Заказ цветов');
    await page.getByText('В журнале появится расход на 40 ₽. Он уменьшит остаток копилки.').waitFor();
    await assertPersonalOnly();
    await saveFund.click();
    await detail.locator('.fd-balance').filter({ hasText: '460 ₽' }).waitFor();
    assert.equal(await detail.locator('.fd-sources').count(), 0);
    assert.doesNotMatch(await detail.locator('.fd-entry-list').first().innerText(), /Моя часть|Мои|родител/i);
    await detail.getByLabel('Период динамики баланса').selectOption('month');
    await detail.getByLabel('Период динамики баланса').selectOption('all');
    await page.screenshot({ path: path.join(ARTIFACTS, 'fund-history.png'), animations: 'disabled' });
    await detail.locator('.fd-back').click();
    await tab(page, 'Журнал').click();
    const fundPurchase = journal.locator('.journal-record').filter({ hasText: 'Заказ цветов' });
    await fundPurchase.waitFor();
    assert.equal(await fundPurchase.count(), 1);
    assert.match(await fundPurchase.innerText(), /40 ₽/);
    assert.doesNotMatch(await fundPurchase.innerText(), /Моя часть/);
    assert.match(await fundPurchase.innerText(), /Крупные/);
    await journal.getByText('Перевод в копилку', { exact: true }).waitFor();
    await journal.locator('.journal-summary').getByText('170 ₽', { exact: true }).waitFor();
    await page.screenshot({ path: path.join(ARTIFACTS, 'fund-journal.png'), animations: 'disabled' });
    await fundPurchase.click();
    const fundAmount = page.locator('input[placeholder="0"]:visible');
    await page.getByText('Крупные → Свадьба', { exact: true }).filter({ visible: true }).waitFor();
    assert.equal(await fundAmount.inputValue(), '40');
    await assertPersonalOnly();
    await fundAmount.fill('120');
    await saveFund.click();
    await fundPurchase.filter({ hasText: '120 ₽' }).waitFor();
    await journal.locator('.journal-summary').getByText('250 ₽', { exact: true }).waitFor();
    assert.equal(await fundPurchase.count(), 1);
    await tab(page, 'Копилки').click();
    await page.locator('.tp-funds .fund-card').filter({ hasText: 'Свадьба' }).getByText('380 ₽', { exact: true }).waitFor();
    await tab(page, 'Обзор').click();
    await total.filter({ hasText: '250 ₽' }).waitFor();
    await report.locator('.report-item').filter({ hasText: 'Свадьба' }).first().waitFor();
    await tab(page, 'Добавить').click();
    const source = page.locator('.entry-payment select');
    const fundCurrency = form.locator('.entry-amount label');
    await source.selectOption({ label: 'Свадьба · RUB' });
    await form.locator('.entry-fund-context').getByText('Свадьба', { exact: true }).waitFor();
    assert.ok(await amountInput.isVisible(), 'The amount must remain visible after selecting a fund');
    assert.ok(await fundCurrency.isVisible(), 'The fund currency must be visible before entering an amount');
    assert.equal((await fundCurrency.innerText()).trim(), '₽');
    assert.equal(await currencyPicker.count(), 0, 'Fund purchases have a fixed currency');
    await amountInput.fill('60');
    await assertPersonalOnly();
    await page.getByPlaceholder('На что потратил?').fill('Оплата из формы');
    await page.screenshot({ path: path.join(ARTIFACTS, 'fund-from-add.png'), animations: 'disabled' });
    await page.locator('.entry-save').click();
    await page.locator('.entry-saved').waitFor();
    assert.equal(await source.inputValue(), 'card');
    assert.ok(await amountInput.isVisible(), 'The next amount must be visible after saving a fund purchase');
    assert.ok(await currencyPicker.isVisible(), 'Saving a fund purchase must restore the card currency control');
    assert.ok(await currencyPicker.isEnabled());
    await tab(page, 'Журнал').click();
    const fromAdd = journal.locator('.journal-record').filter({ hasText: 'Оплата из формы' });
    await fromAdd.filter({ hasText: '60 ₽' }).waitFor();
    assert.equal(await fromAdd.count(), 1);
    assert.doesNotMatch(await fromAdd.innerText(), /Моя часть/);
    await journal.locator('.journal-summary').getByText('310 ₽', { exact: true }).waitFor();
    await tab(page, 'Копилки').click();
    await page.locator('.tp-funds .fund-card').filter({ hasText: 'Свадьба' }).click();
    await detail.locator('.fd-balance').filter({ hasText: '320 ₽' }).waitFor();
    await detail.locator('.fd-options summary').click();
    await detail.getByRole('button', { name: 'Вернуть себе', exact: true }).click();
    await page.getByText('Остаток и ваши накопления уменьшатся на сумму возврата. Доходы и расходы не изменятся.').waitFor();
    await page.locator('input[placeholder="0"]:visible').fill('50');
    await saveFund.click();
    await detail.locator('.fd-balance').filter({ hasText: '270 ₽' }).waitFor();
    assert.equal(await detail.locator('.fd-entry').count(), 4);
    await detail.locator('.fd-back').click();
    await tab(page, 'Обзор').click();
    await total.filter({ hasText: '310 ₽' }).waitFor();
    await report.getByTestId('report-saved').filter({ hasText: '450 ₽' }).waitFor();
    if (!(await report.locator('#report-filters').isVisible())) await report.locator('.report-filter').click();
    const noMajor = report.getByRole('checkbox', { name: 'Без крупных покупок' });
    await noMajor.check();
    await total.filter({ hasText: '130 ₽' }).waitFor();
    const reportSphere = report.getByLabel('Сфера', { exact: true });
    await reportSphere.selectOption('sphere_major');
    assert.equal(await noMajor.isChecked(), false);
    await total.filter({ hasText: '180 ₽' }).waitFor();
    await noMajor.check();
    assert.equal(await reportSphere.inputValue(), '');
    await noMajor.uncheck();
    await total.filter({ hasText: '310 ₽' }).waitFor();
    await report.locator('.report-filter').click();
    console.log('2b-fund. checking an ordinary major purchase leaves the fund alone');
    await tab(page, 'Добавить').click();
    assert.equal(await source.inputValue(), 'card');
    const oldSphere = await sphereSelect.inputValue();
    await sphereSelect.selectOption('sphere_major');
    await addTransaction(page, '10', 'Ordinary major');
    await tab(page, 'Журнал').click();
    const majorRow = journal.locator('.journal-row').filter({ hasText: 'Ordinary major' });
    await majorRow.filter({ hasText: 'Крупные' }).waitFor();
    assert.equal(await majorRow.locator('.journal-fund').count(), 0);
    await journal.locator('.journal-summary').getByText('320 ₽', { exact: true }).waitFor();
    const deleteAction = majorRow.locator('.journal-delete');
    assert.equal(await deleteAction.isEnabled(), false);
    await majorRow.scrollIntoViewIfNeeded();
    const box = await majorRow.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + box.width - 30, box.y + 22);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 140, box.y + 22, { steps: 8 });
    await page.mouse.up();
    await deleteAction.click();
    await majorRow.waitFor({ state: 'detached' });
    await tab(page, 'Добавить').click();
    if (oldSphere) await sphereSelect.selectOption(oldSphere);
    console.log('2b-archive. protecting fund history, pending payments and personal totals');
    await source.selectOption({ label: 'Свадьба · RUB' });
    await page.locator('.entry-amount input').fill('12');
    await assertPersonalOnly();
    await tab(page, 'Копилки').click();
    const weddingCard = page.locator('.tp-funds .fund-card').filter({ hasText: 'Свадьба' });
    await weddingCard.click();
    await detail.locator('.fd-balance').filter({ hasText: '270 ₽' }).waitFor();
    await detail.locator('.fd-options summary').click();
    await detail.getByRole('button', { name: 'Настроить копилку', exact: true }).click();
    await page.getByText(/Копилку с записями можно убрать в архив/).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Удалить', exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Отмена', exact: true }).click();
    const archiveFund = async () => {
      await detail.locator('.fd-options summary').click();
      await detail.getByRole('button', { name: 'В архив', exact: true }).click();
      await detail.getByText('В архиве', { exact: true }).waitFor();
      assert.equal(await detail.locator('.fd-actions, .fd-options').count(), 0);
      assert.equal(await detail.locator('.fd-entry:disabled').count(), 4);
      assert.equal(await detail.locator('.fd-goal [role=progressbar]').getAttribute('aria-valuenow'), '45');
      await detail.locator('.fd-balance').filter({ hasText: '270 ₽' }).waitFor();
      await detail.locator('.fd-back').click();
    };
    await archiveFund();
    await page.getByText(/Все копилки в архиве/).waitFor();
    assert.equal(await weddingCard.count(), 0);
    await tab(page, 'Добавить').click();
    await page.locator('.entry-payment strong').filter({ hasText: 'Выберите способ оплаты' }).waitFor();
    assert.equal(await source.locator('option[value^="fund:"]').count(), 0);
    assert.ok(await page.locator('.entry-save').isDisabled());
    await source.selectOption('card');
    await page.locator('.entry-amount input').fill('');
    await tab(page, 'Журнал').click();
    await fundPurchase.filter({ hasText: 'В архиве' }).waitFor();
    await journal.locator('.journal-summary').getByText('310 ₽', { exact: true }).waitFor();
    await tab(page, 'Обзор').click();
    await total.filter({ hasText: '310 ₽' }).waitFor();
    await report.getByTestId('report-saved').filter({ hasText: '450 ₽' }).waitFor();
    await tab(page, 'Копилки').click();
    await page.getByRole('button', { name: 'Архив · 1', exact: true }).click();
    await weddingCard.waitFor();
    await page.screenshot({ path: path.join(ARTIFACTS, 'fund-archive.png') });
    await weddingCard.click();
    await detail.getByRole('button', { name: 'Восстановить', exact: true }).click();
    await detail.locator('.fd-actions').waitFor();
    assert.equal(await detail.locator('.fd-entry:enabled').count(), 4);
    await detail.locator('.fd-back').click();
    await weddingCard.waitFor();
    await tab(page, 'Добавить').click();
    await source.selectOption({ label: 'Свадьба · RUB' });
    await source.selectOption('card');
    await tab(page, 'Копилки').click();
    await weddingCard.click();
    await archiveFund();

    console.log('2c. deleting a transaction through the browser confirmation');
    await addTransaction(page, '55', 'Delete me');
    await tab(page, 'Журнал').click();
    await page.getByText('Delete me').click();
    await page.getByRole('button', { name: 'Удалить', exact: true }).click();
    await tab(page, 'Журнал').click();
    await page.getByText('Delete me').waitFor({ state: 'detached', timeout: 30_000 });

    console.log('3. waiting for the service worker and an online sync');
    await waitForController(page);
    await page.getByRole('button', { name: 'Настройки', exact: true }).click();
    await page.getByText('✓ Можно открыть без интернета', { exact: true }).waitFor();
    await page.getByText('Аккаунт', { exact: true }).waitFor({ timeout: 30_000 });
    await page.getByText('Аккаунт', { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(ARTIFACTS, '08-settings.png') });
    await page.getByText('Синхронизировать', { exact: true }).click();
    await page.getByText('Синхронизировано', { exact: true }).waitFor({ timeout: 60_000 });
    const me = (await page.evaluate(async () => {
      const response = await fetch('/api/me', { cache: 'no-store' });
      return response.json();
    })) as { user: { id: string } };
    const rowsA = await withTenant(runtime, me.user.id, (client) =>
      client.query<{ amount: string }>(
        'SELECT amount FROM transactions WHERE owner_id = $1 ORDER BY amount',
        [me.user.id]
      )
    );
    if (rowsA.rows.length !== 1 || Number(rowsA.rows[0].amount) !== 130) {
      throw new Error(`unexpected synced rows: ${JSON.stringify(rowsA.rows)}`);
    }

    console.log('3a. checking pilot defaults, tab usage and personal entries');
    const activity = async () => (await admin.query<{ days: string[] }>(
      'SELECT days FROM public.trippocket_pilot_report()')).rows;
    const eventCounts = async () => Object.fromEntries((await admin.query<{ kind: string; n: number }>(
      'SELECT kind, count(*)::int AS n FROM product_metrics_events WHERE owner_id=$1 GROUP BY kind', [me.user.id]
    )).rows.map(row => [row.kind, row.n]));
    // Deleting Ordinary major, Delete me and the trip does not undo their creation events.
    const beforeImport: Record<typeof actions[number], number> = {
      income: 0, expense: 3, trip_expense: 1, fund_expense: 2,
      fund_other: 0, fund_deposit: 1, fund_return: 1, create_fund: 1, create_trip: 1,
    };
    const actionCounts = (counts: Record<string, number>) =>
      Object.fromEntries(actions.map(kind => [kind, counts[kind] ?? 0]));
    const waitForActions = async (expected: typeof beforeImport, message: string) => {
      // Metrics drain independently of wallet sync. The first profile visit predates the purchases.
      let counts = await eventCounts();
      for (let n = 0; n < 60 && actions.some(kind => (counts[kind] ?? 0) < expected[kind]); n++) {
        await new Promise(resolve => setTimeout(resolve, 100));
        counts = await eventCounts();
      }
      assert.deepEqual(actionCounts(counts), expected, message);
      return counts;
    };
    await page.getByTestId('metrics-state').filter({ hasText: 'Включена' }).waitFor();
    const counts = await waitForActions(beforeImport, 'each manual action counted exactly once before import');
    for (const kind of tabs) {
      assert.ok(counts[kind]! > 0, 'missing pilot action ' + kind);
    }
    assert.equal((await activity())[0]?.days.length, 1);
    await page.getByTestId('metrics-details').click();
    await page.getByTestId('metrics-privacy').filter({ hasText: '90 дней' }).waitFor();
    assert.equal(await page.getByTestId('metrics-action').count(), 0);
    await page.getByTestId('metrics-details').click();

    console.log('3a. checking manual sync after a previous success');
    await page.getByText('Сервер · ' + new URL(STATIC_ORIGIN).host, { exact: true }).waitFor();
    await context.setOffline(true);
    await page.getByText('Синхронизировать', { exact: true }).click();
    await page.getByText('Нет связи. Изменения сохранены на устройстве.', { exact: true }).waitFor();
    await page.getByText('Не в сети', { exact: true }).waitFor();
    await context.setOffline(false);
    await page.getByText('Восстановить соединение', { exact: true }).click();
    await page.getByText('Синхронизация завершена', { exact: true }).waitFor();
    await page.getByText('Синхронизировано', { exact: true }).waitFor();

    await page.getByTestId('pwa-build').filter({ hasText: /Версия [0-9a-f]{8}/ }).waitFor();
    await page.getByText('Проверить обновления', { exact: true }).click();
    await page.getByText('Установлена последняя версия.', { exact: true }).waitFor();

    console.log('3b. recovering from one hung GET without a second manual sync');
    await page.evaluate(() => sessionStorage.setItem('test-hang-me', 'once'));
    const retried = page.waitForResponse(r => r.url().endsWith('/api/me') && r.ok(), { timeout: 10000 });
    await page.getByText('Синхронизировать', { exact: true }).click();
    await retried;
    await page.getByText('Синхронизировано', { exact: true }).waitFor({ timeout: 8000 });
    assert.equal(await page.evaluate(() => performance.getEntriesByName('test-me-stalled').length), 1);
    console.log('3b. timing out two hung reads within one deadline and recovering on network wake');
    await page.evaluate(() => sessionStorage.setItem('test-hang-me', 'twice'));
    const hungAt = Date.now();
    await page.getByText('Синхронизировать', { exact: true }).click();
    await page.getByTestId('sync-diagnosis').filter({ hasText: /15 секунд/ }).waitFor({ timeout: 25_000 });
    assert.ok(Date.now() - hungAt < 19_000, 'retry must share the original 15s deadline');
    assert.equal(await page.evaluate(() => performance.getEntriesByName('test-me-stalled').length), 3);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.getByText('Синхронизировано', { exact: true }).waitFor({ timeout: 8000 });

    console.log('3c. downloading and re-importing a real JSON backup in the browser');
    const backupPath = path.join(ARTIFACTS, 'export.json');
    const downloadPromise = page.waitForEvent('download');
    await page.getByText('Экспорт данных (JSON)', { exact: true }).click();
    const download = await downloadPromise;
    await download.saveAs(backupPath);
    const backup = JSON.parse(await readFile(backupPath, 'utf8')) as {
      version: number;
      transactions: unknown[];
      templates?: unknown[];
      funds?: { is_archived?: number; goal: number }[];
      fundEntries?: { amount: number; source: string; type: string; personal_amount: number | null; is_return: number }[];
    };
    assert.equal(backup.funds?.[0]?.is_archived, 1);
    assert.equal(backup.funds?.[0]?.goal, 1000);
    assert.equal(backup.fundEntries?.length, 4);
    for (const row of backup.fundEntries!) {
      assert.equal(row.source, 'me');
      assert.equal(row.personal_amount, row.type === 'expense' && !row.is_return ? row.amount : null);
    }
    if (backup.version !== 2 || backup.transactions.length !== 1 || !('templates' in backup)) {
      throw new Error('browser JSON export is missing expected data');
    }
    const cancelledChooserPromise = page.waitForEvent('filechooser');
    await page.getByText('Импорт из бэкапа', { exact: true }).click();
    const cancelledChooser = await cancelledChooserPromise;
    await cancelledChooser.element().dispatchEvent('cancel');
    await page.waitForFunction(() => document.querySelectorAll('input[type="file"]').length === 0);

    const invalidChooserPromise = page.waitForEvent('filechooser');
    await page.getByText('Импорт из бэкапа', { exact: true }).click();
    await (await invalidChooserPromise).setFiles({
      name: 'invalid-backup.json', mimeType: 'application/json', buffer: Buffer.from('{broken'),
    });
    await page.getByTestId('backup-import-status').filter({ hasText: 'Не удалось прочитать файл бэкапа' }).waitFor();

    const reviewChooser = page.waitForEvent('filechooser');
    await page.getByText('Импорт из бэкапа', { exact: true }).click();
    await (await reviewChooser).setFiles({
      name: 'without-entries.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ ...backup, transactions: [] })),
    });
    await page.getByTestId('backup-preview').waitFor();
    const snapshotBeforeImport = page.waitForEvent('download');
    await page.getByTestId('backup-save-copy').click();
    const beforeStream = await (await snapshotBeforeImport).createReadStream();
    let before = '';
    beforeStream.setEncoding('utf8');
    for await (const chunk of beforeStream) before += chunk;
    assert.deepEqual(JSON.parse(before).transactions, backup.transactions);
    await page.getByTestId('backup-cancel').click();
    await page.getByTestId('backup-preview').waitFor({ state: 'detached' });

    const chooserPromise = page.waitForEvent('filechooser');
    await page.getByText('Импорт из бэкапа', { exact: true }).click();
    const chooser = await chooserPromise;
    // iOS may focus the PWA before its Files/iCloud provider delivers change.
    // A focus timeout must not mistake that interval for cancellation.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await new Promise((resolve) => setTimeout(resolve, 700));
    if (!(await chooser.element().evaluate((input) => input.isConnected))) {
      throw new Error('Import dismissed the picker before the file provider delivered its selection');
    }
    await chooser.setFiles(backupPath);
    await approveBackup(page);
    await page.getByTestId('backup-import-status').filter({ hasText: /Импортировано/ }).waitFor({ timeout: 30_000 });

    console.log('3d. opening categories, templates, converter and manual rates');
    for (const [pathname, heading] of [
      ['/categories', 'Категории'],
      ['/templates', 'Шаблоны'],
      ['/converter', 'Калькулятор валют'],
      ['/rates', 'Мои курсы'],
    ]) {
      await page.goto(`${STATIC_ORIGIN}${pathname}`, { waitUntil: 'domcontentloaded' });
      await page.getByText(heading, { exact: true }).last().waitFor({ timeout: 90_000 });
      if (pathname === '/templates') {
        const template = page.locator('.tp-tools form');
        const amount = template.locator('input[inputmode=decimal]');
        await amount.fill('1(2+)');
        await amount.blur();
        await template.getByRole('alert').waitFor();
        assert.ok(await template.locator('[type=submit]').isDisabled());
        await amount.fill('');
        await amount.blur();
        assert.equal(await template.getByRole('alert').count(), 0);
      }
      await page.screenshot({ path: path.join(ARTIFACTS, pathname.slice(1) + '.png'), animations: 'disabled' });
      assert.ok(await page.locator('.tp-tools').evaluate(node => node.scrollWidth <= node.clientWidth));
    }
    await page.goto(STATIC_ORIGIN, { waitUntil: 'domcontentloaded' });
    await page.getByText('Новая запись', { exact: true }).waitFor({ timeout: 90_000 });

    console.log('3d-extra. creating a custom area and private categories, checking sync and collapse');
    await page.getByRole('button', { name: 'Настройки', exact: true }).click();
    await page.getByText('Категории', { exact: true }).last().click();
    const tools = page.locator('.tp-tools');
    await tools.getByText('Новая сфера').click();
    await tools.getByLabel('Название сферы').fill('Спорт');
    await tools.getByRole('button', { name: 'Сохранить' }).click();
    await tools.getByText('Изменить сферу').click();
    await tools.getByLabel('Название сферы').fill('Тренировки');
    await tools.getByRole('button', { name: 'Сохранить' }).click();
    await tools.getByRole('heading', { name: 'Тренировки' }).waitFor();
    for (const label of ['Бассейн', 'Зал', 'Форма', 'Занятия', 'Корт']) {
      await tools.getByPlaceholder('Новая категория').fill(label);
      await tools.getByRole('button', { name: 'Добавить', exact: true }).click();
      await tools.getByText(label, { exact: true }).waitFor();
    }
    await page.screenshot({ path: path.join(ARTIFACTS, 'custom-sphere.png') });
    page.off('dialog', acceptDialog);
    try {
      await checkCategorySearch(page, ARTIFACTS);
    } finally {
      page.on('dialog', acceptDialog);
    }
    await tools.getByRole('button', { name: 'Готово' }).click();
    await page.getByText('Синхронизировать', { exact: true }).click();
    await page.getByText('Синхронизировано', { exact: true }).waitFor({ timeout: 60_000 });
    const scoped = await withTenant(runtime, me.user.id, client => client.query(
      'SELECT c.name FROM categories c JOIN spheres s ON s.id=c.sphere_id AND c.owner_id=s.owner_id WHERE s.owner_id=$1 AND s.name=$2',
      [me.user.id, 'Тренировки']));
    assert.equal(scoped.rowCount, 5);
    await tab(page, 'Добавить').click();
    const oldArea = await sphereSelect.inputValue();
    await sphereSelect.selectOption({ label: 'Тренировки' });
    const chips = form.locator('.entry-chips');
    await page.screenshot({ path: path.join(ARTIFACTS, 'entry-many.png') });
    await chips.getByRole('button', { name: 'Ещё', exact: true }).click();
    await chips.getByRole('button', { name: 'Корт', exact: true }).click();
    await chips.getByRole('button', { name: 'Свернуть', exact: true }).click();
    assert.equal(await chips.locator('button').count(), 12);
    assert.equal(await chips.getByRole('button', { name: 'Корт', exact: true }).getAttribute('aria-pressed'), 'true');
    await sphereSelect.selectOption(oldArea);
    assert.equal(await chips.getByRole('button', { name: 'Корт', exact: true }).count(), 0);
    await form.getByText('Еда', { exact: true }).click();

    console.log('3e. device PIN, background privacy and recovery via fresh OTP');
    const enterPin = async (digits: string) => {
      await page.getByTestId('device-pin').fill(digits);
      await page.getByTestId('submit-pin').click();
    };
    await page.getByRole('button', { name: 'Настройки', exact: true }).click();
    await page.getByText('Тёмная', { exact: true }).click();
    await page.getByText('Включить PIN', { exact: true }).click();
    await enterPin('8046');
    await page.getByText('Повторите PIN').waitFor();
    await enterPin('8045');
    await page.getByText('Цифры не совпали. Начните заново.').waitFor();
    await enterPin('0123');
    await page.getByText('Повторите PIN').waitFor();
    await enterPin('0123');
    await page.getByText('Заблокировать', { exact: true }).waitFor();
    if (cdp) {
      console.log('3f. registering, disconnecting and registering a new virtual platform passkey');
      const settings = page.getByTestId('device-settings');
      const connected = settings.filter({ hasText: 'Отключить ключ доступа' });
      await settings.click();
      await enterPin('7654');
      await page.getByText('Неверный PIN.').waitFor();
      assert.equal(await page.getByTestId('create-device-key').count(), 0);
      await enterPin('0123');
      await page.getByTestId('create-device-key').click();
      await connected.waitFor();
      await connected.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: path.join(ARTIFACTS, 'passkey-settings.png'), animations: 'disabled' });
      await connected.click();
      await enterPin('0123');
      await settings.filter({ hasText: 'Подключить ключ доступа' }).click();
      await enterPin('0123');
      await page.getByTestId('create-device-key').click();
      await connected.waitFor();
    } else {
      await page.getByTestId('device-needs-domain').waitFor();
      assert.equal(await page.getByTestId('device-settings').count(), 0);
    }
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    assert.equal(await page.evaluate(() => document.body.style.opacity), '0');
    await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
    await page.waitForFunction(() => document.body.style.opacity === '');
    await page.evaluate(() => {
      window.dispatchEvent(new Event('pagehide'));
      window.dispatchEvent(new Event('pageshow'));
    });
    await page.waitForFunction(() => document.body.style.opacity === '');
    await page.getByText('Заблокировать', { exact: true }).waitFor();
    await page.evaluate(() => {
      const now = Date.now;
      Date.now = () => now() - 61_000;
      window.dispatchEvent(new Event('pagehide'));
      Date.now = now;
    });
    await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
    await page.getByText('Введите PIN').waitFor();
    await assertViewportTheme(page, 'dark');
    if (cdp) await page.getByTestId('device-unlock').waitFor();
    else assert.equal(await page.getByTestId('device-unlock').count(), 0);
    await page.screenshot({ path: path.join(ARTIFACTS, 'pin-lock.png') });
    assert.equal(await tab(page, 'Журнал').count(), 0);
    if (cdp) {
      console.log('3g. dismissing a pending platform request when the app is backgrounded');
      await cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId, enabled: false });
      await page.getByTestId('device-unlock').click();
      await page.locator('[data-testid="device-unlock"][aria-disabled="true"]').waitFor();
      await page.evaluate(() => {
        window.dispatchEvent(new Event('pagehide'));
        window.dispatchEvent(new Event('pageshow'));
      });
      await page.getByTestId('device-pin').waitFor();
      await page.waitForFunction(() => document.body.style.opacity === '' &&
        !document.querySelector('[data-testid="device-pin"]')?.hasAttribute('disabled'));
      await cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId, enabled: true });
      assert.equal(await tab(page, 'Журнал').count(), 0);
    }
    await enterPin('1111');
    await page.getByText('Неверный PIN.').waitFor();
    await enterPin('0123');
    await tab(page, 'Журнал').click();
    await page.getByText('Browser smoke').waitFor();
    console.log('3h. launching the installed shell while the start URL is unresponsive');
    // A browser may speculatively request the document. The launch must not
    // depend on that response. The authenticated API stays reachable here.
    let resumeStartDocument!: () => void;
    delayStartDocument = new Promise(resolve => { resumeStartDocument = resolve; });
    try {
      const launch = await page.goto(STATIC_ORIGIN, { waitUntil: 'domcontentloaded', timeout: 10_000 });
      assert.ok(launch?.fromServiceWorker());
      await page.getByText('Введите PIN').waitFor({ timeout: 10_000 });
      assert.equal(await tab(page, 'Журнал').count(), 0);
    } finally {
      delayStartDocument = null;
      resumeStartDocument();
    }
    await checkWalletStartup(page, STATIC_ORIGIN, ARTIFACTS, asset => { changedAsset = asset; });
    if (cdp) await page.getByTestId('device-unlock').click();
    else await enterPin('0123');
    await tab(page, 'Добавить').waitFor();
    console.log('4. writing offline, reloading offline, then pushing online');
    assert.deepEqual(actionCounts(await eventCounts()), beforeImport, 'import and edits do not count as activity');
    await context.setOffline(true);
    await addTransaction(page, '77', 'Offline smoke');
    // A half-open network can leave the initial request pending even when
    // the browser already indicates offline. Do not wait the normal 15s.
    await page.evaluate(() => sessionStorage.setItem('test-hang-me', 'once'));
    // Drop the old document and open the manifest start URL, as a Home Screen launch does.
    await page.goto('about:blank');
    await page.goto(installedStart, { waitUntil: 'domcontentloaded' });
    await page.getByText('Введите PIN').waitFor({ timeout: 8000 });
    await assertViewportTheme(page, 'dark');
    assert.equal(await page.evaluate(() => performance.getEntriesByName('test-me-stalled').length), 1);
    assert.equal(await tab(page, 'Журнал').count(), 0);
    if (cdp) await page.getByTestId('device-unlock').click();
    else await enterPin('0123');
    await page.getByText('Новая запись', { exact: true }).waitFor({ timeout: 90_000 });
    await tab(page, 'Журнал').click();
    await page.getByText('Offline smoke').waitFor({ timeout: 30_000 });
    await page.screenshot({ path: path.join(ARTIFACTS, '03-offline-reload.png') });

    console.log('4b. expiring the session with a pending write and reopening offline');
    const revoked = await admin.query('DELETE FROM "session" WHERE "userId"=$1', [me.user.id]);
    assert.ok(revoked.rowCount);
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForURL('**/login/**', { timeout: 60_000 });
    await page.locator('#email').waitFor();
    await context.setOffline(true);
    await page.goto(STATIC_ORIGIN, { waitUntil: 'domcontentloaded' });
    const blocked = page.getByText('Нет подключения', { exact: true });
    const unlocked = page.getByText('Новая запись', { exact: true });
    await blocked.or(unlocked).first().waitFor({ timeout: 60_000 });
    assert.ok(await blocked.isVisible(), 'Expired session reopened the wallet offline');
    assert.equal(await tab(page, 'Журнал').count(), 0);
    await context.setOffline(false);
    await page.getByText('Повторить', { exact: true }).click();
    await page.waitForURL('**/login/**', { timeout: 60_000 });
    // Ordinary reauthentication does not reset a PIN. Verify the explicit
    // recovery path with a second fresh code for the same owner.
    await login(page, mailer, emailA, true);
    await page.getByText('Забыл PIN', { exact: true }).click();
    await page.waitForURL('**/login/?reason=pin');
    await login(page, mailer, emailB);
    await page.getByTestId('metrics-notice-dismiss').click();
    await page.getByTestId('metrics-notice').waitFor({ state: 'detached' });
    await tab(page, 'Журнал').click();
    await page.getByText('Записей нет', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Настройки', exact: true }).click();
    await page.getByText('Выйти', { exact: true }).click();
    await page.waitForURL('**/login/**');
    await login(page, mailer, emailA, true);
    if (cdp) await page.getByTestId('device-unlock').waitFor();
    await page.getByText('Забыл PIN', { exact: true }).click();
    await page.waitForURL('**/login/?reason=pin');
    await login(page, mailer, emailA);
    assert.ok(await page.evaluate(owner =>
      localStorage.getItem('trippocket.pin.v1.' + owner) === null, me.user.id), 'Fresh owner OTP removes the local binding');
    await tab(page, 'Журнал').click();
    await page.getByText('Offline smoke').waitFor();
    await page.getByRole('button', { name: 'Настройки', exact: true }).click();
    await page.getByText('Синхронизировать', { exact: true }).click();
    await page.getByText('Синхронизировано', { exact: true }).waitFor({ timeout: 60_000 });
    console.log('4c. confirming offline delivery exactly once and separate participant counts');
    await page.getByText('Системная', { exact: true }).click();
    await assertViewportTheme(page, 'light');
    await page.getByTestId('metrics-state').filter({ hasText: 'Включена' }).waitFor();
    const afterOffline = { ...beforeImport, expense: beforeImport.expense + 1 };
    await waitForActions(afterOffline, 'offline expense counted exactly once');
    assert.deepEqual((await activity()).map(a => a.days.length).sort(), [0, 1]);
    const rowsA2 = await withTenant(runtime, me.user.id, (client) =>
      client.query<{ amount: string }>(
        'SELECT amount FROM transactions WHERE owner_id = $1 ORDER BY amount',
        [me.user.id]
      )
    );
    if (
      rowsA2.rows.length !== 2 ||
      !rowsA2.rows.some((row) => Number(row.amount) === 77)
    ) {
      throw new Error(`offline write did not reach the server: ${JSON.stringify(rowsA2.rows)}`);
    }

    console.log('5. logging out and checking a second account starts empty');
    await page.getByText('Выйти', { exact: true }).click();
    await page.waitForURL('**/login/**', { timeout: 60_000 });
    await login(page, mailer, emailB);
    await tab(page, 'Журнал').click();
    await page.getByText('Записей нет', { exact: true }).waitFor({ timeout: 30_000 });
    const meB = (await page.evaluate(async () => {
      const response = await fetch('/api/me', { cache: 'no-store' });
      return response.json();
    })) as { user: { id: string } };
    const rowsB = await withTenant(runtime, meB.user.id, (client) =>
      client.query<{ amount: string }>('SELECT amount FROM transactions WHERE owner_id = $1', [
        meB.user.id,
      ])
    );
    if (rowsB.rows.length !== 0) {
      throw new Error('a new account could see another account data');
    }
    assert.equal((await activity()).length, 2, 'sign-in must not create another participant');
    assert.equal(await page.getByTestId('metrics-notice').count(), 0);
    await page.screenshot({ path: path.join(ARTIFACTS, '04-new-account-empty.png') });

    console.log('6. logging back in and verifying the first wallet was preserved');
    await page.getByRole('button', { name: 'Настройки', exact: true }).click();
    await page.getByText('Выйти', { exact: true }).click();
    await page.waitForURL('**/login/**', { timeout: 60_000 });
    await page.locator('#email').waitFor({ timeout: 60_000 });
    await page.screenshot({ path: path.join(ARTIFACTS, '00-login.png'), animations: 'disabled' });
    await login(page, mailer, emailA);
    await tab(page, 'Журнал').click();
    await page.getByText('Offline smoke').waitFor({ timeout: 30_000 });
    await page.getByText('Browser smoke').waitFor({ timeout: 30_000 });
    await page.screenshot({ path: path.join(ARTIFACTS, '05-first-wallet-restored.png') });
    const clippedLabels = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[role="tab"]'))
        .map(t => ({ text: t.textContent, sw: t.scrollWidth, cw: t.clientWidth }))
        .filter(entry => entry.sw > entry.cw)
    );
    if (clippedLabels.length > 0) {
      throw new Error(`clipped tab labels: ${JSON.stringify(clippedLabels)}`);
    }

    await page.setViewportSize({ width: 320, height: 640 });
    await tab(page, 'Журнал').click();
    await page.getByText('Browser smoke').waitFor({ timeout: 30_000 });
    const ariaLabels = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[role="tab"]')).map((t) => t.getAttribute('aria-label'))
    );
    if (ariaLabels.length !== 5 || !ariaLabels.includes('Добавить') || ariaLabels.includes('Настройки')) {
      throw new Error(`icon-only tabs lost their accessible names: ${JSON.stringify(ariaLabels)}`);
    }
    await page.getByRole('button', { name: 'Настройки', exact: true }).waitFor();
    await page.screenshot({ path: path.join(ARTIFACTS, '06-narrow-320.png') });

    if (!process.env.PWA_IMPORT_FILE) {
      console.log('6b. testing reports, narrow layout and themes with synthetic wallet history');
      const sample = backup as BackupV2;
      sample.funds = [];
      sample.fundEntries = [];
      const categories = sample.categories.filter(c => c.kind === 'expense').slice(0, 6);
      const prices = [450, 870, 240, 1650, 3270, 280, 980, 710, 160, 2050, 1330, 410, 70];
      const seed = sample.transactions[0];
      sample.transactions = Array.from({ length: 60 }, (_, i) => {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const price = prices[i % prices.length]!;
        return { ...seed, id: crypto.randomUUID(), spent_at: d.getTime(), note: null,
          category_id: categories[i % categories.length]!.id, amount_home: price, amount: price };
      });
      await page.getByRole('button', { name: 'Настройки', exact: true }).click();
      const choosing = page.waitForEvent('filechooser');
      await page.getByText('Импорт из бэкапа', { exact: true }).click();
      await (await choosing).setFiles({ name: 'history.json', mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(sample)) });
      await approveBackup(page);
      await page.getByTestId('backup-import-status').filter({ hasText: /Импортировано/ }).waitFor();
      await tab(page, 'Обзор').click();
      await report.getByTestId('report-saved').waitFor();
      assert.equal(await monthTab.getAttribute('aria-pressed'), 'true');
      const monthStart = new Date();
      monthStart.setDate(1);
      monthStart.setHours(0, 0, 0, 0);
      const monthSum = sample.transactions.filter(tx => tx.spent_at >= monthStart.getTime())
        .reduce((n, tx) => n + tx.amount, 0);
      assert.equal(Number((await total.innerText()).replace(/[^0-9]/g, '')), monthSum);
      await page.getByRole('alert').waitFor({ state: 'hidden' });
      await page.screenshot({ path: path.join(ARTIFACTS, 'report-month.png'), animations: 'disabled' });
      await report.locator('.report-details').click();
      await report.getByRole('button', { name: 'Календарь', exact: true }).click();
      const cells = report.locator('.report-grid button');
      assert.equal(await cells.count(), new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0).getDate());
      await cells.nth(new Date().getDate() - 1).click();
      await report.locator('.report-entries').getByText('450 ₽', { exact: true }).waitFor();
      await report.getByRole('button', { name: 'Свои даты' }).click();
      assert.equal(await report.locator('.insights input[type=date]').count(), 4);
      await report.locator('.insights').scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(ARTIFACTS, 'compare-320.png'), animations: 'disabled' });
      await report.locator('.insights').getByRole('button', { name: 'Сбросить', exact: true }).click();
      await report.locator('.insights fieldset').first().waitFor({ state: 'detached' });
      await report.evaluate(node => node.scrollTo({ top: 0 }));
      await report.getByRole('button', { name: '30 дней' }).click();
      await report.getByText('Что изменилось').waitFor();
      await report.getByRole('button', { name: 'К обзору' }).click();
      const sum = sample.transactions.slice(0, 30).reduce((n, tx) => n + tx.amount, 0);
      assert.equal(Number((await total.innerText()).replace(/[^0-9]/g, '')), sum);
      assert.ok(await report.evaluate(node => node.scrollWidth <= node.clientWidth));
      await page.screenshot({ path: path.join(ARTIFACTS, 'report-320.png') });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForFunction(() => document.querySelectorAll('[role=tab]')[0]?.getBoundingClientRect().top > 750);
      await page.waitForFunction(() => (document.querySelector('.report')?.clientHeight ?? 0) > 750);
      await monthTab.click();
      await total.filter({ hasText: new RegExp(String(monthSum).split('').join('\\s*')) }).waitFor();
      await page.screenshot({ path: path.join(ARTIFACTS, 'report-light.png'), animations: 'disabled' });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.report')!).colorScheme === 'dark');
      await page.screenshot({ path: path.join(ARTIFACTS, 'report-dark.png'), animations: 'disabled' });
      await report.getByLabel('Группировка расходов').selectOption('spheres');
      await report.locator('.report-item').first().click();
      await report.locator('.report-entries button').first().waitFor();
      await tab(page, 'Журнал').click();
      await journal.locator('.journal-record').first().waitFor({ state: 'visible' });
      await page.waitForFunction(() => {
        const node = document.querySelector('.tp-journal');
        return node && document.elementFromPoint(50, 37)?.closest('.tp-journal') === node;
      });
      await page.screenshot({ path: path.join(ARTIFACTS, 'journal-dark.png'), animations: 'disabled' });
      await page.emulateMedia({ colorScheme: 'light' });
    }

    // Optional private fixture, passed by path and never copied into public/
    // or committed. It touches only this disposable test account/database.
    if (process.env.PWA_IMPORT_FILE) {
      console.log('7. importing an operator-provided backup and verifying a full sync');
      const source = JSON.parse(await readFile(process.env.PWA_IMPORT_FILE, 'utf8')) as Record<string, unknown>;
      await page.getByRole('button', { name: 'Настройки', exact: true }).click();
      const importChooserPromise = page.waitForEvent('filechooser');
      await page.getByText('Импорт из бэкапа', { exact: true }).click();
      const importChooser = await importChooserPromise;
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await new Promise((resolve) => setTimeout(resolve, 700));
      await importChooser.setFiles(process.env.PWA_IMPORT_FILE);
      await approveBackup(page);
      await page.getByTestId('backup-import-status').filter({ hasText: /Импортировано|Imported/ }).waitFor({ timeout: 120_000 });
      const restoredDownloadPromise = page.waitForEvent('download');
      await page.getByText('Экспорт данных (JSON)', { exact: true }).click();
      const restoredDownload = await restoredDownloadPromise;
      const restoredStream = await restoredDownload.createReadStream();
      const restoredChunks: Buffer[] = [];
      for await (const chunk of restoredStream) restoredChunks.push(Buffer.from(chunk));
      const restored = JSON.parse(Buffer.concat(restoredChunks).toString()) as Record<string, unknown>;
      const sortRows = (rows: unknown[]) => [...rows].sort((a, b) =>
        String((a as { id: string }).id).localeCompare(String((b as { id: string }).id)));
      for (const entity of ['transactions', 'trips', 'categories', 'spheres', 'funds', 'fundEntries', 'templates']) {
        if (Array.isArray(source[entity])) {
          // Old Expo exports omit the columns added by the fund and payment migrations.
          const expected = (source[entity] as Record<string, unknown>[]).map(row => {
            if (entity === 'transactions') return { payment_method: null, ...row };
            if (entity === 'funds') return { is_archived: 0, ...row };
            if (entity === 'fundEntries') {
              return { personal_amount: null, is_return: 0, rate_home: null, home_currency: null, ...row };
            }
            return row;
          });
          assert.deepEqual(sortRows(restored[entity] as unknown[]), sortRows(expected), `${entity} changed during browser import`);
        }
      }
      await page.getByText('Синхронизировать', { exact: true }).click();
      const expectedTransactions = (source.transactions as unknown[]).length;
      const deadline = Date.now() + 120_000;
      let actualTransactions = -1;
      while (Date.now() < deadline) {
        actualTransactions = await withTenant(runtime, me.user.id, async (client) =>
          Number((await client.query('SELECT count(*) AS n FROM transactions WHERE owner_id=$1', [me.user.id])).rows[0].n));
        if (actualTransactions === expectedTransactions) break;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      assert.equal(actualTransactions, expectedTransactions, 'Imported history did not finish syncing');
      const synced = await withTenant(runtime, me.user.id, async (client) => {
        const counts: Record<string, number> = {};
        for (const [table, key] of [['trips', 'trips'], ['funds', 'funds'], ['fund_entries', 'fundEntries']]) {
          counts[key!] = Number((await client.query(`SELECT count(*) AS n FROM ${table} WHERE owner_id=$1`, [me.user.id])).rows[0].n);
        }
        return counts;
      });
      for (const key of ['trips', 'funds', 'fundEntries']) {
        if (Array.isArray(source[key])) assert.equal(synced[key], (source[key] as unknown[]).length, `${key} did not finish syncing`);
      }
      console.log('ok: imported backup round-trips without changing business rows and reaches PostgreSQL');
    }

    // Trips was last visited before the first counts check. Its new visit follows
    // any import events in the FIFO queue, and the API replies only after commit.
    await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/metrics/events') && r.status() === 204 &&
        r.request().postDataJSON().events.some((event: { kind: string }) => event.kind === 'tab_trips'),
        { timeout: 6000 }),
      tab(page, 'Поездки').click(),
    ]);
    assert.deepEqual(actionCounts(await eventCounts()), afterOffline, 'history import must not add actions');

    console.log('7b. an available service worker update waits for the current wallet');
    await page.getByRole('button', { name: 'Настройки', exact: true }).click();
    nextBuild = await nextRelease(currentDist);
    rollout = 'ready';
    await page.getByText('Проверить обновления', { exact: true }).click();
    await page.getByText(/Обновление готово/).waitFor();
    assert.equal(await page.evaluate(async () => !!(await navigator.serviceWorker.ready).waiting), true);
    await page.screenshot({ path: path.join(ARTIFACTS, 'settings-update.png') });
    console.log('8. blocking offline resume after a cold-start 401 and keeping probes network-only');
    await context.clearCookies();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForURL('**/login/**', { timeout: 60_000 });
    await page.locator('#email').waitFor();
    await context.setOffline(true);
    await page.goto(STATIC_ORIGIN, { waitUntil: 'domcontentloaded' });
    await blocked.waitFor({ timeout: 60_000 });
    assert.equal(await tab(page, 'Журнал').count(), 0);
    const probe = await context.newPage();
    assert.equal(await probe.evaluate(() => navigator.onLine), false);
    const offlineError = useWebKit ? /WebKit encountered an internal error/ : /ERR_INTERNET_DISCONNECTED|ERR_FAILED/;
    for (const route of ['/healthz', '/readyz', '/api/auth-config', '/api/me', '/login/', '/login/index.html']) {
      const url = STATIC_ORIGIN + route;
      const [failure] = await Promise.all([
        probe.waitForEvent('requestfailed', { predicate: request => request.url() === url, timeout: 10_000 }),
        assert.rejects(probe.goto(url, { timeout: 10_000 }), offlineError),
      ]);
      assert.match(failure.failure()!.errorText, offlineError);
    }
    await context.setOffline(false);
    const health = await probe.goto(STATIC_ORIGIN + '/healthz');
    assert.equal(health?.status(), 200);
    assert.equal((await health!.json()).status, 'ok');
    await probe.close();
    console.log(`browser PWA smoke passed; screenshots: ${ARTIFACTS}`);
  } finally {
    try {
      if (browser) await browser.close();
      else if (context) await context.close();
    } finally {
      if (webKitHome) await rm(webKitHome, { recursive: true, force: true, maxRetries: 3 });
    }
    if (staticServer) await new Promise<void>((resolve) => staticServer!.close(() => resolve()));
    if (app) await app.close();
    await runtime.end();
    await admin.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
