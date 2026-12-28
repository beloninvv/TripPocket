import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright-core';

import { formatAmount } from '../../src/lib/currencies';

/** Use a disposable account. Never call the OS share sheet or the real clipboard. */
export async function checkFirstUse(page: Page, artifacts: string) {
  page.setDefaultTimeout(10_000);
  const tab = (name: string) => page.getByRole('tab', { name, exact: true }).tap();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const visible = (s: string) => page.getByText(s, { exact: true });
  const sheet = page.locator('.tp-sheet');
  const next = () => sheet.locator('.sheet-main').tap();
  const dismiss = async () => {
    await sheet.locator('.tp-sheet-close').tap();
    await sheet.waitFor({ state: 'detached' });
  };
  const capture = (name: string) => page.screenshot({ path: path.join(artifacts, name + '.png'), animations: 'disabled' });
  const rub = (amount: number) => formatAmount(amount, 'RUB');
  const fundTotals = async (balance: number, saved: number, spent: number) => {
    assert.equal(await sheet.locator('.example-fund strong').textContent(), rub(balance));
    assert.deepEqual(await sheet.locator('.example-pair b').allTextContents(), [rub(saved), rub(spent)]);
  };
  const sync = async () => {
    await page.locator('.tp-entry .tp-profile').tap();
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/sync/pull') && r.ok()),
      visible('Синхронизировать').click(),
    ]);
    await visible('Синхронизировано').waitFor({ timeout: 60_000 });
  };
  await sync();
  await tab('Добавить');
  await page.context().setOffline(true);

  await tab('Копилки');
  await visible('На что хотите накопить?').waitFor();
  await capture('guide-first');
  await button('Как это работает?').tap();
  await page.getByRole('dialog', { name: 'Копилка на ремонт' }).waitFor();
  await fundTotals(0, 0, 0);
  await next();
  await fundTotals(10000, 10000, 0);
  await next();
  await fundTotals(8000, 10000, 2000);
  const split = sheet.locator('.example-share button').last();
  await split.tap();
  assert.equal(await split.getAttribute('aria-pressed'), 'true');
  await fundTotals(8000, 10000, 800);
  await capture('guide-fund');
  await sheet.locator('.sheet-link').tap();
  await fundTotals(10000, 10000, 0);
  await next();
  await fundTotals(8000, 10000, 2000);
  await split.tap();
  await next();
  await fundTotals(7000, 9000, 800);
  await sheet.locator('.sheet-link').tap();
  await fundTotals(0, 0, 0);
  await next();
  await dismiss();
  await button('Как это работает?').tap();
  await page.getByRole('dialog', { name: 'Копилка на ремонт' }).waitFor();
  await fundTotals(0, 0, 0);
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'detached' });
  assert.equal(await page.locator('.fund-card').count(), 0);

  await tab('Поездки');
  await visible('Во сколько обойдётся поездка?').waitFor();
  await capture('guide-destination');
  await button('Как это работает?').tap();
  await page.getByRole('dialog', { name: 'Выходные в Казани' }).waitFor();
  const remaining = sheet.locator('.example-trip strong');
  const tripSwitch = sheet.getByRole('switch');
  assert.equal(await remaining.textContent(), rub(30000));
  await tripSwitch.tap();
  assert.equal(await tripSwitch.getAttribute('aria-checked'), 'true');
  assert.equal(await remaining.textContent(), rub(28800));
  await capture('guide-trip');
  await tripSwitch.tap();
  assert.equal(await remaining.textContent(), rub(30000));
  await next();
  await sheet.waitFor({ state: 'detached' });
  assert.equal(await page.locator('.tp-trip-card').count(), 0);

  const events = await page.evaluateHandle(() => {
    const calls = { share: [] as ShareData[], copy: [] as string[] };
    Object.defineProperty(navigator, 'share', { configurable: true, async value(data: ShareData) {
      calls.share.push(data);
      if (calls.share.length === 1) throw new DOMException('Cancelled', 'AbortError');
      if (calls.share.length === 2) throw new DOMException('Denied', 'NotAllowedError');
    } });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      async writeText(value: string) { calls.copy.push(value); },
    } });
    return calls;
  });
  await page.locator('.tp-trips .tp-profile').tap();
  await visible('Тёмная').tap();
  await button('Оставить отзыв').tap();
  await page.getByRole('dialog', { name: 'Оставить отзыв' }).waitFor();
  const draft = sheet.getByRole('textbox');
  const share = button('Поделиться');
  const copy = button('Скопировать');
  const result = sheet.locator('.feedback-result');
  assert.ok(await share.isDisabled() && await copy.isDisabled());
  await draft.fill('  \n ');
  assert.ok(await share.isDisabled() && await copy.isDisabled());
  const message = 'Хочу видеть поездки за год.\nСпасибо!';
  await draft.fill(message);
  await capture('guide-feedback');
  // The modal portal must be covered together with the rest of the wallet.
  assert.ok(await draft.evaluate(node => {
    window.dispatchEvent(new Event('pagehide'));
    return document.body.contains(node) && getComputedStyle(document.body).opacity === '0';
  }));
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
  await page.waitForFunction(() => getComputedStyle(document.body).opacity === '1');
  assert.equal(await draft.inputValue(), message);
  assert.deepEqual(await events.jsonValue(), { share: [], copy: [] });
  await share.tap();
  assert.equal(await result.textContent(), '', 'cancelling the share sheet is not a failure');
  assert.equal(await draft.inputValue(), message);
  await share.tap();
  assert.match(await result.innerText(), /Не удалось/);
  await share.tap();
  assert.match(await result.innerText(), /Проверьте отправку/);
  await copy.tap();
  assert.match(await result.innerText(), /Текст скопирован/);
  assert.deepEqual(await events.jsonValue(), { share: Array(3).fill({ text: message }), copy: [message] });
  await dismiss();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
  });
  await button('Оставить отзыв').click();
  assert.equal(await draft.inputValue(), '', 'the draft must be cleared on close');
  assert.equal(await share.count(), 0);
  await draft.fill(message);
  await copy.click();
  assert.match(await result.innerText(), /Текст скопирован/);
  assert.deepEqual((await events.jsonValue()).copy, [message, message]);
  await capture('guide-desktop-feedback');
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
  });
  await copy.click();
  assert.match(await result.innerText(), /Скопируйте текст вручную/);
  assert.equal(await draft.evaluate(node => {
    const field = node as HTMLTextAreaElement;
    return field.value.substring(field.selectionStart, field.selectionEnd);
  }), message);
  await dismiss();

  await visible('English').tap();
  await page.setViewportSize({ width: 320, height: 568 });
  await button('Give feedback').tap();
  await capture('guide-en-feedback');
  await dismiss();
  await tab('Funds');
  await page.locator('.tp-funds').getByRole('button', { name: 'How does it work?', exact: true }).tap();
  await page.getByRole('dialog', { name: 'Renovation fund' }).waitFor();
  await next();
  await next();
  await capture('guide-en-fund');
  await dismiss();
  await tab('Trips');
  await page.locator('.tp-trips').getByRole('button', { name: 'How does it work?', exact: true }).tap();
  await page.getByRole('dialog', { name: 'A weekend in Kazan' }).waitFor();
  await tripSwitch.tap();
  await capture('guide-en-trip');
  await dismiss();
  await page.locator('.tp-trips .tp-profile').tap();
  await visible('Русский').tap();
  await tab('Добавить');
  await page.context().setOffline(false);
  await sync();
  const download = page.waitForEvent('download');
  await visible('Экспорт данных (JSON)').click();
  const json = await readFile(await (await download).path(), 'utf8');
  assert.ok(!json.includes('Хочу видеть поездки за год'), 'feedback must stay out of wallet exports');
  const snapshot = JSON.parse(json);
  for (const key of ['trips', 'funds', 'fundEntries', 'transactions']) {
    assert.deepEqual(snapshot[key], [], 'guide leaked into local wallet data: ' + key);
  }
}
