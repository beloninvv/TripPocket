import assert from 'node:assert/strict';
import path from 'node:path';
import type { Page } from 'playwright-core';

/** Reuse the single offline purchase saved by checkDailyEntry. */
export async function checkJournalFilters(page: Page, artifacts: string) {
  const journal = page.locator('.tp-journal:visible');
  const button = (name: string) => journal.getByRole('button', { name, exact: true });
  const toggle = button('Фильтры журнала');
  const query = journal.getByRole('searchbox');
  const purchase = journal.locator('.journal-record').filter({ hasText: 'Кофе на вокзале' });
  const noMatches = journal.getByText('Ничего не найдено', { exact: true });
  const total = journal.locator('.journal-summary strong').first();
  const choose = async (name: string) => {
    await toggle.tap();
    await journal.locator('#journal-filters').getByRole('button', { name, exact: true }).tap();
    await toggle.tap();
    await button(`Снять фильтр «${name}»`).waitFor();
    assert.equal(await journal.getByRole('button', { name: /^Снять фильтр/ }).count(), 1);
    await journal.locator('.journal-summary[aria-busy=false]').waitFor();
  };

  await button('Поиск по журналу').tap();
  await query.fill('вокзале');
  await choose('Повседневные');
  await purchase.waitFor();
  await journal.getByText('По фильтру · 1', { exact: true }).waitFor();
  assert.match(await total.innerText(), /^15,50\s*₽$/);
  await page.screenshot({ path: path.join(artifacts, 'daily-journal-filters.png'), animations: 'disabled' });
  await button('Очистить поиск').tap();
  assert.equal(await query.inputValue(), '');
  await query.fill('чай');
  await button('Снять фильтр «Повседневные»').tap();
  await noMatches.waitFor();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false', 'no implicit expense filter left');
  assert.equal(await query.inputValue(), 'чай');

  await query.fill('вокзале');
  await purchase.waitFor();
  await choose('Доходы');
  await noMatches.waitFor();
  assert.equal(await purchase.count(), 0);
  await journal.getByText('По фильтру · 0', { exact: true }).waitFor();
  assert.match(await total.innerText(), /^0\s*₽$/);
  await button('Снять фильтр «Доходы»').tap();
  await purchase.waitFor();
  assert.equal(await query.inputValue(), 'вокзале');
  assert.match(await total.innerText(), /^15,50\s*₽$/);

  await choose('Расходы');
  await button('Предыдущий месяц').tap();
  await noMatches.waitFor();
  const month = button('Текущий месяц');
  const previous = await month.innerText();
  await button('Сбросить фильтры').tap();
  await journal.getByText('Записей нет', { exact: true }).waitFor();
  assert.equal(await month.innerText(), previous);
  assert.equal(await query.inputValue(), '');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  await button('Поиск по журналу').tap();
  await month.tap();
  await purchase.waitFor();
  await journal.getByText('Записей за месяц · 1', { exact: true }).waitFor();
}
