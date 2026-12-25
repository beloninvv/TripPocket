import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { TransactionWithCategory } from '../../src/repositories/transactionsRepo';
import { spendingReport, type Period } from '../../src/services/spendingReport';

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
