import assert from 'node:assert/strict';
import path from 'node:path';
import type { Page } from 'playwright-core';

const LOOPBACK = 'http://127.0.0.1:8787';

/** Stop once at the old gap between business migrations and sync setup. */
export async function interruptFirstSetup(page: Page, origin: string) {
  assert.equal(origin, LOOPBACK);
  await page.addInitScript(expected => {
    if (location.origin !== expected || location.pathname !== '/' ||
        sessionStorage.getItem('test-setup-interrupted')) return;
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...args: unknown[]) {
      if (message?.type === 'exec' && message.data.source.includes('CREATE TABLE IF NOT EXISTS sync_meta')) {
        sessionStorage.setItem('test-setup-interrupted', '1');
        location.reload();
        return;
      }
      Reflect.apply(send, this, [message, ...args]);
    };
  }, origin);
}

/** Run only with the disposable loopback account created by pwa-smoke. */
export async function checkAccountRecovery(
  page: Page, origin: string, artifacts: string,
  add: (amount: string, note: string) => Promise<void>,
  checkServer: () => Promise<void>,
) {
  assert.equal(origin, LOOPBACK);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('test-setup-interrupted')), '1');
  console.log('Resumed interrupted first launch without a second sign-in.');
  const context = page.context();
  const serverNote = 'Synced before interruption';
  const localNote = 'Only in original file';
  const text = (value: string) => page.getByText(value, { exact: true });
  const pin = async () => {
    await page.getByTestId('device-pin').fill('0123');
    await page.getByTestId('submit-pin').click();
  };
  await add('125', serverNote);
  await page.getByRole('button', { name: 'Настройки', exact: true }).click();
  await text('✓ Можно открыть без интернета').waitFor();
  await text('Включить PIN').click();
  await pin();
  await text('Повторите PIN').waitFor();
  await pin();
  await text('Заблокировать').waitFor();
  await text('Синхронизировать').click();
  await text('Синхронизировано').waitFor();
  await checkServer();
  await context.setOffline(true);
  await add('75', localNote);
  await page.getByRole('tab', { name: 'Журнал', exact: true }).click();
  await text(localNote).waitFor();
  await text(serverNote).waitFor();
  await checkServer();
  console.log('Recovery: one saved and one pending purchase, PIN enabled');

  // Simulate the missing marker on reads, without editing any database.
  // This lets the test re-open the untouched original at the end.
  await page.addInitScript(expected => {
    if (location.origin !== expected || !sessionStorage.getItem('test-missing-owner')) return;
    const send = Worker.prototype.postMessage;
    const primary = new Set<number>();
    Worker.prototype.postMessage = function (message, ...args: unknown[]) {
      const { type, data } = message;
      if (type === 'open' && /trippocket-account-[a-f0-9]{32}\.db$/.test(data.databasePath)) {
        primary.add(data.nativeDatabaseId);
      }
      if (type === 'prepare' && primary.has(data.nativeDatabaseId) &&
          data.source === 'SELECT value FROM sync_meta WHERE key = ?') {
        message = { ...message, data: { ...data, source: data.source + " AND key <> 'server_user_id'" } };
      }
      Reflect.apply(send, this, [message, ...args]);
    };
  }, origin);
  await page.evaluate(() => sessionStorage.setItem('test-missing-owner', '1'));
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  const unavailable = text('Не удалось подтвердить владельца');
  const restore = page.getByRole('button', { name: 'Открыть копию с сервера' });
  await unavailable.waitFor();
  assert.equal(await restore.count(), 0, 'offline opening cannot offer a new server copy');
  assert.equal(await page.getByRole('tab').count(), 0);
  await context.setOffline(false);
  await text('Повторить').click();
  await restore.waitFor();
  assert.equal(await text(localNote).count(), 0);
  await checkServer();
  await page.setViewportSize({ width: 320, height: 568 });
  await page.screenshot({ path: path.join(artifacts, 'account-unverified.png'), animations: 'disabled' });
  await restore.click();

  const journal = async (count: number) => {
    await page.getByTestId('wallet-locked').waitFor();
    assert.equal(await page.getByRole('tab').count(), 0);
    await pin();
    await page.getByRole('tab', { name: 'Журнал', exact: true }).click();
    await text(serverNote).waitFor();
    await text(localNote).waitFor({ state: count === 2 ? 'visible' : 'detached' });
    assert.equal(await page.locator('.journal-record').count(), count);
    assert.equal(await text(localNote).count(), count - 1);
  };
  await journal(1);
  await checkServer();
  await context.setOffline(true);
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await journal(1);
  await page.evaluate(() => sessionStorage.removeItem('test-missing-owner'));
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await journal(2);
  await checkServer();
  console.log('Server copy verified online and offline, same PIN, unsent purchase kept only in the original file.');
}
