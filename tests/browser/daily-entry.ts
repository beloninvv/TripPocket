import assert from 'node:assert/strict';
import path from 'node:path';
import type { Locator, Page } from 'playwright-core';
import { drag } from './gestures';
import { checkJournalFilters } from './journal-filters';

async function invalidDate(field: Locator, save: Locator, value: string) {
  await field.fill(value);
  assert.equal(await field.inputValue(), value, 'do not silently substitute another local time');
  assert.equal(await field.getAttribute('aria-invalid'), 'true');
  assert.ok(await save.isDisabled(), 'a previous date must not leak into a new save');
}

/** Real UI, disposable account. The browser uses a zone with a skipped hour. */
export async function checkDailyEntry(page: Page, artifacts: string) {
  const tab = (name: string) => page.getByRole('tab', { name, exact: true }).tap();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const form = page.locator('.tp-entry');
  const amount = form.locator('.entry-amount input');
  const save = form.locator('.entry-save');
  const date = form.locator('.entry-date');
  const field = form.locator('.tp-date-input');
  const done = form.locator('.entry-date-done');
  const sync = async () => {
    // Both the previous tab and the entry tab have a profile button during navigation.
    await form.getByRole('button', { name: 'Настройки', exact: true }).tap();
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/sync/pull') && r.ok()),
      page.getByText('Синхронизировать', { exact: true }).click(),
    ]);
    await page.getByText('Синхронизировано', { exact: true }).waitFor({ timeout: 60_000 });
  };
  await sync();
  await tab('Добавить');
  await page.context().setOffline(true);
  await form.getByText('Еда', { exact: true }).tap();
  await amount.fill('25');
  // Dispatch a paste event with a private payload. Never touch the user's clipboard.
  const pasteAccepted = await amount.evaluate((input, value) => {
    const data = new DataTransfer();
    data.setData('text/plain', value);
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: data });
    return input.dispatchEvent(paste);
  }, '12\r\n34');
  assert.equal(pasteAccepted, false, 'a one-line input would combine the two pasted numbers');
  assert.equal(await amount.inputValue(), '25');
  assert.ok(await save.isDisabled(), 'the previous value must not be submitted by mistake');
  await form.locator('#entry-amount-error').waitFor();
  for (const expression of ['1(2+)', '10+()2', '45 60', '9'.repeat(35), '10/0']) {
    await amount.fill(expression);
    assert.ok(await save.isDisabled(), expression);
  }
  await amount.press('Enter');
  await form.locator('#entry-amount-error').waitFor();
  await amount.tap();
  await amount.fill('12,5');
  await form.locator('.entry-calculator').tap();
  const plus = form.getByRole('button', { name: '+', exact: true });
  await plus.tap();
  assert.equal(await amount.evaluate(input => document.activeElement === input), true);
  await page.keyboard.insertText('3');
  await amount.evaluate((input: HTMLInputElement) => input.setSelectionRange(4, 5));
  await form.getByRole('button', { name: '−', exact: true }).tap();
  assert.equal(await amount.inputValue(), '12,5-3');
  await form.locator('.entry-math button').last().tap();
  await plus.tap();
  assert.equal(await amount.inputValue(), '12,5+3');
  await amount.press('Enter');
  assert.match(await form.locator('.entry-preview').innerText(), /= 15,50\s*₽/);
  assert.equal(await form.locator('.entry-saved').count(), 0);
  assert.ok(await save.isEnabled());
  const lastYear = await page.evaluate(() => new Date().getFullYear() - 1);
  await date.tap();
  await field.fill(lastYear + '-12-31T23:59');
  await done.tap();
  assert.ok((await date.innerText()).includes('31.12.' + String(lastYear).slice(-2)));
  await date.tap();
  await field.fill('2024-02-29T23:59');
  await done.tap();
  assert.match(await date.innerText(), /29\.02\.24/);
  await date.tap();
  assert.equal(await field.inputValue(), '2024-02-29T23:59');
  await invalidDate(field, save, '1969-12-30T12:15');
  await invalidDate(field, save, '2026-03-08T02:30');
  await form.locator('.entry-calendar [role=alert]').waitFor();
  await page.screenshot({ path: path.join(artifacts, 'daily-invalid-time.png'), animations: 'disabled' });
  assert.equal(await done.innerText(), 'Отмена');
  await done.tap();
  await date.tap();
  assert.equal(await field.inputValue(), '2024-02-29T23:59');
  await invalidDate(field, save, '');
  await form.locator('.entry-days button').last().tap();
  assert.match(await date.innerText(), /Вчера/);
  await date.tap();
  await form.locator('.entry-days button').first().tap();
  assert.match(await date.innerText(), /Сегодня/);
  const day = await page.evaluate(() => {
    const now = new Date();
    return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-01';
  });
  await date.tap();
  await field.fill(day + 'T10:27');
  await done.tap();
  await form.getByPlaceholder('На что потратил?').fill('Кофе на вокзале');
  await save.tap();
  await form.locator('.entry-saved').waitFor();
  console.log('Daily: keyboard and calendar passed, purchase saved offline');

  await tab('Журнал');
  const row = page.locator('.tp-journal:visible .journal-row').filter({
    has: page.getByText('Кофе на вокзале', { exact: true }),
  });
  const item = row.locator('.journal-record');
  const action = row.locator('.journal-delete');
  await item.waitFor();
  await checkJournalFilters(page, artifacts);
  // At a 390px viewport, 18% of the row is ~63px, between the 38px threshold and 84px limit.
  await drag(page, item, .8, .62);
  await row.locator('.journal-delete:enabled').waitFor();
  // The delete button is stationary. Wait for the record covering it to finish sliding.
  await item.evaluate(async record => {
    await Promise.all(record.getAnimations().map(animation => animation.finished));
  });
  const dismissed = page.waitForEvent('dialog').then(async dialog => {
    await dialog.dismiss();
    assert.equal(dialog.type(), 'confirm');
    assert.equal(dialog.message(), 'Удалить эту запись?');
  });
  await Promise.all([dismissed, action.tap()]);
  await action.waitFor({ state: 'hidden' });
  await item.waitFor();
  assert.equal(await row.count(), 1);
  assert.ok(await action.isDisabled());
  await item.press('ArrowLeft');
  await row.locator('.journal-delete:enabled').waitFor();
  // Headless tabs do not consistently change document.hidden on bringToFront.
  await page.evaluate(() => {
    const original = Object.getOwnPropertyDescriptor(document, 'hidden');
    try {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    } finally {
      if (original) Object.defineProperty(document, 'hidden', original);
      else Reflect.deleteProperty(document, 'hidden');
      document.dispatchEvent(new Event('visibilitychange'));
    }
  });
  await row.locator('.journal-delete:disabled').waitFor({ state: 'attached' });
  assert.equal(await action.getAttribute('aria-hidden'), 'true');
  await action.waitFor({ state: 'hidden' });
  assert.equal(await row.count(), 1);
  await drag(page, item, .8, .42);
  await row.locator('.journal-delete:enabled').waitFor();
  await tab('Обзор');
  const report = page.locator('.report-chart-card');
  await report.locator('.report-bars button').first().tap();
  await report.locator('.report-entries').getByText(/Кофе на вокзале/).waitFor();
  assert.match(await report.locator('.report-entries').innerText(), /10:27/);
  await tab('Журнал');
  await item.waitFor();
  assert.ok(await action.isDisabled(), 'returning to the journal should close the delete action');
  await item.tap();
  const edit = page.locator('.tp-edit-entry');
  const editTime = edit.locator('.tp-date-input');
  const editSave = edit.getByRole('button', { name: 'Сохранить', exact: true });
  await editTime.waitFor();
  assert.equal(await editTime.inputValue(), day + 'T10:27');
  await invalidDate(editTime, editSave, '1969-12-30T12:15');
  await editTime.fill(day + 'T18:45');
  assert.ok(await editSave.isEnabled());
  await editSave.tap();
  await item.waitFor();
  console.log('Daily: swipe, cancelled deletion, chart and edit passed');

  await tab('Поездки');
  await button('Новая поездка').tap();
  await page.getByPlaceholder('Например, Аргентина 2026').fill('Отпуск');
  const tripDates = page.locator('.trip-form-dates input');
  const create = button('Создать');
  await invalidDate(tripDates.first(), create, '1969-12-30');
  await invalidDate(tripDates.last(), create, '1969-12-31');
  await tripDates.first().fill('2026-03-07');
  assert.ok(await create.isDisabled(), 'fixing one date must not override a second invalid date');
  await tripDates.last().fill('2026-03-09');
  assert.ok(await create.isEnabled());
  const tripBudget = page.locator('.trip-form-budget input');
  await tripBudget.fill('45 60');
  await tripBudget.blur();
  await page.locator('.trip-form-budget').getByRole('alert').waitFor();
  assert.ok(await create.isDisabled(), 'an invalid budget must not silently become empty');
  await tripBudget.fill('1234,56');
  await create.tap();
  await page.locator('.tp-trip-overview').waitFor();

  await tab('Копилки');
  await button('Новая копилка').tap();
  await page.getByPlaceholder('Например, ремонт').fill('На билеты');
  const confirm = button('Сохранить');
  const dateInput = page.locator('.tp-date-input:visible');
  await invalidDate(dateInput, confirm, '1969-12-30');
  await dateInput.fill('');
  assert.ok(await confirm.isEnabled(), 'an optional date may be cleared');
  const goal = page.getByPlaceholder('100000', { exact: true });
  assert.equal(await page.getByText('Полный бюджет', { exact: true }).count(), 0);
  for (const value of ['10+()2', '1(2+)']) {
    await goal.fill(value);
    await goal.blur();
    assert.equal(await goal.getAttribute('aria-invalid'), 'true');
    assert.ok(await confirm.isDisabled(), 'an invalid goal must not silently become empty');
  }
  await goal.fill('2 000,50');
  assert.ok(await confirm.isEnabled());
  await goal.fill('1500+10');
  await confirm.tap();
  await page.locator('.fund-card').tap();
  await page.getByText('Отложить', { exact: true }).filter({ visible: true }).tap();
  await page.locator('input[placeholder="0"]:visible').fill('50');
  await invalidDate(dateInput, confirm, '2026-03-08T02:30');
  await dateInput.fill('2026-03-08T03:01');
  await confirm.tap();
  await page.locator('.fd-entry').waitFor();
  await page.locator('.fd-back').tap();
  await page.locator('.tp-funds .fund-card').waitFor();
  await tab('Добавить');
  await form.locator('.entry-amount input').waitFor();
  console.log('Daily: trip, savings goal and deposit passed offline');
  await page.context().setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await sync();
  return page.evaluate(day => ({
    spentAt: new Date(day + 'T18:45').getTime(),
    tripStart: new Date(2026, 2, 7).getTime(),
    tripEnd: new Date(2026, 2, 9).getTime(),
    depositedAt: new Date(2026, 2, 8, 3, 1).getTime(),
  }), day);
}
