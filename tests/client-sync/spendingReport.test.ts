import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { TransactionWithCategory } from '../../src/repositories/transactionsRepo';
import { compareSpending, monthProjection, monthRanges, recurringCandidates } from '../../src/services/spendingInsights';
import { overviewRange, spendingReport, type Period } from '../../src/services/spendingReport';
import { addMonths, endOfMonth, startOfMonth } from '../../src/lib/date';
import { currencySymbol, formatAmount } from '../../src/lib/currencies';

const day = (n: number) => new Date(2026, 2, n).getTime();
function tx(date: number, amount: number, extra: Partial<TransactionWithCategory> = {}): TransactionWithCategory {
  return {
    id: 'one', type: 'expense', currency: 'RUB', amount, amount_home: null, amount_base: null,
    user_id: 'a', created_at: 0, rate_home: null, rate_used: null, category_id: 'food',
    category_icon: null, category_name: 'food', category_is_default: 1, sphere_name: 'home',
    sphere_id: 'home', note: null, one_time: 0, spent_at: date, trip_id: null, ...extra,
  };
}
const report = (rows: TransactionWithCategory[], period: Period = 7, anchor = day(10)) =>
  spendingReport(rows, [], 'RUB', period, anchor, { skipTrips: false, sphere: null });

describe('spending windows', () => {
  it('keeps the previous month and both rolling windows without reading older history', () => {
    for (const today of [day(1), day(31), new Date(2024, 1, 29).getTime(), new Date(2026, 10, 4).getTime()]) {
      const month = startOfMonth(today);
      const range = overviewRange('month', month, today, false)!;
      assert.equal(range.to, endOfMonth(today));
      assert.ok(range.from >= addMonths(month, -2));
      assert.deepEqual(range, overviewRange('month', addMonths(month, -1), today, false));
      for (const period of ['month', 30, 7, 1] as const) {
        const { from, to, before } = report([], period, today);
        const rows = [before - 1, before, from - 1, from, to - 1, to]
          .map((ts, i) => tx(ts, i + 1));
        const inRange = rows.filter(r => r.spent_at >= range.from && r.spent_at <= range.to);
        assert.deepEqual(report(inRange, period, today), report(rows, period, today));
        if (period !== 'month') {
          assert.deepEqual(overviewRange(period, addMonths(month, -8), today, true), range);
        }
      }
    }
  });
  it('loads one older month through its last millisecond and full history for details', () => {
    const feb = new Date(2024, 1, 1).getTime();
    assert.deepEqual(overviewRange('month', feb, day(10), false),
      { from: feb, to: new Date(2024, 2, 1).getTime() - 1 });
    assert.equal(overviewRange('month', feb, day(10), true), undefined);
  });
  it('retains the original currency display for fractions, negatives and custom codes', () => {
    for (const value of [0, -0.003, -1234, 0.01, 1.1, 29.995, -15.099, 1_234_567.8]) {
      const rounded = Math.round(value * 100) / 100;
      const old = rounded.toLocaleString('ru-RU', {
        minimumFractionDigits: rounded % 1 ? 2 : 0, maximumFractionDigits: 2,
      });
      for (const code of ['RUB', 'EUR', 'AAA']) {
        assert.equal(formatAmount(value, code), old + ' ' + currencySymbol(code));
      }
    }
  });
  it('uses adjacent local calendar windows across a month and DST boundary', () => {
    const result = report([tx(day(-3), 2), tx(day(-4), 500), tx(day(3), 2),
      tx(day(4), 5), tx(day(11) - 1, 3), tx(day(11), 9), tx(day(5), 99, { type: 'income' })]);
    assert.deepEqual(result.series.map(d => d.day), [4,5,6,7,8,9,10].map(day));
    assert.deepEqual(result.series.map(d => d.total), [5,0,0,0,0,0,3]);
    assert.equal(result.percent, 100);
    assert.equal(result.average, 8 / 7);
    assert.equal(result.freeDays, 5);
    assert.equal(result.biggest?.value, 5);
  });
  it('compares today with yesterday, including categories that disappeared', () => {
    const r = report([tx(day(9), 8, { category_id: 'taxi' }), tx(day(10), 6)], 1);
    assert.equal(r.percent, -25);
    assert.deepEqual(r.changes.map(c => c.amount), [-8, 6]);
    assert.equal(report([tx(day(10), 6)], 1).percent, null);
  });
  it('uses saved home amounts and suppresses incomplete comparisons in either window', () => {
    const missing = { currency: 'USD' };
    const rows = [tx(day(3), 90), tx(day(10), 1, { ...missing, amount_home: 100, amount_base: 88 })];
    for (const date of [3, 10]) {
      const r = report([...rows, tx(day(date), 500, missing)]);
      assert.equal(r.total, 100);
      assert.equal(r.count, 1);
      assert.equal(r.percent, null);
      assert.equal(r.biggest?.value, date === 10 ? undefined : 100);
      assert.deepEqual(r.changes, []);
    }
  });
  it('filters both periods equally, keeping ordinary purchases in a travel sphere', () => {
    const rows = [1, 10].flatMap(n => [tx(day(n), n), tx(day(n), 100, { trip_id: 't' }),
      tx(day(n), 100, { sphere_id: 'other' })]);
    const r = spendingReport(rows, [], 'RUB', 7, day(10), { skipTrips: true, sphere: 'home' });
    assert.equal(r.total, 10);
    assert.equal(r.percent, 900);
    assert.equal(rows.length, 6);
  });
  it('separates rolling 30 days from the full leap-year calendar month', () => {
    const feb = new Date(2024, 1, 29).getTime();
    const rows = [tx(new Date(2024, 0, 31).getTime(), 1), tx(feb, 5)];
    assert.equal(report(rows, 30, feb).total, 6);
    const m = report(rows, 'month', feb);
    assert.equal(m.series.length, 29);
    assert.equal(m.total, 5);
    assert.equal(m.percent, null);
  });
});

