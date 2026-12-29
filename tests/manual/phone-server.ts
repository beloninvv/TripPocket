/** Local manual-device test only. Never deploy this runner or expose it via a tunnel. */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../../server/src/app';
import { parseEnv } from '../../server/src/config/env';
import { createPool } from '../../server/src/db/pool';
import { runMigrations } from '../../server/src/db/migrate';
import { assertPhoneTestDatabase } from '../../server/tests/helpers/test-database';
import { prepareCertificates } from './phone-certificates';
import { PHONE_EMAIL, bonjourName, isOnLan, isPrivateIPv4, phoneDatabaseUrl, staticPath } from './phone-security';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BASE = path.join(ROOT, '.local/phone-test');
const bonjour = process.argv[3] === '--bonjour';
const PRIVATE = bonjour ? path.join(BASE, 'bonjour') : BASE;
const DIST = path.join(ROOT, 'dist-web-pilot');
const HTTPS_PORT = 8443;
const CERT_PORT = 8089;
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Phone test runner is forbidden in production');
  const requestedHost = process.argv[2];
  const addresses = Object.values(networkInterfaces()).flat().filter((entry) =>
    entry && entry.family === 'IPv4' && !entry.internal && isPrivateIPv4(entry.address));
  const nic = addresses.find((entry) => !requestedHost || entry!.address === requestedHost);
  if (!nic) throw new Error('Connect to Wi-Fi and pass its private IPv4 address: npm run phone:test -- 192.168.x.y');
  const host = nic.address;
  if (process.argv[3] !== undefined && !bonjour) throw new Error('Expected --bonjour followed by the iPhone IPv4');
  const phone = bonjour ? process.argv[4] : undefined;
  if (bonjour && (!phone || phone === host || !isPrivateIPv4(phone) || !isOnLan(phone, host, nic.netmask))) {
    throw new Error('Provide the iPhone IPv4 on the same LAN after --bonjour');
  }
  const site = bonjour
    ? bonjourName(execFileSync('/usr/sbin/scutil', ['--get', 'LocalHostName'], { encoding: 'utf8' }).trim())
    : host;
  const origin = `https://${site}:${HTTPS_PORT}`;
  const certificateUrl = bonjour ? null : `http://${host}:${CERT_PORT}`;
  if (!existsSync(path.join(DIST, 'index.html'))) throw new Error('Run npm run build:web:pilot first');
  process.loadEnvFile(path.join(ROOT, 'server/.env'));
  const runtimeUrl = phoneDatabaseUrl(process.env.DATABASE_URL, bonjour);
  const migrationUrl = phoneDatabaseUrl(process.env.MIGRATION_DATABASE_URL ?? process.env.ADMIN_DATABASE_URL, bonjour);
  const targets = assertPhoneTestDatabase(runtimeUrl, migrationUrl, bonjour);
  const database = targets.database;

  mkdirSync(PRIVATE, { recursive: true, mode: 0o700 });
  chmodSync(PRIVATE, 0o700);
  writeFileSync(path.join(PRIVATE, 'otp.txt'), 'Запросите новый код на странице входа для iphone@trippocket.test.\n', { mode: 0o600 });
  const tls = prepareCertificates(path.join(PRIVATE, 'tls'), site, bonjour ? path.join(BASE, 'tls') : undefined);
  const secretFile = path.join(PRIVATE, 'auth-secret');
  if (!existsSync(secretFile)) writeFileSync(secretFile, randomBytes(48).toString('base64url'), { mode: 0o600 });
  chmodSync(secretFile, 0o600);

  // Uses only the existing local development Compose service. All SQL targets
  // a fixed dedicated test database; no TRUNCATE/DROP or dev-data changes.
  const compose = ['compose', '--project-directory', path.join(ROOT, 'server'),
    '--env-file', path.join(ROOT, 'server/.env'), '-f', path.join(ROOT, 'server/docker-compose.yml')];
  execFileSync('docker', [...compose, 'up', '-d', '--wait', 'postgres'], { stdio: 'pipe' });
  const psql = (database: string, sql: string) => execFileSync('docker', [...compose,
    'exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1'],
  { input: sql, stdio: ['pipe', 'pipe', 'pipe'] });
  psql('postgres', `SELECT 'CREATE DATABASE ${database} OWNER trippocket_migrator'
    WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '${database}')
    \u005cgexec
    REVOKE ALL ON DATABASE ${database} FROM PUBLIC;
    GRANT CONNECT ON DATABASE ${database} TO trippocket_migrator, trippocket_app;
  `);
  psql(database, 'REVOKE ALL ON SCHEMA public FROM PUBLIC; GRANT USAGE ON SCHEMA public TO trippocket_app;');
  await runMigrations({ connectionString: targets.migrationUrl, sslMode: 'disable', sslCaPath: null });
  const options = { sslMode: 'disable' as const, sslCaPath: null, max: 4,
    connectionTimeoutMs: 5_000, statementTimeoutMs: 10_000, applicationName: 'trippocket-phone-test' };
  const admin = createPool({ ...options, connectionString: targets.migrationUrl });
  const pool = createPool({ ...options, connectionString: targets.runtimeUrl });
  let app: Awaited<ReturnType<typeof buildApp>>['app'] | undefined;
  let https: ReturnType<typeof createHttpsServer> | undefined;
  let http: ReturnType<typeof createHttpServer> | undefined;
  let closing = false;
  async function close() {
    if (closing) return;
    closing = true;
    for (const server of [http, https]) {
      if (server?.listening) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server!.close(() => resolve()));
      }
    }
    await app?.close();
    await Promise.all([admin.end(), pool.end()]);
  }
  try {
    await admin.query('INSERT INTO allowed_emails (email) VALUES ($1) ON CONFLICT (email) DO NOTHING', [PHONE_EMAIL]);
    const env = parseEnv({ NODE_ENV: 'test', AUTH_TEST_MODE: 'true', PUBLIC_ORIGIN: origin,
      DATABASE_URL: targets.runtimeUrl, BETTER_AUTH_SECRET: readFileSync(secretFile, 'utf8'), LOG_LEVEL: 'warn',
      OTP_EMAIL_HOURLY_LIMIT: '30', OTP_IP_HOURLY_LIMIT: '100', OTP_COOLDOWN_SECONDS: '10' });
    const built = await buildApp({ env, pool, turnstile: null, mailer: {
      async sendOtp(message) {
        if (message.email !== PHONE_EMAIL || message.type !== 'sign-in') throw new Error('Unexpected phone-test recipient');
        const text = `TripPocket — ТЕСТОВЫЙ код входа\n${PHONE_EMAIL}\n\n${message.otp}\n\nСоздан: ${new Date().toISOString()}\nДействует 5 минут. Письмо не отправлялось.\n`;
        writeFileSync(path.join(PRIVATE, 'otp.txt'), text, { mode: 0o600 });
        if (!bonjour) console.log(`\nТестовый код для ${PHONE_EMAIL}: ${message.otp} (5 минут)\n`);
      },
    } });
    app = built.app;
    await app.ready();
    const ready = await app.inject({ method: 'GET', url: '/readyz' });
    if (ready.statusCode !== 200) throw new Error('Phone test API is not ready');
    const caddy = await readFile(path.join(ROOT, 'deploy/Caddyfile'), 'utf8');
    const policies = [...caddy.matchAll(/Content-Security-Policy "([^"\n]+)"/g)];
    if (policies.length !== 2) throw new Error('Cannot read the production security policies');
    const realDist = await realpath(DIST);

    function guard(req: IncomingMessage, res: ServerResponse, port: number): boolean {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      const peer = req.socket.remoteAddress?.replace(/^::ffff:/, '');
      if (!isOnLan(peer, host, nic!.netmask) || (bonjour && peer !== host && peer !== phone) ||
          req.headers.host?.toLowerCase() !== `${site}:${port}` ||
          (req.headers.origin && req.headers.origin !== origin)) {
        res.writeHead(403); res.end('Local phone test only'); return false;
      }
      return true;
    }

    async function handle(req: IncomingMessage, res: ServerResponse) {
      if (!guard(req, res, HTTPS_PORT)) return;
      const url = new URL(req.url ?? '/', origin);
      if (url.pathname.startsWith('/api/') || url.pathname === '/healthz') {
        if (!['GET', 'HEAD', 'POST', 'OPTIONS'].includes(req.method ?? '')) { res.writeHead(405); res.end(); return; }
        const chunks: Buffer[] = [];
        let length = 0;
        for await (const chunk of req) {
          const bytes = Buffer.from(chunk);
          length += bytes.length;
          if (length > 512 * 1024) { res.writeHead(413); res.end(); return; }
          chunks.push(bytes);
        }
        const result = await app!.inject({ method: req.method as 'GET' | 'HEAD' | 'POST' | 'OPTIONS',
          url: req.url, headers: req.headers, payload: Buffer.concat(chunks),
          remoteAddress: req.socket.remoteAddress });
        res.writeHead(result.statusCode, result.headers);
        res.end(req.method === 'HEAD' ? undefined : result.rawPayload);
        return;
      }
      if (!['GET', 'HEAD'].includes(req.method ?? '')) { res.writeHead(405); res.end(); return; }
      let candidate = staticPath(DIST, req.url ?? '/');
      if (!candidate || url.pathname === '/readyz') { res.writeHead(404); res.end(); return; }
      try {
        if (!(await stat(candidate)).isFile()) throw new Error('Not a file');
      } catch {
        if (path.extname(candidate) || url.pathname.startsWith('/login/')) { res.writeHead(404); res.end(); return; }
        candidate = path.join(DIST, 'index.html');
      }
      if (!(await realpath(candidate)).startsWith(`${realDist}${path.sep}`)) { res.writeHead(404); res.end(); return; }
      const type = MIME[path.extname(candidate)];
      if (!type) { res.writeHead(404); res.end(); return; }
      const login = url.pathname === '/login' || url.pathname.startsWith('/login/');
      res.setHeader('Content-Security-Policy', policies[login ? 0 : 1]![1]!);
      res.setHeader('Cross-Origin-Opener-Policy', login ? 'unsafe-none' : 'same-origin');
      res.setHeader('Cross-Origin-Embedder-Policy', login ? 'unsafe-none' : 'require-corp');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Content-Type', type);
      res.end(req.method === 'HEAD' ? undefined : await readFile(candidate));
    }

    https = createHttpsServer({ key: tls.key, cert: tls.cert, minVersion: 'TLSv1.2' }, (req, res) => {
      void handle(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end('Phone test server error');
      });
    });
    https.requestTimeout = 15_000;
    https.headersTimeout = 10_000;
    https.maxConnections = 32;
    const publicCertificate = await readFile(tls.download);
    http = createHttpServer((req, res) => {
      if (!guard(req, res, CERT_PORT)) return;
      if (req.method !== 'GET' || !['/', '/TripPocket-iPhone-Test.cer'].includes(req.url ?? '')) {
        res.writeHead(404); res.end(); return;
      }
      if (req.url === '/TripPocket-iPhone-Test.cer') {
        res.setHeader('Content-Type', 'application/x-x509-ca-cert');
        res.end(publicCertificate);
      } else {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Content-Security-Policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'");
        res.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>TripPocket — тест</title>
<h1>TripPocket: проверка на iPhone</h1><p>Только для домашней сети и тестовых данных.</p>
<p>1. <a href="/TripPocket-iPhone-Test.cer">Скачать тестовый сертификат</a>.</p>
<p>2. Настройки → Основные → VPN и управление устройством → TripPocket iPhone Test → Установить.</p>
<p>3. Настройки → Основные → Об этом устройстве → Доверие сертификатам → включить TripPocket iPhone Test.</p>
<p>4. <a href="${origin}/">Открыть приложение</a>. E-mail: <b>${PHONE_EMAIL}</b>. Код появится на Mac.</p>
<p>5. Safari → Поделиться → На экран «Домой». Закройте вкладку Safari перед открытием с иконки.</p>
<p>После проверки удалите профиль TripPocket iPhone Test в настройках iPhone.</p>`);
      }
    });
    http.maxConnections = 16;
    http.requestTimeout = 10_000;
    async function listen(server: NonNullable<typeof http>, port: number) {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => { server.off('error', reject); resolve(); });
      });
    }
    await listen(https, HTTPS_PORT);
    if (certificateUrl) await listen(http, CERT_PORT);
    writeFileSync(path.join(PRIVATE, 'connection.json'), JSON.stringify({ origin, certificateUrl, host,
      email: PHONE_EMAIL, database, pid: process.pid }, null, 2), { mode: 0o600 });
    console.log('\nTripPocket — локальный тест на iPhone');
    if (certificateUrl) console.log(`Сертификат и инструкция: ${certificateUrl}/`);
    console.log(`Приложение: ${origin}/\nE-mail: ${PHONE_EMAIL}\nКод: ${path.join(PRIVATE, 'otp.txt')}\nБаза: ${database} (сохраняется после остановки)\nОстановка: Ctrl+C. Не публикуйте этот стенд через туннель.\n`);
    process.once('SIGINT', () => void close());
    process.once('SIGTERM', () => void close());
  } catch (error) {
    await close();
    throw error;
  }
}

void main().catch((error: unknown) => {
  // Never dump environment, database URLs, request bodies or private keys.
  console.error(error instanceof Error && !('code' in error) ? error.message : 'Phone test setup failed; check local Docker/PostgreSQL availability');
  process.exitCode = 1;
});
