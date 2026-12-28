import assert from 'node:assert/strict';
import path from 'node:path';
import type { Page } from 'playwright-core';

// Only the isolated signup page gets these restrictions. Do not intercept
// fetch, real service worker messages, the API, or WebKit's SQLite worker.
export async function simulateEmbeddedBrowser(page: Page, origin: string) {
  assert.equal(new URL(origin).hostname, '127.0.0.1');
  await page.addInitScript(allowed => {
    if (location.origin !== allowed || window.top !== window) return;
    const mode = sessionStorage.getItem('fixture-browser');
    if (!mode) {
      Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile' });
      Object.defineProperty(navigator, 'serviceWorker', {
        get() { throw new DOMException('Unavailable in embedded view', 'SecurityError'); },
      });
    } else if (mode === 'retry' && location.pathname === '/') {
      const workers = navigator.serviceWorker;
      const register = workers.register.bind(workers);
      let first = true;
      workers.register = async (...args) => {
        if (first) {
          first = false;
          throw new TypeError('Temporary download failure');
        }
        await new Promise<void>(resolve => window.addEventListener('fixture-continue', () => resolve(), { once: true }));
        return register(...args);
      };
      // Exercise the long-install path without adding 45s to each run.
      const timeout = window.setTimeout.bind(window);
      window.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) =>
        timeout(fn, delay === 45000 ? 150 : delay, ...args)) as typeof window.setTimeout;
    }
  }, origin);
}

export async function checkEmbeddedWallet(page: Page, artifacts: string) {
  const profile = page.getByRole('button', { name: 'Настройки', exact: true });
  assert.equal(await page.evaluate(() => navigator.onLine), true);
  assert.doesNotMatch(await page.locator('body').innerText(), /Офлайн-кэш|Подключитесь к интернету|Safari|установить TripPocket/);
  const title = await page.locator('.tp-entry header').boundingBox();
  assert.ok(title && title.y >= 0 && title.y < 8, 'A banner pushed down the entry form');
  await profile.click({ trial: true });
  await page.screenshot({ path: path.join(artifacts, 'embedded-browser.png') });
  await profile.click();
  await page.getByTestId('offline-details').filter({ hasText: /установить TripPocket.*Safari/ }).waitFor();
  assert.equal(await page.getByText('Проверить обновления', { exact: true }).count(), 0);
  await page.getByText('Синхронизировано', { exact: true }).waitFor();
  assert.doesNotMatch(await page.getByTestId('offline-details').innerText(), /дождитесь завершения/);
  await page.screenshot({ path: path.join(artifacts, 'embedded-profile.png') });
  await page.evaluate(() => sessionStorage.setItem('fixture-browser', 'retry'));
}

export async function checkOfflineRetry(page: Page) {
  const amount = page.locator('.tp-entry').getByLabel('Сумма', { exact: true });
  await amount.fill('12');
  assert.doesNotMatch(await page.locator('body').innerText(), /Не удалось подготовить|Офлайн-кэш|Safari/);
  await page.getByRole('button', { name: 'Настройки', exact: true }).click();
  const details = page.getByTestId('offline-details');
  await details.filter({ hasText: 'Не удалось подготовить' }).waitFor();
  await details.getByRole('button', { name: 'Повторить' }).click();
  await details.filter({ hasText: 'больше времени' }).waitFor();
  assert.equal(await page.getByText('✓ Можно открыть без интернета', { exact: true }).count(), 0);
  await page.evaluate(() => window.dispatchEvent(new Event('fixture-continue')));
  await details.getByText('✓ Можно открыть без интернета', { exact: true }).waitFor();
  await page.getByText('Проверить обновления', { exact: true }).waitFor();
  await page.getByRole('tab', { name: 'Добавить', exact: true }).click();
  assert.doesNotMatch(await page.locator('body').innerText(), /Не удалось подготовить|Офлайн-кэш|Safari/);
  assert.equal(await amount.inputValue(), '12', 'retry reloaded the draft');
}
