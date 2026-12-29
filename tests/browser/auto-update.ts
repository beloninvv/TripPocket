import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright-core';

const digest = (body: Buffer | string) => createHash('sha256').update(body);

/** Simulate a later release of this exact bundle on the disposable HTTP server.
 * Keep the real worker, cache policy, shell integrity, assets, and app code. */
export async function nextRelease(dir: string, label = '') {
  const shell = await readFile(path.join(dir, 'index.html'), 'utf8');
  const worker = await readFile(path.join(dir, 'service-worker.js'), 'utf8');
  const current = shell.match(/name="trippocket-build" content="([a-f0-9]{20})"/)?.[1];
  assert.ok(current && worker.includes(current));
  const next = digest(shell + label).digest('hex').slice(0, 20);
  assert.notEqual(current, next);
  const html = shell.replace(current, next);
  const integrity = digest(shell).digest('base64');
  assert.ok(worker.includes(integrity), 'expected HTML integrity in the release worker');
  const updated = worker.replaceAll(current, next).replace(integrity, digest(html).digest('base64'));
  return { current, next, html: Buffer.from(html), worker: Buffer.from(updated) };
}

export async function watchHourlyCheck(page: Page) {
  // Exercise the real registered hourly callback without waiting an hour.
  await page.addInitScript(() => {
    const interval = window.setInterval.bind(window);
    window.setInterval = ((fn: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (delay === 3_600_000 && typeof fn === 'function') {
        window.addEventListener('fixture-hour', () => fn(...args), { once: true });
      }
      return interval(fn, delay, ...args);
    }) as typeof window.setInterval;
  });
}

