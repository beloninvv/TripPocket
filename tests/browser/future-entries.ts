import assert from 'node:assert/strict';
import path from 'node:path';
import type { Locator, Page } from 'playwright-core';

/** Continue the daily scenario in the same wallet, across a local year boundary. */
export async function checkFutureEntries(page: Page, artifacts: string) {
  const tab = (name: string) => page.getByRole('tab', { name, exact: true }).tap();
  const journal = page.locator('.tp-journal:visible');
  const report = page.locator('.report:visible');
  const form = page.locator('.tp-entry:visible');
  const next = (screen: Locator) => screen.getByRole('button', { name: 'Следующий месяц' });
  const reset = (screen: Locator) => screen.getByRole('button', { name: 'Текущий месяц' });
  const [year, month] = await page.evaluate(() => [new Date().getFullYear(), new Date().getMonth()]);
  const nextYear = String(year + 1);
  const income = 'Январская зарплата';
  const expense = 'Январская покупка';
  const entry = (note: string) => journal.locator('.journal-record').filter({ hasText: note });
  const dec = new Date(year + '-12-29T15:00:00-05:00');
  await page.getByText('Синхронизация завершена', { exact: true }).waitFor({ state: 'hidden' });
  await page.clock.setFixedTime(dec);
  await page.context().setOffline(true);
  await tab('Журнал');
  await reset(journal).tap();
  await journal.locator('.journal-summary[aria-busy=false]').waitFor();
  assert.ok(await next(journal).isDisabled(), 'no entry beyond the current year yet');
  await journal.locator('[aria-controls="journal-filters"]').tap();
  await journal.locator('#journal-filters').getByRole('button', { name: 'Повседневные', exact: true }).tap();
  assert.equal(await journal.locator('[aria-controls="journal-filters"]').getAttribute('aria-pressed'), 'true');
  await journal.locator('[aria-controls="journal-search"]').tap();
  await journal.locator('input[type=search]').fill('не подходит ни одна запись');

  async function save(type: 'Доход' | 'Расход' | 'Копилка', note: string, amount: string, when: string, receiptText: RegExp) {
    await tab('Добавить');
    await form.getByText(type === 'Доход' ? type : 'Расход', { exact: true }).tap();
    if (type === 'Копилка') {
      await form.locator('.entry-payment select').selectOption({ label: 'На билеты · RUB' });
    }
    await form.locator('.entry-amount input').fill(amount);
    if (type !== 'Копилка') {
      await form.getByText(type === 'Доход' ? 'Зарплата' : 'Еда', { exact: true }).tap();
    }
    await form.getByPlaceholder(type === 'Доход' ? 'Откуда доход?' : 'На что потратил?').fill(note);
    await form.locator('.entry-date').tap();
    await form.locator('.tp-date-input').fill(when);
    await form.locator('.entry-date-done').tap();
    const saveButton = form.locator('.entry-save');
    assert.ok(await saveButton.isEnabled());
    await saveButton.tap();
    const receipt = form.locator('.entry-saved');
    await receipt.waitFor();
    const label = await receipt.innerText();
    if (type === 'Доход') {
      await page.screenshot({ path: path.join(artifacts, 'future-saved.png'), animations: 'disabled' });
    }
    await receipt.tap();
    await journal.locator('.journal-summary[aria-busy=false]').waitFor();
    await entry(note).waitFor({ timeout: 5000 });
    await journal.locator('.journal-record:focus').filter({ hasText: note }).waitFor();
    assert.match(label, receiptText);
    const monthName = when.slice(5, 7) === '03' ? 'мар' : 'янв';
    assert.match(await reset(journal).innerText(), new RegExp(monthName + '.*' + nextYear, 'i'));
    assert.equal(await journal.locator('.journal-reset, #journal-search, #journal-filters').count(), 0);
    assert.ok(await next(journal).isDisabled(), 'stop at the last populated month');
    assert.equal(await entry(note).count(), 1);
    return page.evaluate(value => new Date(value).getTime(), when);
  }

  async function removeEntry(note: string) {
    await entry(note).press('ArrowLeft');
    const confirm = page.waitForEvent('dialog').then(async dialog => {
      await dialog.accept();
      assert.equal(dialog.type(), 'confirm');
    });
    const remove = journal.locator('.journal-row').filter({ hasText: note }).locator('.journal-delete:enabled');
    await Promise.all([confirm, remove.tap()]);
    await entry(note).waitFor({ state: 'detached' });
  }

  const january = new RegExp('Записано за январь.*' + nextYear, 'i');
  const salaryAt = await save('Доход', income, '7811', nextYear + '-01-01T00:01', january);
  await page.screenshot({ path: path.join(artifacts, 'future-journal.png'), animations: 'disabled' });
  await reset(journal).tap();
  await journal.locator('.journal-summary[aria-busy=false]').waitFor();
  assert.equal(await entry(income).count(), 0);
  await next(journal).tap();
  await entry(income).waitFor();

  await tab('Обзор');
  await report.getByTestId('report-income').filter({ hasText: /^0\s*₽/ }).waitFor();
  await next(report).tap();
  await report.getByTestId('report-income').filter({ hasText: /7\s*811\s*₽/ }).waitFor();
  assert.ok(await next(report).isDisabled());
  assert.match(await report.getByTestId('report-total').innerText(), /^0\s*₽/);
  await report.locator('.report-details').tap();
  const salaryRow = report.locator('.report-line').filter({ hasText: 'Зарплата' })
    .filter({ hasText: /7\s*811\s*₽/ });
  await salaryRow.waitFor();
  assert.equal(await report.getByText(/Проверьте даты/).count(), 0, 'a valid future month is not an invalid date range');
  await reset(report).tap();
  await salaryRow.waitFor({ state: 'hidden' });
  await next(report).tap();
  await salaryRow.waitFor();
  await report.locator('.report-heading button').tap();
  await reset(report).tap();

  const purchaseAt = await save('Расход', expense, '246', nextYear + '-01-03T10:27', january);
  await entry(income).waitFor();
  await tab('Обзор');
  await next(report).tap();
  await report.getByTestId('report-total').filter({ hasText: /^246\s*₽/ }).waitFor();
  await page.screenshot({ path: path.join(artifacts, 'future-report.png'), animations: 'disabled' });

  // Reach March through an empty February. Removing March should bring both
  // screens back to the last remaining month, even on an already mounted tab.
  const ticket = 'Билет из копилки';
  await save('Копилка', ticket, '12', nextYear + '-03-01T10:27', new RegExp('март.*' + nextYear, 'i'));
  await tab('Обзор');
  await next(report).tap();
  await report.getByTestId('report-total').filter({ hasText: /^0\s*₽/ }).waitFor();
  await next(report).tap();
  await report.getByTestId('report-total').filter({ hasText: /^12\s*₽/ }).waitFor();
  assert.ok(await next(report).isDisabled());
  await tab('Журнал');
  await removeEntry(ticket);
  await entry(income).waitFor({ timeout: 5000 });
  assert.ok(await next(journal).isDisabled());
  await tab('Обзор');
  await report.getByTestId('report-total').filter({ hasText: /^246\s*₽/ }).waitFor();
  assert.ok(await next(report).isDisabled());
  await reset(report).tap();
  const periods = report.locator('.report-tabs button');
  // The earlier coffee purchase was made on day 1 of the actual month.
  for (const index of [0, 1, 2, 3]) {
    await periods.nth(index).tap();
    const expected = month === 11 && index < 2 ? /^15,50\s*₽/ : /^0\s*₽/;
    await report.getByTestId('report-total').filter({ hasText: expected }).waitFor();
    await report.getByTestId('report-income').filter({ hasText: /^0\s*₽/ }).waitFor();
  }
  await periods.first().tap();

  await tab('Журнал');
  await reset(journal).tap();
  await page.clock.setFixedTime(new Date(nextYear + '-01-04T12:00:00-05:00'));
  await tab('Добавить');
  await tab('Журнал');
  await entry(income).waitFor();
  await entry(expense).waitFor();
  assert.equal(await journal.locator('.journal-record').count(), 2);
  await tab('Обзор');
  await report.getByTestId('report-total').filter({ hasText: /^246\s*₽/ }).waitFor();
  await report.getByTestId('report-income').filter({ hasText: /7\s*811\s*₽/ }).waitFor();
  const tomorrow = 'Покупка на завтра';
  await save('Расход', tomorrow, '14', nextYear + '-01-05T13:45', /Записано на 5 января/i);
  await tab('Обзор');
  await report.getByTestId('report-total').filter({ hasText: /^260\s*₽/ }).waitFor();
  for (const index of [1, 2, 3]) {
    await periods.nth(index).tap();
    const expected = index === 3 ? /^0\s*₽/ : /^246\s*₽/;
    await report.getByTestId('report-total').filter({ hasText: expected }).waitFor();
    const expectedIncome = index === 3 ? /^0\s*₽/ : /7\s*811\s*₽/;
    await report.getByTestId('report-income').filter({ hasText: expectedIncome }).waitFor();
  }
  // Resume on the chosen calendar day, before the time entered for the purchase.
  await page.clock.setFixedTime(new Date(nextYear + '-01-05T07:00:00-05:00'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await report.getByTestId('report-total').filter({ hasText: /^14\s*₽/ }).waitFor();
  for (const index of [2, 1, 0]) {
    await periods.nth(index).tap();
    await report.getByTestId('report-total').filter({ hasText: /^260\s*₽/ }).waitFor();
  }
  await tab('Журнал');
  await removeEntry(tomorrow);
  await page.clock.setFixedTime(new Date());
  await page.context().setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await journal.locator('.tp-profile').tap();
  await page.getByText('Синхронизировать', { exact: true }).click();
  await page.getByText('Синхронизировано', { exact: true }).waitFor({ timeout: 60_000 });
  return { salaryAt, purchaseAt };
}
