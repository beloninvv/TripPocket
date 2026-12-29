import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { Locator, Page } from 'playwright-core';
import type { FundEntryRow } from '../../src/db/types';
import type { BackupV2 } from '../../src/services/backupImport';
import { addMonths, startOfMonth } from '../../src/lib/date';
import { localDateInput } from '../../src/lib/localDateInput';
import { formatAmount } from '../../src/lib/currencies';
import { checkChartDrag, checkJournalSwipe } from './gestures';
import { checkSpendingRing } from './spending-ring';

const months = 36;
const perMonth = 200;

function syntheticWallet(now: number): BackupV2 {
  const local = { user_id: 'local', is_default: 0, icon: null };
  // Split the 199 expenses in the previous month without changing its total.
  const extra = [
    'Транспорт', 'Занятия по керамике', 'Кафе', 'Связь', 'Дом', 'Музыка',
    'Спорт', 'Здоровье', 'Книги', 'Одежда', 'Подарки', 'Питомцы',
  ].map((name, i) => ({
    ...local, sort_order: i + 2, id: 'custom-' + i, name, kind: 'expense' as const, sphere_id: 'sphere_daily',
  }));
  const previous = [70, 48, 35, 24, 14, 8].flatMap((count, i) =>
    Array<string>(count).fill(i ? extra[i - 1].id : 'groceries'));
  const time = (m: number, i: number) => {
    const d = new Date(addMonths(now, -m));
    d.setDate(i % 27 + 1);
    d.setHours(12, 0, i, 0);
    return d.getTime();
  };
  return {
    version: 2, homeCurrency: 'RUB', exportedAt: now, trips: [], rates: [],
    settings: [{ key: 'base_currency', value: 'RUB' }, { key: 'language', value: 'ru' }],
    spheres: [
      // Exactly on the monthly limit, well above the legacy daily limit.
      { ...local, sort_order: 0, id: 'sphere_daily', name: 'Будни', daily_limit: 2000, monthly_limit: 199000 },
      { ...local, sort_order: 1, id: 'sphere_major', name: 'Крупные', daily_limit: null, monthly_limit: 100 },
    ],
    categories: [
      { ...local, sort_order: 0, id: 'groceries', name: 'Продукты', kind: 'expense', sphere_id: 'sphere_daily' },
      { ...local, sort_order: 1, id: 'work', name: 'Работа', kind: 'income', sphere_id: null },
      ...extra,
    ],
    transactions: Array.from({ length: months * perMonth }, (_, id) => {
      const m = Math.floor(id / perMonth);
      const i = id % perMonth;
      const income = i === 0;
      const foreign = m === 3 && i === 1;
      let amount = income ? 300000 : 1000 + m;
      let categoryId = income ? 'work' : 'groceries';
      if (!income && m === 1) categoryId = previous[i - 1];
      if (!income && m === 3) {
        // One USD purchase equals all 198 smaller RUB purchases together.
        amount = foreign ? 198 : 100;
        if (!foreign) categoryId = extra[i % extra.length].id;
      }
      const spent_at = time(m, i);
      return {
        user_id: 'local', id: 'entry-' + id, spent_at, created_at: spent_at,
        type: income ? 'income' : 'expense', currency: foreign ? 'USD' : 'RUB', amount,
        amount_home: foreign ? amount * 100 : amount, rate_home: foreign ? 100 : 1,
        rate_used: null, amount_base: null, trip_id: null,
        category_id: categoryId, sphere_id: income ? null : 'sphere_daily',
        note: i === 1 ? 'Искомая покупка' : 'Запись ' + id, one_time: 0,
      };
    }),
    funds: [{ id: 'goal', user_id: 'local', name: 'Цель', currency: 'RUB',
      budget: 12000, goal: 10000, target_date: null, created_at: time(1, 0) }],
    fundEntries: [
      { id: 'deposit', user_id: 'local', fund_id: 'goal', type: 'deposit', source: 'me',
        amount: 5000, note: null, spent_at: time(0, 0), created_at: time(0, 0) },
      { id: 'extra', user_id: 'local', fund_id: 'goal', type: 'deposit', source: 'my_parents',
        amount: 2000, note: 'Старый взнос', spent_at: time(0, 2), created_at: time(0, 2) },
      { id: 'more', user_id: 'local', fund_id: 'goal', type: 'deposit', source: 'partner_parents',
        amount: 3000, note: 'Ещё один взнос', spent_at: time(0, 3), created_at: time(0, 3) },
      { id: 'purchase', user_id: 'local', fund_id: 'goal', type: 'expense', source: null,
        amount: 3000, personal_amount: 150, note: null, spent_at: time(0, 1), created_at: time(0, 1) },
    ],
  };
}