describe('calendar insights', () => {
  const periods = monthRanges(day(1), day(10));
  const all = { sphere: null, skipTrips: false };
  it('matches elapsed days and clips both ranges at the end of the shorter month', () => {
    assert.equal(periods[0].through, day(10));
    assert.equal(periods[1].through, new Date(2026, 1, 10).getTime());
    const [march, feb] = monthRanges(day(1), day(31));
    assert.equal(march.through, day(28));
    assert.equal(feb.through, day(0));
  });
  it('identifies changes in ticket size and frequency with the same filters on both windows', () => {
    const rows = [tx(day(1), 2), tx(day(11) - 1, 5), tx(periods[1].from, 3), tx(day(11), 900),
      tx(day(1), 800, { trip_id: 'a' }), tx(periods[1].from, 20, { sphere_id: 'another' })];
    const result = compareSpending(rows, 'RUB', { sphere: 'home', skipTrips: true }, periods);
    assert.equal(result.status, 'ok');
    assert.equal(result.changes[0].now, 2);
    assert.equal(result.changes[0].then, 1);
    assert.equal(result.changes[0].delta, 4);
    assert.equal(result.changes[0].average, 3.5);
    assert.equal(result.changes[0].priorAverage, 3);
    assert.equal(compareSpending([], 'RUB', all, periods).status, 'empty');
    assert.equal(compareSpending([...rows, tx(day(2), 5, { currency: 'USD' })], 'RUB', all, periods).status, 'missing');
  });
  it('forecasts only after a week, with sufficient activity, known rates and no future rows', () => {
    const rows = [tx(day(1), 5), tx(day(3), 15), tx(day(6), 10)];
    assert.equal(monthProjection(rows, 'RUB', day(10))?.estimated, 93);
    assert.equal(monthProjection(rows, 'RUB', day(6)), null);
    assert.equal(monthProjection(rows.slice(1), 'RUB', day(10)), null);
    assert.equal(monthProjection([...rows, tx(day(15), 100)], 'RUB', day(10)), null);
    assert.equal(monthProjection([...rows, tx(day(1), 1, { currency: 'EUR' })], 'RUB', day(10)), null);
    assert.equal(monthProjection(rows, 'RUB', day(31)), null);
  });
  it('suggests a potential recurrence only for one matching purchase in each prior month', () => {
    const items = [-1, 0, 1].map(m => tx(new Date(2026, m, 13).getTime(), 5, { note: ' Music ' }));
    assert.equal(recurringCandidates(items, day(10)).length, 1);
    assert.equal(recurringCandidates([...items, items[1]], day(10)).length, 0);
    for (const mismatch of [{ note: '' }, { amount: 6 }, { currency: 'EUR' },
      { spent_at: new Date(2026, 1, 21).getTime() }]) {
      assert.equal(recurringCandidates([...items.slice(0, 2), { ...items[2], ...mismatch }], day(10)).length, 0);
    }
  });
});
