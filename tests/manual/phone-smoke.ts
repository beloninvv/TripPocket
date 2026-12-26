/** Checks the already-running manual HTTPS server without trusting a CA on the Mac. */
import assert from 'node:assert/strict';
import { createHash, X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { request } from 'node:https';
import { checkServerIdentity } from 'node:tls';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

async function main() {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const bonjour = process.argv[2] === '--bonjour';
  const base = path.join(root, '.local/phone-test');
  const local = bonjour ? path.join(base, 'bonjour') : base;
  const { origin, certificateUrl, email, host } = JSON.parse(await readFile(path.join(local, 'connection.json'), 'utf8'));
  const ca = await readFile(path.join(base, 'tls/ca.pem'));
  const cert = new X509Certificate(await readFile(path.join(local, 'tls/server.pem')));
  const spki = createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest('base64');

  async function get(url: string, headers: Record<string, string> = {}) {
    return new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
      const req = request(url, { ca, headers,
        checkServerIdentity: (_hostname, peer) => checkServerIdentity(new URL(url).hostname, peer),
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks).toString() }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  assert.equal((await get(`${origin}/healthz`)).status, 200); // real CA and hostname verification
  assert.equal((await get(`${origin}/`, { Host: 'attacker.invalid' })).status, 403);
  assert.equal((await get(`${origin}/`, { Origin: 'https://attacker.invalid' })).status, 403);
  for (const name of ['/ca.key', '/server.key', '/otp.txt', '/.env', '/server/.env', '/.local/phone-test/tls/ca.key', '/readyz']) {
    assert.equal((await get(`${origin}${name}`)).status, 404, name);
  }
  const login = await get(`${origin}/login/`);
  assert.equal(login.headers['cross-origin-embedder-policy'], 'unsafe-none');
  const document = await get(`${origin}/`);
  assert.equal(document.headers['cross-origin-embedder-policy'], 'require-corp');
  if (bonjour) {
    assert.equal(certificateUrl, null);
    assert.equal(cert.checkHost(new URL(origin).hostname), new URL(origin).hostname);
  } else {
    const downloaded = await fetch(`${certificateUrl}/TripPocket-iPhone-Test.cer`);
    assert.equal(downloaded.status, 200);
    const publicRoot = new X509Certificate(Buffer.from(await downloaded.arrayBuffer()));
    assert.equal(publicRoot.fingerprint256, new X509Certificate(ca).fingerprint256);
    assert.equal((await fetch(`${certificateUrl}/server.key`)).status, 404);
  }
  console.log('ok: real TLS verification, host/origin policy and private-file denial');

  const browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
    // This fresh test browser accepts only this leaf's public key; the OS trust store stays unchanged.
    args: [`--ignore-certificate-errors-spki-list=${spki}`, '--no-sandbox',
      ...(bonjour ? [`--host-resolver-rules=MAP ${new URL(origin).hostname} ${host}`] : [])],
  });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'ru-RU' });
    const page = await context.newPage();
    if (bonjour) {
      const session = await context.newCDPSession(page);
      await session.send('WebAuthn.enable');
      await session.send('WebAuthn.addVirtualAuthenticator', { options: {
        protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
        hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
      } });
    }
    await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
    await page.locator('#email').fill(email);
    let previousOtp = '';
    try { previousOtp = await readFile(path.join(local, 'otp.txt'), 'utf8'); } catch { /* First run. */ }
    await page.locator('#request-btn').click();
    await page.locator('#code-step:not([hidden])').waitFor({ timeout: 30_000 });
    let code = '';
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        const current = await readFile(path.join(local, 'otp.txt'), 'utf8');
        if (current !== previousOtp) code = current.match(/^\d{8}$/m)?.[0] ?? '';
      } catch { /* Wait for the local mailer. */ }
      if (code) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.match(code, /^\d{8}$/);
    await page.locator('#code').fill(code);
    await page.locator('#verify-btn').click();
    await page.getByText('Новая запись', { exact: true }).waitFor({ timeout: 90_000 });
    assert.equal(await page.evaluate(() => window.isSecureContext && window.crossOriginIsolated), true);
    const cookies = await context.cookies();
    assert.ok(cookies.some((cookie) => cookie.name.includes('session_token') && cookie.secure && cookie.httpOnly));
    await page.getByRole('button', { name: 'Настройки', exact: true }).click();
    await page.getByText('✓ Можно открыть без интернета', { exact: true }).waitFor({ timeout: 90_000 });
    assert.ok(await page.evaluate(() => !!navigator.serviceWorker.controller));
    if (bonjour) {
      const pin = async () => {
        await page.getByTestId('device-pin').fill('0123');
        await page.getByTestId('submit-pin').click();
      };
      await page.getByText('Включить PIN', { exact: true }).click();
      await pin();
      await page.getByText('Повторите PIN').waitFor();
      await pin();
      await page.getByTestId('device-settings').click();
      await pin();
      await page.getByTestId('create-device-key').click();
      await page.getByText('Отключить ключ доступа', { exact: true }).waitFor();
      await page.getByText('Заблокировать', { exact: true }).click();
      await page.getByTestId('device-unlock').click();
      await page.getByRole('tab', { name: 'Журнал', exact: true }).waitFor();
    }
    await context.setOffline(true);
    await page.goto('about:blank');
    const launch = await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
    assert.ok(launch?.fromServiceWorker());
    assert.equal(await page.evaluate(() => window.crossOriginIsolated), true);
    if (bonjour) await page.getByTestId('device-unlock').click();
    await page.getByText('Новая запись', { exact: true }).waitFor({ timeout: 90_000 });
    await context.setOffline(false);
    assert.equal(await page.evaluate(async () => (await fetch('/api/sign-out', {
      method: 'POST', credentials: 'include',
    })).status), 204);
    console.log('ok: HTTPS login, secure HttpOnly cookie, isolated SQLite app and offline launch from the start URL');
    await context.close();
  } finally {
    await browser.close();
  }
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