export async function checkAutoUpdate(page: Page, start: string, version: { current: string; next: string },
  serve: (mode: 'wrong-shell' | 'ready') => void, verify: (amounts: number[]) => Promise<void>) {
  const build = () => page.locator('meta[name=trippocket-build]').getAttribute('content');
  const tab = (name: string) => page.getByRole('tab', { name, exact: true }).click();
  const amount = page.locator('.tp-entry input[placeholder="0"]');
  const save = page.locator('.tp-entry .entry-save');
  const note = page.locator('.tp-entry').getByPlaceholder('На что потратил?');
  const settings = () => page.getByRole('button', { name: 'Настройки', exact: true }).click();
  const waiting = () => page.evaluate(async () => !!(await navigator.serviceWorker.ready).waiting);
  const pushed = () => page.waitForResponse(r => r.url().endsWith('/api/sync/push') && r.ok(), { timeout: 6000 });
  const pin = async () => {
    await page.getByTestId('device-pin').fill('0123');
    await page.getByTestId('submit-pin').click();
  };
  const entry = async (value: string, label: string) => {
    await amount.fill(value);
    await note.fill(label);
    await page.locator('.entry-chips').getByRole('button', { name: 'Еда', exact: true }).click();
  };
  assert.equal(await build(), version.current);
  await settings();
  await page.getByText('✓ Можно открыть без интернета', { exact: true }).waitFor();
  await page.getByText('Синхронизировано', { exact: true }).waitFor();
  await page.getByText('Включить PIN', { exact: true }).click();
  await pin();
  await page.getByText('Повторите PIN').waitFor();
  await pin();
  await page.getByText('Заблокировать', { exact: true }).waitFor();
  await tab('Добавить');
  await entry('19', 'Quick save');
  const sent = pushed();
  const before = Date.now();
  await save.click();
  await sent;
  const elapsed = Date.now() - before;
  await verify([19]);
  console.log('Auto: purchase on PostgreSQL after', elapsed, 'ms without manual sync');
  await entry('20', 'Leave immediately');
  const flushed = pushed();
  await save.click();
  await page.waitForFunction(() => (document.querySelector('.entry-amount input') as HTMLInputElement)?.value === '');
  const hiddenAt = Date.now();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await flushed;
  const departure = Date.now() - hiddenAt;
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await verify([19, 20]);
  console.log('Auto: purchase after hiding the wallet reached PostgreSQL in', departure, 'ms');

  // A stale HTML response during deploy must not replace the good offline build.
  await entry('18,75', 'Unfinished purchase');
  await settings();
  await page.waitForTimeout(3200); // Keep the simulated hour separate from the previous wake.
  serve('wrong-shell');
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('hourly check did not reject inconsistent HTML')), 25000);
      registration.addEventListener('updatefound', () => {
        const worker = registration.installing!;
        worker.addEventListener('statechange', () => {
          if (worker.state === 'redundant') { clearTimeout(timer); resolve(); }
        });
      }, { once: true });
      window.dispatchEvent(new Event('fixture-hour'));
    });
  });
  assert.equal(await waiting(), false);
  assert.equal(await build(), version.current);
  console.log('Auto: hourly check rejected a mixed release');

  serve('ready');
  await page.waitForTimeout(3200); // Return after the focus/pageshow coalescing interval.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByText(/Обновление готово/).waitFor({ timeout: 45000 });
  assert.equal(await waiting(), true);
  // A hidden React tab still owns the draft. Let a full idle window pass.
  await page.waitForTimeout(13500);
  assert.equal(await build(), version.current);
  assert.equal(await waiting(), true, 'worker activated over a draft');
  await tab('Добавить');
  assert.equal(await amount.inputValue(), '18,75');
  assert.equal(await note.inputValue(), 'Unfinished purchase');
  console.log('Auto: background download on resume preserved a draft on another tab');

  await page.context().setOffline(true);
  await save.click();
  await page.locator('.entry-saved').waitFor();
  await page.waitForTimeout(13500);
  assert.equal(await waiting(), true, 'offline client restarted before sync');
  await verify([19, 20]);
  // Set a fresh idle deadline before going back online and opening a second
  // tab. Even an unresponsive background page must be allowed to veto.
  await tab('Добавить');
  const reconnected = pushed();
  await page.context().setOffline(false);
  await reconnected;
  await verify([18.75, 19, 20]);
  // A real historical build may predate feedback. For the synthetic upgrade,
  // check a draft in the new UI even after the software keyboard has closed.
  if (!process.env.PWA_UPGRADE_FROM) {
    await settings();
    await page.getByRole('button', { name: 'Оставить отзыв', exact: true }).click();
    const feedback = page.locator('.tp-sheet textarea');
    await feedback.fill('Unsaved feedback');
    await feedback.blur();
    await page.waitForTimeout(13500);
    assert.equal(await waiting(), true, 'worker activated over feedback');
    assert.equal(await feedback.inputValue(), 'Unsaved feedback');
    await page.locator('.tp-sheet-close').click();
    await tab('Добавить');
    console.log('Auto: protected the feedback draft even after blur');
  }
  const passive = await page.context().newPage();
  await passive.addInitScript(() => {
    navigator.serviceWorker.addEventListener('message', event => {
      if (event.data?.type !== 'CHECK_PASSIVE_TAB' || document.documentElement.hasAttribute('data-respond')) return;
      event.stopImmediatePropagation();
      document.documentElement.setAttribute('data-veto', 'true');
    }, true);
  });
  await passive.goto(start, { waitUntil: 'domcontentloaded' });
  await passive.getByText('Аккаунт уже открыт в другой вкладке', { exact: true }).waitFor();
  await page.bringToFront();
  await passive.locator('html[data-veto]').waitFor({ state: 'attached', timeout: 35000 });
  await page.waitForTimeout(4000);
  assert.equal(await waiting(), true, 'worker activated without permission from the other tab');
  assert.equal(await build(), version.current);
  await passive.evaluate(() => document.documentElement.setAttribute('data-respond', 'true'));
  console.log('Auto: an unresponsive second tab prevented activation');
  await page.waitForFunction(id => document.querySelector<HTMLMetaElement>('meta[name=trippocket-build]')?.content === id,
    version.next, { timeout: 46000 });
  assert.equal(await build(), version.next);
  await page.getByTestId('wallet-locked').waitFor();
  assert.equal(await page.getByRole('tab', { name: 'Журнал' }).count(), 0);
  await pin();
  await page.locator('.tp-entry').waitFor();
  await passive.close();
  await settings();
  await page.getByText('✓ Можно открыть без интернета', { exact: true }).waitFor();
  assert.equal(await waiting(), false);
  await tab('Журнал');
  await page.locator('.journal-record').filter({ hasText: 'Unfinished purchase' }).waitFor();
  await verify([18.75, 19, 20]);
  console.log('Auto passed: update applied without closing the passive tab, PIN required, each purchase delivered once');
}
