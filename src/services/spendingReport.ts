import type { SphereRow } from '../db/types';
import { addMonths, daysInMonth, endOfMonth, startOfDay, startOfMonth } from '../lib/date';
import type { TransactionWithCategory } from '../repositories/transactionsRepo';
import { computeMonthlyOverview, homeAmount, type CategoryStat } from './analytics';

export type Period = 30 | 7 | 1 | 'month';
export type SpendingFilter = { sphere: string | null; skipTrips: boolean };

function shiftDay(day: number, offset: number) {
  const d = new Date(day);
  return d.setDate(d.getDate() + offset);
}

// Both windows use local calendar dates, including on 23/25-hour days.
function spendingWindow(period: Period, anchor: number) {
  const calendar = period === 'month';
  const from = calendar ? startOfMonth(anchor) : shiftDay(startOfDay(anchor), 1 - period);
  const days = calendar ? daysInMonth(from) : period;
  const to = calendar ? addMonths(from, 1) : shiftDay(from, days);
  const before = calendar ? from : shiftDay(from, -days);
  return { calendar, from, to, days, before };
}

/**
 * Inclusive SQLite bounds. Keep the two adjacent months and both rolling
 * windows together so switching the common tabs doesn't re-read the database.
 * The detailed calendar also needs arbitrary comparisons and recurring rows.
 */
export function overviewRange(period: Period, month: number, today: number, detailed: boolean) {
  if (period === 'month' && detailed) return undefined;
  const previous = addMonths(today, -1);
  const end = endOfMonth(today);
  if (period === 'month' && (month < previous || month > end)) {
    return { from: startOfMonth(month), to: endOfMonth(month) };
  }
  return { from: Math.min(previous, spendingWindow(30, today).before), to: end };
}

export function spendingReport(
  rows: TransactionWithCategory[], spheres: SphereRow[], home: string,
  period: Period, anchor: number, filter: SpendingFilter
) {
  const { calendar, from, to, days, before } = spendingWindow(period, anchor);
  const current: TransactionWithCategory[] = [];
  const previous: TransactionWithCategory[] = [];
  for (const tx of rows) {
    if (tx.spent_at < before || tx.spent_at >= to || tx.type !== 'expense') continue;
    if (filter.skipTrips && tx.trip_id !== null) continue;
    if (filter.sphere !== null && tx.sphere_id !== filter.sphere) continue;
    (tx.spent_at >= from ? current : previous).push(tx);
  }

  // Reuse currency conversion and grouping. Calendar limits and savings apply
  // only to the separate, unfiltered monthly statement.
  const aggregate = computeMonthlyOverview(startOfMonth(from), current, spheres, home);
  const prior = calendar ? null : computeMonthlyOverview(startOfMonth(before), previous, spheres, home);
  const comparable = prior && !aggregate.hasUnconverted && !prior.hasUnconverted && prior.expense > 0;
  const percent = comparable ? Math.round((aggregate.expense / prior.expense - 1) * 100) : null;
  const totals = new Map(aggregate.byDay.map(d => [d.day, d.total]));
  const series = Array.from({ length: days }, (_, i) => {
    const day = shiftDay(from, i);
    return { day, total: totals.get(day) ?? 0 };
  });
  const activeDays = new Set<number>();
  let biggest: { row: TransactionWithCategory; value: number } | null = null;
  for (const row of current) {
    activeDays.add(startOfDay(row.spent_at));
    const value = homeAmount(row, home);
    if (value !== null && (!biggest || value > biggest.value)) biggest = { row, value };
  }
  const changes = new Map<string, { category: CategoryStat; amount: number }>();
  if (comparable) {
    for (const category of prior.byCategory) {
      changes.set(category.categoryId, { category, amount: -category.total });
    }
    for (const category of aggregate.byCategory) {
      const amount = (changes.get(category.categoryId)?.amount ?? 0) + category.total;
      changes.set(category.categoryId, { category, amount });
    }
  }
  return {
    current, series, before, from, to, percent,
    biggest: aggregate.hasUnconverted ? null : biggest,
    freeDays: days - activeDays.size,
    changes: [...changes.values()].filter(c => Math.abs(c.amount) >= 0.005)
      .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)).slice(0, 3),
    total: aggregate.expense, count: aggregate.expenseCount,
    missing: aggregate.hasUnconverted, missingBefore: prior?.hasUnconverted,
    average: aggregate.expense / (calendar ? aggregate.daysElapsed : days),
    categories: aggregate.byCategory, weekdays: aggregate.byWeekday,
    spheres: aggregate.bySphere.filter(s => s.total > 0).sort((a, b) => b.total - a.total),
  };
}
