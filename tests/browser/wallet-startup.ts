import assert from 'node:assert/strict';
import path from 'node:path';
import type { Page } from 'playwright-core';

/** Only call this in a disposable profile with an installed PWA and PIN enabled. */
export async function checkWalletStartup(
  page: Page, origin: string, artifacts: string,
  changeAsset: (fault: { path: string; offline: boolean } | null) => void
) {
  const context = page.context();
  const viewport = page.viewportSize()!;
  const build = await page.locator('meta[name=trippocket-build]').getAttribute('content');
  assert.ok(build && /^[a-f0-9]{20}$/.test(build));
  const version = page.getByTestId('account-opening-version').filter({ hasText: build.slice(0, 8) });
  const reload = page.getByTestId('account-opening-reload');
  const pin = page.getByTestId('device-pin');
  const missing = page.getByTestId('account-opening-missing');
  const retry = async () => {
    assert.equal(await page.getByRole('tab').count(), 0);
    assert.equal(await pin.count(), 0);
    await Promise.all([page.waitForEvent('domcontentloaded'), reload.click()]);
  };

  console.log('3i. recovering from a stalled local open on a short screen');
  await page.addInitScript(() => {
    if (location.protocol !== 'http:' || !sessionStorage.getItem('test-stalled-open')) return;
    sessionStorage.removeItem('test-stalled-open');
    // Simulate an unresponsive SQLite worker for this document only.
    Worker.prototype.postMessage = () => {};
  });
  await page.evaluate(() => sessionStorage.setItem('test-stalled-open', '1'));
  await page.setViewportSize({ width: 568, height: 320 });
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('account-opening-phase').filter({ hasText: 'на устройстве' }).waitFor({ timeout: 8000 });
  await version.waitFor();
  assert.equal(await reload.count(), 0);
  await reload.waitFor({ timeout: 12_000 });
  await reload.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(artifacts, 'wallet-slow.png') });
  await retry();
  await pin.waitFor({ timeout: 10_000 });
  await page.setViewportSize(viewport);

  console.log('3j. losing the SQLite worker offline and restoring only the authentic file');
  const cacheName = 'trippocket-pilot-' + build;
  const asset = await page.evaluate(async name => {
    const cache = await caches.open(name);
    const request = (await cache.keys()).find(r => /\/worker-[a-f0-9]+\.js$/.test(r.url));
    if (!request || !(await cache.delete(request))) throw new Error('Expected installed worker');
    return new URL(request.url).pathname;
  }, cacheName);
  const cached = () => page.evaluate(async ({ asset, cacheName }) =>
    !!(await caches.match(asset, { cacheName })), { asset, cacheName });
  try {
    // Chrome's service worker can keep its own network connection when the
    // page is offline. Also disconnect the asset on the test HTTP server.
    changeAsset({ path: asset, offline: true });
    await context.setOffline(true);
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await missing.waitFor({ timeout: 8000 });
    await version.waitFor();
    assert.equal(await page.getByRole('button').count(), 1);
    await page.screenshot({ path: path.join(artifacts, 'wallet-offline-missing.png') });
    await context.setOffline(false);
    changeAsset({ path: asset, offline: false });
    await retry();
    await missing.waitFor({ timeout: 8000 });
    assert.equal(await cached(), false, 'Different bytes must not enter the installed cache');
  } finally {
    changeAsset(null);
  }
  await retry();
  await pin.waitFor({ timeout: 10_000 });
  assert.equal(await cached(), true);
  assert.equal(await page.getByRole('tab').count(), 0);
}
