import assert from 'node:assert/strict';
import path from 'node:path';
import type { Page } from 'playwright-core';
import { nextRelease } from './auto-update';

type Release = Awaited<ReturnType<typeof nextRelease>>;

/** Only the version and the HTML digest change. An already installed wallet
 * should be able to apply these releases without downloading matching assets. */
export async function checkUpdateActions(page: Page, start: string, dir: string, artifacts: string,
  serve: (release: Release, gate?: Promise<void>) => string[]) {
  const context = page.context();
  const build = (p: Page) => p.locator('meta[name=trippocket-build]').getAttribute('content');
  const profile = () => page.getByRole('button', { name: 'Настройки', exact: true }).click();
  const pin = async () => {
    await page.getByTestId('device-pin').fill('0123');
    await page.getByTestId('submit-pin').click();
  };
  const locked = async (target: Page, release: Release) => {
    await target.locator('meta[name=trippocket-build][content="' + release.next + '"]')
      .waitFor({ state: 'attached', timeout: 30000 });
    await target.getByTestId('wallet-locked').waitFor();
    assert.equal(await target.getByRole('tab', { name: 'Журнал' }).count(), 0);
  };
  const manual = await nextRelease(dir, 'manual');
  const stale = await nextRelease(dir, 'stale');
  const startup = await nextRelease(dir, 'startup');
  const withdrawn = await nextRelease(dir, 'withdrawn');
  await profile();
  await page.getByText('✓ Можно открыть без интернета', { exact: true }).waitFor();
  await page.getByText('Включить PIN', { exact: true }).click();
  await pin();
  await page.getByText('Повторите PIN').waitFor();
  await pin();
  await page.getByText('Заблокировать', { exact: true }).waitFor();
  await page.getByText('Синхронизировано', { exact: true }).waitFor();
  const requests = serve(manual);
  await page.getByTestId('pwa-check-update').click();
  const now = page.getByTestId('pwa-update-now');
  await now.waitFor();
  await page.getByText(/Обновление готово/).waitFor();
  assert.equal(await build(page), manual.current);
  assert.deepEqual(requests.filter(url => url !== '/service-worker.js' && url !== '/favicon.ico'), ['/index.html']);
  for (const [width, height, colorScheme] of [[320, 568, 'dark'], [390, 844, 'light']] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme });
    await now.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(artifacts, 'update-' + colorScheme + '.png'), animations: 'disabled' });
    const box = await now.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1 && box.height >= 44);
  }
  await context.setOffline(true);
  await now.click();
  await page.getByText('Подключитесь к интернету и повторите попытку.', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(artifacts, 'update-offline.png'), animations: 'disabled' });
  assert.equal(await build(page), manual.current);
  await context.setOffline(false);
  await page.getByText('Синхронизировано', { exact: true }).waitFor();
  // Evict one file from the waiting cache. A manual update must repair it,
  // leave the original document alone and ask for fresh approval.
  const cacheName = 'trippocket-pilot-' + manual.next;
  assert.ok(await page.evaluate(async name => (await caches.open(name)).delete('/icon-192.png'), cacheName));
  await now.click();
  await page.getByText(/Не удалось загрузить все файлы обновления/).waitFor();
  await page.screenshot({ path: path.join(artifacts, 'update-incomplete.png'), animations: 'disabled' });
  assert.equal(await build(page), manual.current);
  for (let i = 0; i < 50; i++) {
    if (await page.evaluate(async name => !!await caches.match('/icon-192.png', { cacheName: name }), cacheName)) break;
    await page.waitForTimeout(100);
  }
  assert.ok(await page.evaluate(async name => !!await caches.match('/icon-192.png', { cacheName: name }), cacheName));
  assert.equal(requests.filter(url => url === '/icon-192.png').length, 0,
    'a missing waiting resource must be restored from a matching verified local copy');
  console.log('Update: the missing file was recovered without replacing the open document');
  const requested = Date.now();
  await now.click();
  await locked(page, manual);
  assert.ok(Date.now() - requested < 12000, 'manual update should not wait for the full quiet window');
  console.log('Update: manual request refused offline, then applied with one HTML download and PIN required');
  await pin();
  await page.getByTestId('pwa-build').filter({ hasText: manual.next.slice(0, 8) }).waitFor();
  await page.getByText('Синхронизировано', { exact: true }).waitFor();
  await page.getByText('✓ Можно открыть без интернета', { exact: true }).waitFor();

  // Keep the profile busy past the freshness window. The user must never
  // approve yesterday's waiting version after the server withdrew it.
  serve(stale);
  await page.getByTestId('pwa-check-update').click();
  await now.waitFor();
  const outdated = await page.evaluateHandle(async () => (await navigator.serviceWorker.ready).waiting);
  try {
    assert.ok(await outdated.evaluate(sw => sw?.state === 'installed'));
    for (let i = 0; i < 4; i++) {
      await page.getByTestId('pwa-build').click();
      await page.waitForTimeout(8000);
    }
    const rollbackRequests = serve(manual);
    await now.click();
    await page.waitForFunction(sw => sw?.state === 'redundant', outdated, { timeout: 20000 });
    await page.getByTestId('pwa-check-update').waitFor();
    assert.ok(rollbackRequests.includes('/index.html'));
    assert.equal(await build(page), manual.next);
    await page.getByText('Синхронизировано', { exact: true }).waitFor();
    console.log('Update: the profile rechecked an old offer and discarded the withdrawn version');
  } finally { await outdated.dispose(); }

  // Hold the worker's HTML request until the original document has shown the
  // lock screen. This excludes activation by closing the last client.
  async function restartDuringInstall(old: Release, next: Release, typing: boolean) {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    serve(next, gate);
    try {
      await page.goto(start, { waitUntil: 'domcontentloaded' });
      await locked(page, old);
      if (typing) await page.getByTestId('device-pin').fill('0');
    } finally { release(); }
  }
  await restartDuringInstall(manual, startup, false);
  await locked(page, startup);
  console.log('Update: an untouched PIN screen upgraded before unlock');
  await restartDuringInstall(startup, withdrawn, true);
  const registration = await page.evaluateHandle(() => navigator.serviceWorker.ready);
  try { await page.waitForFunction(reg => reg.waiting?.state === 'installed', registration); }
  finally { await registration.dispose(); }
  await page.waitForTimeout(12500);
  assert.equal(await page.getByTestId('device-pin').inputValue(), '0');
  assert.equal(await build(page), startup.next);
  console.log('Update: entering a PIN prevented a restart');

  // A rollout was withdrawn while a client was busy. Closing that client
  // must not activate the withdrawn package on the next offline startup.
  const activeCache = 'trippocket-pilot-' + startup.next;
  assert.ok(await page.evaluate(async name => (await caches.open(name)).delete('/icon-192.png'), activeCache));
  const rollbackRequests = serve(startup);
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    const withdrawnWorker = reg.waiting;
    if (!withdrawnWorker) throw new Error('Expected the staged worker');
    await reg.update();
    if (withdrawnWorker.state === 'redundant') return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Withdrawn worker still waiting')), 20000);
      withdrawnWorker.addEventListener('statechange', () => {
        if (withdrawnWorker.state === 'redundant') { clearTimeout(timer); resolve(); }
      });
    });
  });
  assert.equal(await page.getByTestId('device-pin').inputValue(), '0');
  assert.ok(await page.evaluate(async name => !!await caches.match('/icon-192.png', { cacheName: name }), activeCache));
  assert.ok(!rollbackRequests.includes('/icon-192.png'));
  await context.setOffline(true);
  await page.close();
  const restored = await context.newPage();
  try {
    const response = await restored.goto(start, { waitUntil: 'domcontentloaded' });
    assert.ok(response?.fromServiceWorker());
    await locked(restored, startup);
  } finally { await restored.close(); }
  console.log('Update: rollback discarded the waiting release and the previous wallet opens locked offline');
}