// A browser timestamp starts on the actual click. Stop after the frame with
// the expected amount, not after a timer or Playwright locator polling.
async function measure(page: Page, action: Locator, selector: string, value?: string) {
  const timer = await page.evaluateHandle(({ selector, value }) => ({
    frames: new Promise<number>((resolve, reject) => {
      window.addEventListener('click', async () => {
        const started = performance.now();
        let consecutive = 0;
        do {
          await new Promise(requestAnimationFrame);
          const el = document.querySelector<HTMLElement>(selector);
          const ready = el && el.getClientRects().length > 0 &&
            (value == null || (el.textContent ?? '').replace(/\s/g, '') === value.replace(/\s/g, ''));
          consecutive = ready ? consecutive + 1 : 0;
          if (consecutive === 2) return resolve(Math.round(performance.now() - started));
        } while (performance.now() - started < 15000);
        reject(new Error('Missing expected amount in ' + selector + ': ' + document.querySelector(selector)?.textContent));
      }, { capture: true, once: true });
    }),
  }), { selector, value });
  try {
    await action.click();
    return await timer.evaluate(t => t.frames);
  } finally { await timer.dispose(); }
}

export async function checkLongHistory(page: Page, approve: (page: Page) => Promise<void>, artifacts: string) {
  const now = Date.now();
  const data = syntheticWallet(now);
  const tab = (name: string) => page.getByRole('tab', { name, exact: true });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Настройки').click();
  await page.getByText('Синхронизировано', { exact: true }).waitFor({ timeout: 30000 });
  // Keep the measurements independent of upload throughput and the real-world network.
  await page.context().setOffline(true);
  const picker = page.waitForEvent('filechooser');
  await page.getByText('Импорт из бэкапа', { exact: true }).click();
  await (await picker).setFiles({
    name: 'generated.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)),
  });
  const begin = Date.now();
  await approve(page);
  await page.getByTestId('backup-import-status').filter({ hasText: /Импортировано|Imported/ }).waitFor({ timeout: 150000 });
  console.log('Synthetic wallet imported in ms:', Date.now() - begin, 'rows:', data.transactions.length);
  const current = formatAmount(199150, 'RUB');
  const previous = formatAmount(199199, 'RUB');
  const view = '[data-testid="report-total"]';
  const summary = '.journal-summary > div:first-child strong';
  const reportFirst = await measure(page, tab('Обзор'), view, current);
  assert.equal(await page.getByTestId('report-saved').innerText(), formatAmount(5000, 'RUB'));
  assert.equal(await page.getByTestId('report-income').innerText(), formatAmount(300000, 'RUB'));
  const journalFirst = await measure(page, tab('Журнал'), summary, current);
  const journalMs: number[] = [];
  const reportMs: number[] = [];
  for (const [tabName, target, samples] of [['Журнал', summary, journalMs], ['Обзор', view, reportMs]] as const) {
    if (tabName === 'Обзор') await tab(tabName).click();
    const root = page.locator(tabName === 'Обзор' ? '.report' : '.tp-journal');
    for (let i = 0; i < 3; i++) {
      samples.push(await measure(page, root.getByRole('button', { name: 'Предыдущий месяц' }), target, previous));
      samples.push(await measure(page, root.getByRole('button', { name: 'Текущий месяц' }), target, current));
    }
  }
  console.log('History timings (ms):', JSON.stringify({ reportFirst, journalFirst, reportMs, journalMs }));
  await checkChartDrag(page);
  assert.equal(await page.locator('.report-ring').count(), 0);
  await page.locator('.report-details').click();
  await checkSpendingRing(page, artifacts);
  await page.locator('.report-history').first().waitFor();
  assert.equal(await page.locator('.report-history').count(), 12);
  await page.locator('.report-history').first().click();
  await page.locator('.report-history[aria-pressed="true"]').filter({ hasText: formatAmount(199 * 1011, 'RUB') }).waitFor();
  await button('К обзору').click();
  await page.getByTestId('report-total').filter({ hasText: formatAmount(199 * 1011, 'RUB') }).waitFor();
  await button('Текущий месяц').click();
  await page.getByTestId('report-total').filter({ hasText: current }).waitFor();
  await page.locator('.report-details').click();
  const daily = page.locator('.report-line').filter({ hasText: 'Будни' }).filter({ hasText: 'лимит' });
  const major = page.locator('.report-line').filter({ hasText: 'Крупные' }).filter({ hasText: 'лимит' });
  await daily.first().waitFor();
  assert.equal(await daily.count(), 1);
  assert.equal(await daily.getByText('лимит превышен').count(), 0);
  assert.equal(await daily.locator('small').filter({ hasText: 'лимит' }).count(), 1);
  assert.equal(await daily.locator('small').filter({ hasText: 'лимит' }).innerText(), 'лимит · ' + formatAmount(199000, 'RUB'));
  assert.equal(await daily.locator('small').filter({ hasText: '/ день' }).count(), 1);
  assert.equal(await major.getByText('лимит превышен').count(), 1);
  await button('К обзору').click();
  await tab('Журнал').click();
  const list = page.locator('.journal-days');
  await list.waitFor();
  const records = list.locator('.journal-row');
  assert.ok(await records.count() < perMonth);
  await checkJournalSwipe(page);
  await button('Поиск по журналу').click();
  await page.locator('#journal-search input').fill('искомая');
  await page.locator('.journal-record-text').filter({ hasText: 'Искомая покупка' }).waitFor();
  assert.equal(await records.count(), 1);
  assert.equal(await page.locator(summary).innerText(), formatAmount(1000, 'RUB'));
  await page.locator('#journal-search input').fill('ПРОДУКТЫ');
  await page.locator(summary).filter({ hasText: formatAmount(199000, 'RUB') }).waitFor();
  await page.locator('#journal-search input').fill('');
  await page.locator('.journal-more').scrollIntoViewIfNeeded();
  await records.nth(80).waitFor();
  await page.locator('.journal-more').scrollIntoViewIfNeeded();
  await records.nth(perMonth + 1).waitFor();
  assert.equal(await records.count(), perMonth + 2);
  assert.equal(await page.locator(summary).innerText(), current);
  await page.locator('#journal-search input').fill('искомая');
  await records.nth(1).waitFor({ state: 'detached' });
  await button('Настройки').click();
  const download = page.waitForEvent('download');
  await page.getByText('Экспорт данных (JSON)', { exact: true }).click();
  const restored = JSON.parse(await readFile(await (await download).path(), 'utf8')) as BackupV2;
  assert.equal(restored.transactions.length, data.transactions.length);
  assert.equal(restored.fundEntries?.length, 4);
  for (const original of data.fundEntries!) {
    const saved: FundEntryRow | undefined = restored.fundEntries?.find(row => row.id === original.id);
    assert.ok(saved);
    assert.equal(saved.source, original.source);
    assert.equal(saved.personal_amount, original.personal_amount ?? null);
  }
  for (const original of data.spheres) {
    const found = restored.spheres.find(s => s.id === original.id)!;
    assert.equal(found.daily_limit, original.daily_limit);
    assert.equal(found.monthly_limit, original.monthly_limit);
  }
  await tab('Добавить').click();
  const entry = page.locator('.tp-entry');
  await entry.locator('.entry-amount input').fill('12,50');
  await entry.getByPlaceholder('На что потратил?').fill('Новая покупка');
  await entry.getByRole('button', { name: 'Продукты', exact: true }).click();
  // Place the saved purchase below two pages of more recent entries.
  await entry.locator('.entry-date').click();
  await entry.locator('.tp-date-input').fill(localDateInput(startOfMonth(now) + 60_000, true));
  await entry.locator('.entry-date-done').click();
  const saveMs = await measure(page, entry.locator('.entry-save'), '.entry-saved');
  console.log('New offline expense saved (ms):', saveMs);
  await entry.locator('.entry-saved').click();
  await page.locator(summary).filter({ hasText: formatAmount(199162.5, 'RUB') }).waitFor();
  const saved = list.locator('.journal-record:focus').filter({ hasText: 'Новая покупка' });
  await saved.waitFor();
  assert.ok(await records.count() > 2 * 80);
  assert.ok(await saved.evaluate(el => {
    const bounds = el.getBoundingClientRect();
    const journal = el.closest('.tp-journal')!.getBoundingClientRect();
    return bounds.top >= journal.top && bounds.bottom <= journal.bottom;
  }), 'saved row must be visible inside the scrolled journal');
  if (!await page.locator('#journal-search input').isVisible()) await button('Поиск по журналу').click();
  await page.locator('#journal-search input').fill('Новая покупка');
  await list.getByText('Новая покупка', { exact: true }).waitFor();
  assert.equal(await list.getByText('Новая покупка', { exact: true }).count(), 1);
  // Only this extra purchase crosses the monthly limit of the same sphere.
  await tab('Обзор').click();
  await page.getByTestId('report-total').filter({ hasText: formatAmount(199162.5, 'RUB') }).waitFor();
  await page.locator('.report-details').click();
  await daily.getByText('лимит превышен', { exact: true }).waitFor();
  assert.equal(await major.getByText('лимит превышен').count(), 1);
  await button('К обзору').click();
  await checkLegacyFund(page);
  assert.equal(startOfMonth(Date.now()), startOfMonth(now), 'Rerun if the test crossed into a new month');
  console.log('Checked 36 months, limits, original backup fields, journal totals, search, pagination, fund share and savings.');
}

