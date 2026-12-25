export type UsagePlatform = 'ios' | 'android' | 'other';
export type UsageKind = 'income' | 'expense' | 'trip_expense' | 'fund_expense'
  | 'fund_other' | 'fund_deposit' | 'fund_return' | 'create_fund' | 'create_trip'
  | 'tab_add' | 'tab_journal' | 'tab_overview' | 'tab_trips' | 'tab_funds' | 'profile';
export type UsageEvent = {
  delivery: string; day: string; kind: UsageKind; platform: UsagePlatform; lag: number | null;
};

export function usagePlatform(agent: string): UsagePlatform {
  if (/iPhone|iPod|iPad/i.test(agent)) return 'ios';
  if (/Android/i.test(agent)) return 'android';
  return 'other';
}

// Never derive an event name from an arbitrary route, link, wallet ID or title.
export function screenKind(path: string): UsageKind | null {
  switch (path) {
    case '/': return 'tab_add';
    case '/expenses': return 'tab_journal';
    case '/analytics': return 'tab_overview';
    case '/funds': return 'tab_funds';
    case '/trips': return 'tab_trips';
    case '/settings': return 'profile';
    default: return null;
  }
}

// The device computes the interval when the action begins, even if the
// request is delivered days later. Never send the actual time of an event.
export function usageLag(kind: UsageKind, now: number, registeredAt: number | null) {
  if (!registeredAt || !['income', 'expense', 'trip_expense', 'fund_expense'].includes(kind)) return null;
  const elapsed = now - registeredAt;
  if (elapsed < 0) return null;
  if (elapsed < 300_000) return 0;
  if (elapsed < 3_600_000) return 1;
  if (elapsed < 86_400_000) return 2;
  if (elapsed < 604_800_000) return 3;
  return 4;
}
