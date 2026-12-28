import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { assertViewportTheme } from './viewport-theme';

const text = (page: Page, label: string) => page.getByText(label, { exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const settings = (page: Page) => page.getByRole('button', { name: /^(Настройки|Settings)$/ }).click();
const synced = (page: Page) => page.getByText(/^(Синхронизировано|Synced)$/).waitFor({ timeout: 60_000 });
const food = 'Local cafe';
const ride = 'Remote ride';
type Add = (page: Page, amount: string, note: string, category?: string) => Promise<void>;
type Upgrade = { before: string; after: string; serve: () => void };
type Writes = (entity: 'settings' | 'transactions', key?: string) => Promise<number>;

async function syncCycle(page: Page) {
  await Promise.all([
    page.waitForResponse(r => r.url().includes('/api/sync/pull') && r.ok()),
    page.getByText(/^(Синхронизировать|Sync now)$/).click(),
  ]);
}

async function sync(page: Page) {
  await syncCycle(page);
  await synced(page);
  await assertNoConflicts(page);
}

async function assertNoConflicts(page: Page) {
  assert.equal(await page.getByText(/^(Конфликты|Conflicts) \(\d+\)$/).count(), 0);
  assert.equal(await page.getByRole('button', { name: /^(Подтвердить|Confirm)$/ }).count(), 0);
}

async function reconnect(page: Page) {
  await page.bringToFront();
  await page.context().setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
}

async function restart(page: Page) {
  await page.goto(new URL(page.url()).origin, { waitUntil: 'domcontentloaded' });
}

async function checkEntry(page: Page, category: string, scheme: 'light' | 'dark', sphere?: string) {
  const entry = page.locator('.tp-entry');
  await entry.getByRole('button', { name: category, pressed: true, exact: true }).waitFor();
  await entry.locator('.entry-amount option[value="RUB"]:checked').waitFor({ state: 'attached' });
  if (sphere) await entry.locator('.entry-sphere strong').filter({ hasText: sphere }).waitFor();
  await assertViewportTheme(page, scheme);
}

async function checkJournal(page: Page, english = false) {
  await page.getByRole('tab', { name: english ? 'Journal' : 'Журнал', exact: true }).click();
  const records = page.locator('.journal-record');
  for (const [note, category, amount] of [
    [food, english ? 'Food' : 'Еда', '1,75'],
    [ride, english ? 'Transport' : 'Транспорт', '2,35'],
  ]) {
    const row = records.filter({ hasText: note });
    await row.waitFor();
    assert.equal(await row.count(), 1);
    assert.equal(await row.locator('.journal-record-text strong').innerText(), category);
    assert.equal((await row.locator('.journal-amount').innerText()).replace(/\s/g, ''), '−' + amount + '₽');
  }
  assert.equal(await records.count(), 2);
}

async function checkPurchases(writes: Writes) {
  assert.equal(await writes('transactions'), 2);
  assert.equal(await writes('settings', 'last_currency'), 1);
}

async function checkDeviceWrites(writes: Writes) {
  for (const key of ['theme', 'language', 'last_category']) {
    assert.equal(await writes('settings', key), 0, key);
  }
}

async function checkPendingUpgrade(
  first: Page, second: Page, add: Add, upgrade: Upgrade, artifacts: string, writes: Writes,
) {
  const context = first.context();
  const origin = new URL(first.url()).origin;
  const build = (page: Page) => page.locator('meta[name=trippocket-build]').getAttribute('content');
  assert.equal(await build(first), upgrade.before);
  assert.equal(await build(second), upgrade.before);
  await text(first, '✓ Можно открыть без интернета').waitFor();
  await context.setOffline(true);
  await text(first, 'Светлая').click();
  await add(first, '1,75', food);
  await settings(first);
  await text(second, 'Светлая').click();
  await add(second, '2,35', ride, 'Транспорт');
  await settings(second);
  await sync(second);
  await reconnect(first);

  // The legacy client stops each batch at the first 409. Retry the rest
  // without resolving any of the three preferences in the review screen.
  await first.getByText(/^Конфликты \([123]\)$/).waitFor({ timeout: 60_000 });
  const all = text(first, 'Конфликты (3)');
  for (let retry = 0; retry < 2 && !await all.isVisible(); retry++) await syncCycle(first);
  await all.click({ timeout: 60_000 });
  await text(first, 'Конфликты синхронизации').waitFor();
  await text(first, 'Последняя выбранная категория').waitFor();
  assert.match(await text(first, 'На устройстве').locator('..').innerText(), /Еда/);
  assert.match(await text(first, 'На сервере').locator('..').innerText(), /Транспорт/);
  const matches = text(first, 'На устройстве и на сервере одинаково');
  assert.equal(await matches.count(), 2);
  for (const [title, value] of [['Тема', 'Светлая'], ['Последняя выбранная валюта', 'RUB']]) {
    const card = matches.locator('../..').filter({ has: text(first, title) });
    await card.getByText(value, { exact: true }).waitFor();
    await card.getByRole('button', { name: 'Подтвердить', exact: true }).waitFor();
  }
  await first.screenshot({ path: path.join(artifacts, 'conflict-legacy.png'), animations: 'disabled' });
  await button(first, 'Отмена').click();
  await all.waitFor();
  upgrade.serve();
  await text(first, 'Проверить обновления').click();
  await first.getByText(/Обновление готово/).waitFor({ timeout: 60_000 });
  await first.close();
  await context.setOffline(true);
  const next = await context.newPage();
  await next.emulateMedia({ colorScheme: 'dark' });
  const result = await next.goto(origin, { waitUntil: 'domcontentloaded' });
  assert.ok(result?.fromServiceWorker());
  assert.equal(await build(next), upgrade.after);
  await checkEntry(next, 'Еда', 'light');
  await settings(next);
  await text(next, 'Не в сети').waitFor();
  await assertNoConflicts(next);
  await next.screenshot({ path: path.join(artifacts, 'conflict-upgraded.png'), animations: 'disabled' });

  // A legacy writer can still publish theme. Pull it, then reopen to check
  // the persisted selection rather than just the mounted ThemeProvider.
  assert.equal(await writes('settings', 'theme'), 1);
  await text(second, 'Тёмная').click();
  await sync(second);
  assert.equal(await writes('settings', 'theme'), 2);
  await Promise.all([
    next.waitForResponse(async response =>
      response.url().includes('/api/sync/pull') && response.ok() &&
      (await response.json()).changes.some((row: { key: string; data?: { value: string } }) =>
        row.key === 'theme' && row.data?.value === 'dark')),
    reconnect(next),
  ]);
  await synced(next);
  await sync(next);
  await sync(second);
  await restart(next);
  await checkEntry(next, 'Еда', 'light');
  await checkJournal(next);
  await checkJournal(second);
  await checkPurchases(writes);
  assert.equal(await writes('settings', 'theme'), 2);
  assert.equal(await writes('settings', 'last_category'), 1);
  console.log('Conflict upgrade passed:', upgrade.before, '→', upgrade.after, 'offline cleanup and both expenses preserved');
}

async function checkDevicePreferences(first: Page, second: Page, add: Add, writes: Writes) {
  await first.emulateMedia({ colorScheme: 'light' });
  await second.emulateMedia({ colorScheme: 'dark' });
  await first.context().setOffline(true);
  await text(first, 'Тёмная').click();
  await add(first, '1,75', food);
  await settings(first);
  await text(second, 'Светлая').click();
  await add(second, '2,35', ride, 'Транспорт');
  await settings(second);
  await text(second, 'English').click();
  await text(second, 'Language').waitFor();
  await sync(second);
  assert.equal(await writes('settings', 'last_currency'), 1);

  // Both chose RUB from the same base. Require a real collision and let
  // the app finish the rejected expense batch without pressing any buttons.
  const [collision] = await Promise.all([
    first.waitForResponse(r => r.url().endsWith('/api/sync/push') && r.status() === 409),
    first.waitForResponse(r => r.url().endsWith('/api/sync/push') && r.ok() &&
      r.request().postDataJSON().operations.some((op: { entity: string }) => op.entity === 'transactions'),
      { timeout: 60_000 }),
    reconnect(first),
  ]);
  const conflict = await collision.json();
  assert.equal(conflict.entity, 'settings');
  assert.equal(conflict.key, 'last_currency');
  assert.equal(conflict.data.value, 'RUB');
  const sent = collision.request().postDataJSON().operations.find(
    (op: { operationId: string }) => op.operationId === conflict.operationId);
  assert.equal(sent.data.value, 'RUB');
  await synced(first);
  await assertNoConflicts(first);
  await sync(second);
  await checkPurchases(writes);
  await checkDeviceWrites(writes);

  await restart(first);
  await checkEntry(first, 'Еда', 'dark');
  await checkJournal(first);
  await restart(second);
  await checkEntry(second, 'Transport', 'light');
  await checkJournal(second, true);
}

async function chooseSphere(page: Page, name: string) {
  await page.getByRole('tab', { name: /^(Добавить|Add)$/ }).click();
  await page.locator('.entry-sphere select').selectOption({ label: name });
  await settings(page);
}

async function checkSphereConflicts(first: Page, second: Page, artifacts: string, writes: Writes) {
  const initial = await writes('settings', 'last_sphere');
  const local = text(first, 'На устройстве').locator('..');
  const server = text(first, 'На сервере').locator('..');
  async function collide(device: string, remote: string) {
    await first.context().setOffline(true);
    await chooseSphere(first, device);
    await chooseSphere(second, remote);
    await sync(second);
    await reconnect(first);
    await text(first, 'Конфликты (1)').click();
    await text(first, 'Конфликты синхронизации').waitFor();
    await text(first, 'Последняя выбранная сфера').waitFor();
    await local.getByText(device, { exact: true }).waitFor();
    await server.getByText(remote, { exact: true }).waitFor();
    assert.equal(await text(first, '—').count(), 0);
  }
  async function finish() {
    await text(first, 'Открытых конфликтов нет').waitFor();
    await button(first, 'Отмена').click();
    await synced(first);
    await assertNoConflicts(first);
  }
  async function chooseServer(accept: boolean) {
    await Promise.all([
      first.waitForEvent('dialog').then(async dialog => {
        if (accept) await dialog.accept();
        else await dialog.dismiss();
        assert.equal(dialog.type(), 'confirm');
        assert.match(dialog.message(), /Последняя выбранная сфера/);
      }),
      button(first, 'С сервера').click(),
    ]);
  }

  await collide('Крупные', 'Квартира');
  await first.setViewportSize({ width: 320, height: 640 });
  await first.screenshot({ path: path.join(artifacts, 'conflict-choices.png'), animations: 'disabled' });
  for (const name of ['С устройства', 'С сервера']) {
    const box = await button(first, name).boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 321 && box.height >= 44);
  }
  await chooseServer(false);
  await button(first, 'Отмена').click();
  await text(first, 'Конфликты (1)').click();
  await local.getByText('Крупные', { exact: true }).waitFor();
  await chooseServer(true);
  await finish();
  assert.equal(await writes('settings', 'last_sphere'), initial + 1);
  await restart(first);
  await checkEntry(first, 'Еда', 'dark', 'Квартира');

  await collide('Крупные', 'Путешествия');
  await first.context().setOffline(true);
  await chooseSphere(second, 'Повседневные');
  await sync(second);
  // A second pull from the new cursor proves that the stale review's
  // replacement is already committed to SQLite before the user chooses.
  const updated = first.waitForResponse(async response =>
    response.url().includes('/api/sync/pull') && response.ok() &&
    (await response.json()).changes.some((row: { key: string }) => row.key === 'last_sphere'));
  await reconnect(first);
  const { nextCursor } = await (await updated).json();
  const caughtUp = first.waitForResponse(response => response.url().includes('/api/sync/pull') &&
    response.ok() && new URL(response.url()).searchParams.get('cursor') === nextCursor);
  await first.evaluate(() => window.dispatchEvent(new Event('online')));
  await caughtUp;
  assert.match(await server.innerText(), /Путешествия/);
  await chooseServer(true);
  await first.getByText(/Данные изменились/).waitFor();
  assert.match(await server.innerText(), /Повседневные/);
  assert.match(await local.innerText(), /Крупные/);
  await button(first, 'С устройства').click();
  await finish();
  await sync(second);
  assert.equal(await writes('settings', 'last_sphere'), initial + 4);
  await restart(first);
  await checkEntry(first, 'Еда', 'dark', 'Крупные');
  await checkJournal(first);
  await restart(second);
  await checkEntry(second, 'Transport', 'light', 'Крупные');
  await checkJournal(second, true);
  await checkPurchases(writes);
  await checkDeviceWrites(writes);
}

/** Separate profiles, real browser storage and disposable PostgreSQL. No direct writes to the sync tables. */
export async function checkSettingConflicts(
  first: Page, chrome: string, artifacts: string,
  login: (page: Page) => Promise<void>,
  add: Add,
  writes: Writes,
  upgrade?: Upgrade,
) {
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
    if (upgrade) return await checkPendingUpgrade(first, second, add, upgrade, artifacts, writes);
    await checkDevicePreferences(first, second, add, writes);
    await checkSphereConflicts(first, second, artifacts, writes);
    console.log('Settings passed: device preferences, automatic currency match, sphere choices and two expenses');
  } finally {
    await other.close();
  }
}
