// Run from the repository root with node --import tsx tests/browser/analytics.mjs.
import { strict as assert } from 'node:assert';
import { mkdir } from 'node:fs/promises';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { chromium, webkit } from 'playwright-core';
import { buildMetricsReport, renderMetricsHtml } from '../../server/src/metrics/report.ts';

const today = '2026-12-26';
const day = age => new Date(Date.parse(today) - age * 86400000).toISOString().slice(0, 10);
const account = (age, history, platform) => ({
  days: history.map(day), previously_active: false, registration: day(age), measured_since: day(age),
  matured: age > 7, events: history.flatMap((d, i) => [
    { day: day(d), kind: 'tab_add', platform, n: i + 2, lag: null },
    { day: day(d), kind: i === 0 ? 'income' : 'expense', platform, n: i + 1, lag: i === 0 ? 1 : 4 },
  ]),
});
const html = renderMetricsHtml(buildMetricsReport([
  account(38, [38, 37, 31, 8, 1, 0], 'ios'), account(23, [16, 15, 2, 0], 'android'),
  account(6, [], 'ios'), account(61, [54, 53], 'other'),
], today)).replace(/<header>.*?<\/header>/s, '');
const useWebKit = process.env.PWA_BROWSER === 'webkit';
const output = 'artifacts/private-analytics/' + (useWebKit ? 'webkit' : 'chromium');
await mkdir(output, { recursive: true });
const proc = spawn('python3', ['-I', '-B', 'tests/browser/analytics-fixture.py'], {
  stdio: ['pipe', 'pipe', 'inherit'],
});
const lines = createInterface({ input: proc.stdout });
let browser;
try {
  const started = once(lines, 'line', { signal: AbortSignal.timeout(10000) });
  proc.stdin.write(JSON.stringify(html) + '\n');
  const { origin, ticket } = JSON.parse((await started)[0]);
  browser = useWebKit ? await webkit.launch() : await chromium.launch({
    executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  });
  const context = await browser.newContext({ viewport: { width: 1110, height: 840 } });
  const page = await context.newPage();
  const issues = [];
  page.on('pageerror', e => issues.push(e.message));
  page.on('console', e => { if (/content security|refused to|unsafe-eval|violates/i.test(e.text())) issues.push(e.text()); });
  page.on('request', req => {
    if (!req.url().startsWith(origin + '/') || req.url().includes(ticket)) issues.push('Unexpected request');
  });
  page.on('response', r => {
    if (!r.ok() && r.status() !== 401 && !r.url().endsWith('favicon.ico')) {
      console.log('Response', r.status(), new URL(r.url()).pathname);
    }
  });
  page.setDefaultTimeout(7500);
  await page.goto(origin);
  await page.locator('#lock').waitFor();
  assert.equal(await page.locator('#sources').isVisible(), false);
  assert.equal(await page.locator('#report').getAttribute('srcdoc'), null);
  const viewport = async (width, height) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: width === 390 || width === 768 ? 'dark' : 'light' });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const check = () => ({ w: document.documentElement.scrollWidth, vw: window.innerWidth });
    for (const frame of page.frames()) {
      if (frame !== page.mainFrame() && !await page.locator('#report').isVisible()) continue;
      const { w, vw } = await frame.evaluate(check);
      assert.ok(w <= vw + 1, 'Horizontal overflow on ' + width + 'px: ' + w + ' > ' + vw);
    }
  };
  await viewport(320, 660);
  await page.screenshot({ path: output + '/locked.png' });
  await page.goto(origin + '/#' + ticket);
  const title = page.frameLocator('#report').locator('h1');
  await page.frameLocator('#report').getByRole('heading', { name: 'Синтетический отчёт 1' }).waitFor();
  assert.equal(await page.locator('#pilot').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#stage').getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('#report').getAttribute('sandbox'), '');
  assert.equal(page.url(), origin + '/');
  assert.match(await page.locator('#stamp').textContent(), /МСК/);
  assert.match(await page.locator('#next').textContent(), /:00 МСК/);
  assert.deepEqual(await context.cookies(), []);
  for (const w of [1110, 961, 900, 768, 660, 521, 510, 390, 320]) {
    await viewport(w, 840);
    if ([1110, 390, 320].includes(w)) await page.screenshot({ path: output + '/' + w + '.png' });
  }
  // Switching offline must clear the old frame before showing the new label.
  await context.setOffline(true);
  await page.locator('#stage').click();
  await page.locator('#warning').waitFor();
  assert.equal(await page.locator('#stage').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#report').getAttribute('srcdoc'), null);
  assert.equal(await page.locator('#report').isVisible(), false);
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const heading = name => page.frameLocator('#report').getByRole('heading', { name, exact: true });
  await heading('Домашний отчёт 1').waitFor();
  assert.equal(await page.locator('#stage').textContent(), 'Тест');
  assert.match(await page.locator('#report').getAttribute('title'), /Тест/);
  await page.locator('#refresh').click();
  await heading('Домашний отчёт 2').waitFor();
  await page.locator('#pilot').click();
  await heading('Синтетический отчёт 1').waitFor();
  assert.equal(await page.locator('#refresh').isEnabled(), true);
  assert.equal(await page.locator('#pilot').textContent(), 'Прод');
  assert.match(await page.locator('#report').getAttribute('title'), /Прод/);
  assert.equal(await page.evaluate(() => Object.keys(localStorage).join(',')), 'tripPocket.analytics.v1');
  // Even a malformed response may not put the other source under this label.
  await page.route('**/api/report', route => route.fulfill({
    json: { source: 'stage', sources: ['stage', 'pilot'], generated: 1, version: 'bad', html: '<p>wrong</p>' },
  }), { times: 1 });
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.getByText('Источник не подтверждён').waitFor();
  assert.equal(await page.locator('#report').getAttribute('srcdoc'), null);
  await page.reload();
  await title.waitFor();
  assert.match(await title.textContent(), /отчёт 1/);
  const second = await browser.newPage();
  await second.goto(origin + '/#' + ticket);
  await second.locator('#lock').waitFor();
  assert.match(await second.locator('#warning').textContent(), /устарела/);
  await second.close();
  proc.stdin.end('hour\n');
  await page.frameLocator('#report').getByRole('heading', { name: 'Синтетический отчёт 2' }).waitFor({ timeout: 12000 });
  assert.match(await page.locator('#stamp').textContent(), /01:00:00/);
  await page.locator('#refresh').click();
  await page.frameLocator('#report').getByRole('heading', { name: 'Синтетический отчёт 3' }).waitFor();
  assert.equal(await page.locator('#refresh').isDisabled(), true);
  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.locator('#warning').waitFor();
  assert.match(await title.textContent(), /отчёт 3/);
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.locator('#warning').waitFor({ state: 'hidden' });
  await page.locator('#exit').click();
  await page.locator('#lock').waitFor();
  await page.reload();
  await page.locator('#lock').waitFor();
  assert.equal(await page.locator('#report').getAttribute('srcdoc'), null);
  assert.equal(await page.locator('#sources').isVisible(), false);
  assert.deepEqual(issues, []);
  console.log(output + ' · pairing, one-use link, source isolation, hourly and manual refresh, recovery, logout, nine widths passed');
} finally {
  if (browser) await browser.close();
  proc.kill();
  lines.close();
}
