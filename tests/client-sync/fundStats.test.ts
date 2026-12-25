import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { FundEntryRow, FundRow } from '../../src/db/types';
import type { TransactionWithCategory } from '../../src/repositories/transactionsRepo';
import { computeFundStats, computeMonthlyHistory, computeMonthlyOverview, savedByMonth } from '../../src/services/analytics';
import { startOfMonth } from '../../src/lib/date';

const date = new Date(2026, 11, 5).getTime();
const fund: FundRow = { id: 'fund', user_id: 'owner', name: 'Fund', currency: 'RUB', budget: 10000,
  goal: 5000, target_date: null, created_at: date };
const entry: FundEntryRow = { id: 'deposit', user_id: 'owner', fund_id: fund.id, type: 'deposit', amount: 4000,
  source: 'me', note: null, spent_at: date, created_at: date };

it('separates purchases and returns while retaining full contributions and net personal progress', () => {
  const rows: FundEntryRow[] = [entry,
    { ...entry, id: 'parents', source: 'my_parents', amount: 6000 },
    { ...entry, id: 'purchase', type: 'expense', amount: 3000, source: null, personal_amount: 1200 },
    { ...entry, id: 'return', type: 'expense', amount: 500, is_return: 1 },
    { ...entry, id: 'unknown', type: 'expense', amount: 1000, source: null },
    { ...entry, id: 'other-fund', fund_id: 'other', amount: 99999 },
    { ...entry, id: 'other-owner', user_id: 'other', amount: 99999 }];
  const before = structuredClone(rows);
  const stats = computeFundStats(fund, rows);
  assert.equal(stats.deposited, 10000);
  assert.equal(stats.spent, 4000);
  assert.equal(stats.returned, 500);
  assert.equal(stats.balance, 5500);
  assert.equal(stats.own, 3500);
  assert.equal(stats.goalLeft, 1500);
  assert.equal(stats.personalSpent, 1200);
  assert.equal(stats.unresolvedCount, 1);
  assert.deepEqual(stats.bySource.find(row => row.source === 'me'), { source: 'me', deposited: 4000, spent: 0, returned: 500 });
  assert.deepEqual(rows, before);
});

it('keeps contributions as progress without a goal and treats explicit zero as resolved', () => {
  const stats = computeFundStats({ ...fund, goal: null }, [entry,
    { ...entry, type: 'expense', id: 'zero', amount: 1000, source: null, personal_amount: 0 }]);
  assert.equal(stats.own, 4000);
  assert.equal(stats.goalLeft, null);
  assert.equal(stats.balance, 3000);
  assert.equal(stats.unresolvedCount, 0);
});

it('calculates savings rates from signed net savings, independent of expenses', () => {
  const tx: TransactionWithCategory = { id: 'income', user_id: 'owner', type: 'income', amount: 10000,
    currency: 'RUB', amount_home: 10000, rate_home: 1, amount_base: null, rate_used: null,
    category_id: 'income', category_name: 'Income', category_icon: null, category_is_default: 0,
    sphere_id: null, sphere_name: null, trip_id: null, note: null, one_time: 0, spent_at: date, created_at: date };
  const rows = [tx, { ...tx, id: 'expense', type: 'expense' as const, amount: 2000, amount_home: 2000 }];
  const saved = savedByMonth([{ amount: 4000, spent_at: date }, { amount: -500, spent_at: date }]);
  const month = startOfMonth(date);
  const overview = computeMonthlyOverview(month, rows, [], 'RUB', saved.get(month));
  assert.equal(overview.saved, 3500);
  assert.equal(overview.savingsRate, .35);
  const history = computeMonthlyHistory(rows, 'RUB', saved);
  assert.equal(history[0].saved, 3500);
  assert.equal(history[0].savingsRate, .35);
  assert.equal(computeMonthlyOverview(month, [], [], 'RUB', 500).savingsRate, null);
  assert.equal(computeMonthlyOverview(month, rows, [], 'RUB', -500).savingsRate, -.05);
});
