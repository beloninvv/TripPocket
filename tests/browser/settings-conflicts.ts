import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { assertViewportTheme } from './viewport-theme';

const text = (page: Page, label: string) => page.getByText(label, { exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const settings = (page: Page) => button(page, 'Настройки').click();
const synced = (page: Page) => text(page, 'Синхронизировано').waitFor({ timeout: 45_000 });
type Add = (page: Page, amount: string, note: string, category?: string) => Promise<void>;
type Upgrade = { before: string; after: string; serve: () => void };

async function sync(page: Page) {
  const pull = page.waitForResponse(r => r.url().includes('/api/sync/pull') && r.ok());
  await text(page, 'Синхронизировать').click();
  await pull;
  await synced(page);
}

// Two purchases in the same currency but different categories produce a
// matching preference and a real choice. Neither expense should be replaced.
async function checkPendingUpgrade(first: Page, second: Page, add: Add, upgrade: Upgrade, artifacts: string) {
  const context = first.context();
  const origin = new URL(first.url()).origin;
  const build = (page: Page) => page.locator('meta[name=trippocket-build]').getAttribute('content');
  const food = 'Local cafe';
  const ride = 'Remote ride';
  assert.equal(await build(first), upgrade.before);
  await context.setOffline(true);
  await add(first, '1,75', food);
  await settings(first);
  await add(second, '2,35', ride, 'Транспорт');
  await settings(second);
  await sync(second);
  await context.setOffline(false);
  await first.evaluate(() => window.dispatchEvent(new Event('online')));
  await text(first, 'Конфликты (2)').click({ timeout: 60_000 });
  await text(first, 'Конфликты синхронизации').waitFor();
  await text(first, 'На устройстве').first().waitFor();
  console.log('Pending settings before update, placeholder count:', await text(first, '—').count());
  await button(first, 'Отмена').click();
  upgrade.serve();
  await text(first, 'Проверить обновления').click();
  await first.getByText(/Обновление готово/).waitFor({ timeout: 60_000 });
  await first.close();
  await context.setOffline(true);
  const next = await context.newPage();
  const result = await next.goto(origin, { waitUntil: 'domcontentloaded' });
  assert.ok(result?.fromServiceWorker());
  assert.equal(await build(next), upgrade.after);
  await settings(next);
  await text(next, 'Конфликты (2)').click();
  await text(next, 'Последняя выбранная категория').waitFor();
  await text(next, 'Последняя выбранная валюта').waitFor();
  await text(next, 'На устройстве и на сервере одинаково').waitFor();
  assert.match(await text(next, 'На устройстве').locator('..').innerText(), /Еда/);
  assert.match(await text(next, 'На сервере').locator('..').innerText(), /Транспорт/);
  assert.equal(await text(next, '—').count(), 0);
  await next.screenshot({ path: path.join(artifacts, 'conflict-upgraded.png'), animations: 'disabled' });
  await button(next, 'Подтвердить').click();
  await text(next, 'Последняя выбранная валюта').waitFor({ state: 'detached' });
  await button(next, 'С устройства').click();
  await text(next, 'Открытых конфликтов нет').waitFor();
  await button(next, 'Отмена').click();
  await context.setOffline(false);
  await next.evaluate(() => window.dispatchEvent(new Event('online')));
  await synced(next);
  await sync(second);
  for (const page of [next, second]) {
    await page.getByRole('tab', { name: 'Журнал', exact: true }).click();
    const records = page.locator('.journal-record');
    await records.filter({ hasText: food }).waitFor();
    await records.filter({ hasText: ride }).waitFor();
    assert.equal(await records.count(), 2);
    assert.match(await records.filter({ hasText: food }).innerText(), /Еда/);
    assert.match(await records.filter({ hasText: ride }).innerText(), /Транспорт/);
  }
  console.log('Conflict upgrade passed:', upgrade.before, '→', upgrade.after, 'offline choices and both expenses preserved');
}

/** Separate profiles, real browser storage and disposable PostgreSQL. No direct writes to the sync tables. */
export async function checkSettingConflicts(
  first: Page, chrome: string, artifacts: string,
  login: (page: Page) => Promise<void>,
  add: Add,
  themeWrites: () => Promise<number>,
  upgrade?: Upgrade,
) {
  const note = 'Unrelated expense';
  await settings(first);
  await sync(first);
  const other = await chromium.launch({ executablePath: chrome, headless: true });
  try {
    const second = await other.newPage({ locale: 'ru-RU', viewport: { width: 390, height: 844 } });
    await second.goto(new URL(first.url()).origin, { waitUntil: 'domcontentloaded' });
    await login(second);
    if (await second.getByTestId('metrics-notice-dismiss').isVisible()) {
      await second.getByTestId('metrics-notice-dismiss').click();
    }
    await settings(second);
    await sync(second);
    if (upgrade) return await checkPendingUpgrade(first, second, add, upgrade, artifacts);
    const initial = await themeWrites();
    async function collide(local: string, remote: string, purchase = false) {
      await first.context().setOffline(true);
      if (purchase) {
        await add(first, '1,75', note);
        await settings(first);
      }
      await text(first, local).click();
      const pushed = second.waitForResponse(r => r.url().endsWith('/api/sync/push') && r.ok() &&
        r.request().postDataJSON().operations.some((op: {key: string}) => op.key === 'theme'));
      await text(second, remote).click();
      await sync(second);
      await pushed;
      await first.context().setOffline(false);
      await first.evaluate(() => window.dispatchEvent(new Event('online')));
      await text(first, 'Конфликты (1)').click();
      await text(first, 'Конфликты синхронизации').waitFor();
      assert.equal(await text(first, '—').count(), 0);
    }
    async function finish() {
      await text(first, 'Открытых конфликтов нет').waitFor();
      await button(first, 'Отмена').click();
      await synced(first);
      assert.equal(await text(first, 'Конфликты (1)').count(), 0);
    }
    console.log('Conflict A: different themes, cancel, then use the server');
    await collide('Тёмная', 'Светлая', true);
    await text(first, 'На устройстве').waitFor();
    assert.match(await text(first, 'На устройстве').locator('..').innerText(), /Тёмная/);
    assert.match(await text(first, 'На сервере').locator('..').innerText(), /Светлая/);
    await first.setViewportSize({ width: 320, height: 640 });
    await first.screenshot({ path: path.join(artifacts, 'conflict-choices.png'), animations: 'disabled' });
    for (const name of ['С устройства', 'С сервера']) {
      const box = await button(first, name).boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= 321 && box.height >= 44);
    }
    first.once('dialog', dialog => void dialog.dismiss());
    await button(first, 'С сервера').click();
    await button(first, 'С устройства').waitFor();
    await assertViewportTheme(first, 'dark');
    first.once('dialog', dialog => void dialog.accept());
    await button(first, 'С сервера').click();
    await finish();
    await assertViewportTheme(first, 'light');
    assert.equal(await themeWrites(), initial + 1);
    console.log('Conflict B: equal values require confirmation without a redundant push');
    await collide('Тёмная', 'Тёмная');
    await text(first, 'На устройстве и на сервере одинаково').waitFor();
    await first.screenshot({ path: path.join(artifacts, 'conflict-match.png'), animations: 'disabled' });
    assert.equal(await button(first, 'С сервера').count(), 0);
    await button(first, 'Отмена').click();
    await text(first, 'Конфликты (1)').click();
    await button(first, 'Подтвердить').click();
    await finish();
    assert.equal(await themeWrites(), initial + 2);
    await text(first, 'Тёмная').click();
    await sync(first);
    assert.equal(await themeWrites(), initial + 2, 're-selecting a value should not write it again');
    console.log('Conflict C: a newer server value must invalidate a choice already on screen');
    await collide('Светлая', 'Системная');
    const server = text(first, 'На сервере').locator('..');
    await server.getByText('Системная', { exact: true }).waitFor();
    await first.context().setOffline(true);
    await text(second, 'Тёмная').click();
    await sync(second);
    // A second pull from the new cursor proves the first page was committed.
    // No access to SQLite internals or timing assumptions about the write.
    const updated = first.waitForResponse(async response =>
      response.url().includes('/api/sync/pull') && response.ok() &&
      (await response.json()).changes.some((row: { key: string }) => row.key === 'theme'));
    await first.bringToFront();
    await first.context().setOffline(false);
    await first.evaluate(() => window.dispatchEvent(new Event('online')));
    const { nextCursor } = await (await updated).json();
    const caughtUp = first.waitForResponse(response => response.url().includes('/api/sync/pull') &&
      response.ok() && new URL(response.url()).searchParams.get('cursor') === nextCursor);
    await first.evaluate(() => window.dispatchEvent(new Event('online')));
    await caughtUp;
    assert.match(await server.innerText(), /Системная/);
    first.once('dialog', dialog => void dialog.accept());
    await button(first, 'С сервера').click();
    await first.getByText(/Данные изменились/).waitFor();
    assert.match(await server.innerText(), /Тёмная/);
    await assertViewportTheme(first, 'light');
    await button(first, 'С устройства').click();
    await finish();
    await sync(second);
    assert.equal(await themeWrites(), initial + 5);
    for (const page of [first, second]) {
      await page.goto(new URL(page.url()).origin, { waitUntil: 'domcontentloaded' });
      await page.getByRole('tab', { name: 'Журнал', exact: true }).click();
      await text(page, note).waitFor();
      assert.equal(await page.locator('.journal-record').count(), 1);
      await page.emulateMedia({ colorScheme: 'dark' });
      await assertViewportTheme(page, 'light');
    }
    console.log('Settings passed: two profiles, all three choices, one preserved expense');
  } finally {
    await other.close();
  }
}