async function checkLegacyFund(page: Page) {
  const fund = page.locator('.fund-detail');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const save = page.getByText('Сохранить', { exact: true }).filter({ visible: true });
  const amount = page.locator('input[placeholder="0"]:visible');
  const rub = (n: number) => formatAmount(n, 'RUB');
  await page.getByRole('tab', { name: 'Копилки' }).click();
  await page.locator('.fund-card').click();
  await fund.locator('.fd-balance').filter({ hasText: rub(7000) }).waitFor();
  assert.equal(await fund.locator('.fd-goal [role=progressbar]').getAttribute('aria-valuenow'), '50');
  await fund.locator('.fd-options summary').click();
  await button('Настроить копилку').click();
  await page.getByText('Полный бюджет', { exact: true }).waitFor();
  assert.equal(await page.getByPlaceholder('200000', { exact: true }).inputValue(), '12000');
  await button('Отмена').click();
  await fund.locator('.fd-entry').filter({ hasText: 'Старый взнос' }).click();
  await page.getByText('Старое пополнение · Мои родители').waitFor();
  assert.equal(await button('Родители невесты').count(), 0);
  await save.click();
  await fund.locator('.fd-entry').filter({ hasText: 'Старый взнос' }).filter({ hasText: 'Мои родители' }).waitFor();
  await fund.locator('.fd-entry').filter({ hasText: 'Моя часть: 150 ₽' }).click();
  const share = page.getByRole('textbox', { name: 'Моя часть · RUB', exact: true });
  await share.waitFor();
  assert.equal(await share.inputValue(), '150');
  await share.fill('3001');
  await page.getByText('Укажите сумму от 0 до полной стоимости покупки.').waitFor();
  await share.fill('200');
  await save.click();
  await fund.locator('.fd-entry').filter({ hasText: 'Моя часть: 200 ₽' }).waitFor();
  // Even a previously shared fund must only offer personal operations now.
  await fund.locator('.fd-actions').getByText('Отложить').click();
  await amount.fill('100');
  await page.getByText('Остаток и ваши накопления вырастут на 100 ₽. Расходов не будет.').waitFor();
  assert.equal(await button('Мои родители').count(), 0);
  assert.equal(await button('Родители невесты').count(), 0);
  await save.click();
  await fund.locator('.fd-balance').filter({ hasText: rub(7100) }).waitFor();
  await fund.locator('.fd-actions').getByText('Потратить').click();
  await amount.fill('50');
  await page.getByText('В журнале появится расход на 50 ₽. Он уменьшит остаток копилки.').waitFor();
  assert.equal(await share.count(), 0);
  await save.click();
  await fund.locator('.fd-balance').filter({ hasText: rub(7050) }).waitFor();
  assert.equal(await fund.locator('.fd-goal [role=progressbar]').getAttribute('aria-valuenow'), '51');
  await fund.locator('.fd-back').click();
  await page.locator('.fund-card').waitFor();
  await page.getByRole('tab', { name: 'Обзор' }).click();
  await page.getByTestId('report-total').filter({ hasText: rub(199262.5) }).waitFor();
  assert.equal(await page.getByTestId('report-saved').innerText(), rub(5100));
}
