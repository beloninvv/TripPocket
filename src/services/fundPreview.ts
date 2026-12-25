import type { FundEntryRow, FundRow } from '../db/types';
import { startOfMonth } from '../lib/date';

type Purchase = { entry: FundEntryRow; share: number | null };
type Period = { count: number; purchases: number; returned: number; own: number; pending: number };

// A blank or invalid amount needs a decision. A confirmed zero is different.
export function parsePersonalShare(input: string, total: number): number | null {
  const text = input.trim().replace(',', '.');
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) && value <= total ? value : null;
}

// A read-only simulation, never persisted or fed to sync. All amounts are
// in the selected fund's currency. A return must be explicitly classified.
export function previewFundPayments(
  fund: FundRow, entries: FundEntryRow[], personalReturns: ReadonlySet<string> = new Set(),
  shares: ReadonlyMap<string, number | null> = new Map()
) {
  const periods = new Map<number, Period>();
  const payments: Purchase[] = [];
  let own = 0;
  let pending = 0;
  let personal = 0;
  let external = 0;
  let returned = 0;
  let purchases = 0;
  let count = 0;
  for (const entry of entries) {
    if (entry.fund_id !== fund.id || entry.user_id !== fund.user_id) continue;
    if (entry.type === 'deposit') {
      if (entry.source === 'me') personal += entry.amount;
      else external += entry.amount;
      continue;
    }
    const month = startOfMonth(entry.spent_at);
    const period = periods.get(month) ?? { count: 0, purchases: 0, returned: 0, own: 0, pending: 0 };
    if (personalReturns.has(entry.id)) {
      returned += entry.amount;
      period.returned += entry.amount;
    } else {
      const suggested = entry.source === 'me' ? entry.amount
        : entry.source === 'my_parents' || entry.source === 'partner_parents' ? 0 : null;
      const value = shares.has(entry.id) ? shares.get(entry.id) : suggested;
      const share = value != null && Number.isFinite(value) && value >= 0 && value <= entry.amount
        ? value : null;
      payments.push({ entry, share });
      if (share == null) {
        pending++;
        period.pending++;
      } else {
        own += share;
        period.own += share;
      }
      count++;
      period.count++;
      purchases += entry.amount;
      period.purchases += entry.amount;
    }
    periods.set(month, period);
  }
  return {
    count, purchases, external, returned, payments, pending, personalSpending: pending ? null : own,
    personalProgress: personal - returned,
    balance: personal + external - returned - purchases,
    walletChange: returned - personal,
    periods: [...periods.entries()].sort(([a], [b]) => b - a),
  };
}
