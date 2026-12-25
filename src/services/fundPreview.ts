import type { FundEntryRow, FundRow } from '../db/types';
import { startOfMonth } from '../lib/date';

// A read-only simulation, never persisted or fed to sync. All amounts are
// in the selected fund's currency. A return must be explicitly classified.
export function previewFundPayments(
  fund: FundRow, entries: FundEntryRow[], personalReturns: ReadonlySet<string> = new Set()
) {
  const periods = new Map<number, { count: number; purchases: number; returned: number }>();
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
    const period = periods.get(month) ?? { count: 0, purchases: 0, returned: 0 };
    if (personalReturns.has(entry.id)) {
      returned += entry.amount;
      period.returned += entry.amount;
    } else {
      count++;
      period.count++;
      purchases += entry.amount;
      period.purchases += entry.amount;
    }
    periods.set(month, period);
  }
  return {
    count, purchases, external, returned, personalProgress: personal - returned,
    balance: personal + external - returned - purchases,
    walletChange: returned - personal,
    periods: [...periods.entries()].sort(([a], [b]) => b - a),
  };
}
