import assert from 'node:assert/strict';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright-core';

// Only serve two local, trusted PWA exports. Catch an accidental repository
// root, a missing worker or two copies of the same version before DB setup.
export async function upgradeVersions(previous: string, current: string) {
  async function version(dir: string) {
    assert.ok(path.isAbsolute(dir) && path.basename(dir) === 'dist-web-pilot');
    assert.ok((await lstat(dir)).isDirectory());
    const index = await readFile(path.join(dir, 'index.html'), 'utf8');
    const id = index.match(/name="trippocket-build" content="([a-f0-9]{20})"/)?.[1];
    assert.ok(id);
    const worker = await readFile(path.join(dir, 'service-worker.js'), 'utf8');
    assert.ok(worker.includes('trippocket-pilot-' + id));
    return id;
  }
  const before = await version(previous);
  const after = await version(current);
  assert.notEqual(before, after);
  return { before, after };
}

export async function checkUpgrade(page: Page, start: string, versions: { before: string; after: string },
  serveCurrent: () => void, add: (page: Page, amount: string, note: string) => Promise<void>,
  verifyServer: (expected: 0 | 1) => Promise<void>) {
  const pin = async (target: Page) => {
    await target.getByTestId('device-pin').fill('0123');
    await target.getByTestId('submit-pin').click();
  };
  const build = (target: Page) => target.locator('meta[name=trippocket-build]').getAttribute('content');
  const profile = (target: Page) => target.getByRole('button', { name: 'Настройки', exact: true }).click();
  const context = page.context();
  assert.equal(await build(page), versions.before);
  await profile(page);
  await page.getByText('✓ Можно открыть без интернета', { exact: true }).waitFor();
  await page.getByText('Включить PIN', { exact: true }).click();
  await pin(page);
  await page.getByText('Повторите PIN').waitFor();
  await pin(page);
  await page.getByText('Заблокировать', { exact: true }).waitFor();
  await page.getByText('Синхронизировано', { exact: true }).waitFor();

  serveCurrent();
  await page.getByText('Проверить обновления', { exact: true }).click();
  await page.getByText(/Обновление готово/).waitFor({ timeout: 60000 });
  const cached = await page.evaluate(async () => {
    const pending = (await navigator.serviceWorker.ready).waiting;
    if (!pending) return null;
    return new Promise(resolve => {
      const channel = new MessageChannel();
      const timeout = setTimeout(() => resolve(null), 8000);
      channel.port1.onmessage = event => {
        clearTimeout(timeout);
        channel.port1.close();
        resolve(event.data);
      };
      pending.postMessage({ type: 'OFFLINE_STATUS' }, [channel.port2]);
    });
  });
  assert.deepEqual(cached, { ready: true, version: 'trippocket-pilot-' + versions.after });
  assert.equal(await build(page), versions.before);
  await context.setOffline(true);
  const note = 'Upgrade while offline';
  await add(page, '18,75', note);
  await verifyServer(0);
  console.log('Pending expense created offline under the previous worker');

  await page.close();
  assert.ok(!context.pages().some(tab => tab.url().startsWith(start)));
  const updated = await context.newPage();
  const response = await updated.goto(start, { waitUntil: 'domcontentloaded' });
  assert.ok(response?.fromServiceWorker());
  await updated.getByTestId('device-pin').waitFor();
  assert.equal(await build(updated), versions.after);
  assert.equal(await updated.getByRole('tab', { name: 'Журнал' }).count(), 0);
  await pin(updated);
  const journal = updated.getByRole('tab', { name: 'Журнал', exact: true });
  await journal.click();
  const row = updated.locator('.journal-record').filter({ hasText: note });
  await row.waitFor();
  assert.match((await row.innerText()).replace(/\s/g, ''), /18,75₽/);
  await verifyServer(0);
  await profile(updated);
  await context.setOffline(false);
  for (let attempt = 0; attempt < 2; attempt++) {
    await updated.getByText('Синхронизировать', { exact: true }).click();
    await updated.getByText('Синхронизировано', { exact: true }).waitFor({ timeout: 60000 });
    await verifyServer(1);
  }
  await journal.click();
  await row.waitFor();
  assert.equal(await row.count(), 1);
  console.log('Upgrade passed:', versions.before, '→', versions.after, 'PIN retained, expense delivered once');
}
