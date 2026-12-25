import { addMonths, daysInMonth, startOfDay, startOfMonth } from '../lib/date';
import type { TransactionWithCategory } from '../repositories/transactionsRepo';
import { computeMonthlyOverview, type CategoryStat, homeAmount } from './analytics';
import type { SpendingFilter } from './spendingReport';

export type DateRange = { from: number; through: number };

function nextDay(day: number) {
  const d = new Date(day);
  return d.setDate(d.getDate() + 1);
}

export function monthRanges(month: number, today: number): [DateRange, DateRange] {
  const from = startOfMonth(month);
  const previous = addMonths(from, -1);
  // Compare identical day numbers, even when one month ends earlier.
  const length = Math.min(daysInMonth(previous),
    from === startOfMonth(today) ? new Date(today).getDate() : daysInMonth(from));
  const end = (stamp: number) => new Date(stamp).setDate(length);
  return [{ from, through: end(from) }, { from: previous, through: end(previous) }];
}

function group(rows: TransactionWithCategory[], home: string, period: DateRange, filter: SpendingFilter) {
  const from = startOfDay(period.from);
  const to = nextDay(startOfDay(period.through));
  const purchases = rows.filter(tx => tx.type === 'expense' && tx.spent_at >= from && tx.spent_at < to
    && (!filter.skipTrips || tx.trip_id == null) && (!filter.sphere || tx.sphere_id === filter.sphere));
  return computeMonthlyOverview(startOfMonth(from), purchases, [], home);
}

export function compareSpending(rows: TransactionWithCategory[], home: string, filter: SpendingFilter,
  [a, b]: [DateRange, DateRange]) {
  const current = group(rows, home, a, filter);
  const previous = group(rows, home, b, filter);
  if (current.hasUnconverted || previous.hasUnconverted) return { status: 'missing' } as const;
  if (!previous.expenseCount || !current.expenseCount) return { status: 'empty' } as const;

  const pairs = new Map<string, { first?: CategoryStat; second?: CategoryStat }>();
  for (const second of previous.byCategory) pairs.set(second.categoryId, { second });
  for (const first of current.byCategory) {
    pairs.set(first.categoryId, { ...pairs.get(first.categoryId), first });
  }
  const changes = [...pairs.values()].map(({ first, second }) => ({
    category: (first ?? second)!,
    delta: (first?.total ?? 0) - (second?.total ?? 0),
    now: first?.count ?? 0, then: second?.count ?? 0,
    average: first?.avg, priorAverage: second?.avg,
  })).filter(item => Math.abs(item.delta) >= .005).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  return { status: 'ok', total: current.expense, prior: previous.expense, changes } as const;
}

// A simple pace estimate for the open month. Do not mix future entries into
// the estimate or silently extrapolate from a partial set of exchange rates.
export function monthProjection(rows: TransactionWithCategory[], home: string, today: number) {
  const elapsed = new Date(today).getDate();
  const length = daysInMonth(today);
  if (elapsed < 7 || elapsed === length) return null;
  let amount = 0;
  const active = new Set<number>();
  const from = startOfMonth(today);
  const to = addMonths(from, 1);
  for (const row of rows) {
    if (row.spent_at < from || row.spent_at >= to || row.type !== 'expense') continue;
    const value = homeAmount(row, home);
    if (value === null || startOfDay(row.spent_at) > today) return null;
    active.add(startOfDay(row.spent_at));
    amount += value;
  }
  return active.size >= 3 ? { estimated: amount * length / elapsed, elapsed, length } : null;
}

// Suggestions are unconfirmed, inferred only from repeated amounts and notes.
// No payment, reminder or scheduled transfer is created.
export function recurringCandidates(rows: TransactionWithCategory[], today: number) {
  const start = startOfMonth(today);
  const from = addMonths(start, -3);
  const groups = new Map<string, Map<number, TransactionWithCategory[]>>();
  for (const row of rows) {
    if (row.type !== 'expense' || row.spent_at < from || row.spent_at >= start || !row.note?.trim()) continue;
    const key = JSON.stringify([row.note.trim().toLowerCase(), row.category_id, row.amount, row.currency]);
    const months = groups.get(key) ?? new Map<number, TransactionWithCategory[]>();
    const month = startOfMonth(row.spent_at);
    const list = months.get(month) ?? [];
    list.push(row);
    months.set(month, list);
    groups.set(key, months);
  }
  const matches: TransactionWithCategory[] = [];
  for (const months of groups.values()) {
    if (months.size !== 3 || [...months.values()].some(list => list.length !== 1)) continue;
    const dates = [...months.values()].map(([row]) => new Date(row.spent_at).getDate());
    if (Math.max(...dates) - Math.min(...dates) <= 3) matches.push(months.get(addMonths(start, -1))![0]);
  }
  return matches;
}
