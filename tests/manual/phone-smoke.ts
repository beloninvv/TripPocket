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
  const local = path.join(root, '.local/phone-test');
  const { origin, certificateUrl, email } = JSON.parse(await readFile(path.join(local, 'connection.json'), 'utf8'));
  const ca = await readFile(path.join(local, 'tls/ca.pem'));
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

  assert.equal((await get(`${origin}/healthz`)).status, 200); // real CA/IP verification
  assert.equal((await get(`${origin}/`, { Host: 'attacker.invalid' })).status, 403);
  assert.equal((await get(`${origin}/`, { Origin: 'https://attacker.invalid' })).status, 403);
  for (const name of ['/ca.key', '/server.key', '/otp.txt', '/.env', '/server/.env', '/.local/phone-test/tls/ca.key', '/readyz']) {
    assert.equal((await get(`${origin}${name}`)).status, 404, name);
  }
  const login = await get(`${origin}/login/`);
  assert.equal(login.headers['cross-origin-embedder-policy'], 'unsafe-none');
  const document = await get(`${origin}/`);
  assert.equal(document.headers['cross-origin-embedder-policy'], 'require-corp');
  const downloaded = await fetch(`${certificateUrl}/TripPocket-iPhone-Test.cer`);
  assert.equal(downloaded.status, 200);
  const publicRoot = new X509Certificate(Buffer.from(await downloaded.arrayBuffer()));
  assert.equal(publicRoot.fingerprint256, new X509Certificate(ca).fingerprint256);
  assert.equal((await fetch(`${certificateUrl}/server.key`)).status, 404);
  console.log('ok: real TLS verification, certificate download, host/origin policy and private-file denial');

  const browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
    // This fresh test browser accepts only this leaf's public key; the OS trust store stays unchanged.
    args: [`--ignore-certificate-errors-spki-list=${spki}`, '--no-sandbox'],
  });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'ru-RU' });
    const page = await context.newPage();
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
    await page.waitForFunction(async () => {
      if (!navigator.serviceWorker.controller) return false;
      for (const name of await caches.keys()) {
        if (name.startsWith('trippocket-pilot-') && (await (await caches.open(name)).keys()).length > 20) return true;
      }
      return false;
    }, undefined, { timeout: 90_000 });
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByText('Новая запись', { exact: true }).waitFor({ timeout: 90_000 });
    await context.setOffline(false);
    assert.equal(await page.evaluate(async () => (await fetch('/api/sign-out', {
      method: 'POST', credentials: 'include',
    })).status), 204);
    console.log('ok: HTTPS login, secure HttpOnly cookie, isolated SQLite app and offline reload');
    await context.close();
  } finally {
    await browser.close();
  }
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
