import { actions, isManual, kinds, platforms, tabs, type Kind, type Platform } from './events.js';

type DayEvents = { day: string; kind: Kind; platform: Platform; lag: number | null; n: number };

export type Activity = {
  days: string[];
  previously_active: boolean;
  // Legacy activity-only samples have no known count or registration.
  measured_since?: string;
  registration?: string | null;
  matured?: boolean;
  events?: DayEvents[];
};

function average(total: number, days: number, unknown: number) {
  return days && !unknown ? total / days : null;
}

function totals(rows: { entries: number; active: number; participants: number; unknown: number }[]) {
  const sums = rows.reduce((acc, day) => ({
    entries: acc.entries + day.entries, active: acc.active + day.active,
    participants: acc.participants + day.participants, unknown: acc.unknown + day.unknown,
  }), { entries: 0, active: 0, participants: 0, unknown: 0 });
  return { ...sums, perActive: average(sums.entries, sums.active, sums.unknown),
    perParticipant: average(sums.entries, sums.participants, sums.unknown) };
}

/** Internal per-account summaries enter here. Only counters and fixed codes
 * leave the function. Registration is observable only for first-login
 * cohorts inside the 90-day data window, never after a fresh enrollment. */
export function buildUsage(rows: Activity[], calendar: string[], start: string, today: string) {
  const days = new Map(calendar.map(date => [date, { date, entries: 0, active: 0, participants: 0, unknown: 0 }]));
  const features = new Map(kinds.map(kind => [kind, { kind, accounts: 0, hits: 0 }]));
  const devices = new Map(platforms.map(platform => [platform, { platform, accounts: 0, active: 0, entries: 0 }]));
  const onboarding = { registered: 0, pending: 0, matured: 0, unknown: 0, inTime: 0, late: 0, noEntry: 0,
    firstExpense: [0, 0, 0, 0, 0], expenseUnknown: 0, noExpense: 0 };
  const inactive = { total: 0, firstDayOnly: 0, repeated: 0, unknown: 0 };
  const cutoff = new Date(Date.parse(calendar[0]!) - 86_400_000).toISOString().slice(0, 10);
  let funds = 0;
  let trips = 0;

  for (const row of rows) {
    const active = new Set(row.days);
    // Today is still open. No entry today AND none on the preceding 30
    // complete Moscow dates. A last entry exactly 30 dates ago is too recent.
    if ((row.previously_active || active.size) && [...active].every(day => day < cutoff)) {
      inactive.total++;
      if (row.previously_active && !active.size) inactive.unknown++;
      else if (row.previously_active || active.size > 1) inactive.repeated++;
      else inactive.firstDayOnly++;
    }

    if (!row.measured_since) continue;
    const visited = new Set<Kind>();
    const seenOn = new Set<Platform>();
    const activeOn = new Set<Platform>();
    const counted = new Set<string>();
    let manualLag = Infinity;
    let expenseLag = Infinity;
    let hasExpense = false;
    let unknownLag = false;
    let unknownExpenseLag = false;
    for (const e of row.events ?? []) {
      if (!features.has(e.kind) || !devices.has(e.platform) ||
          !Number.isSafeInteger(e.n) || e.n <= 0 ||
          (e.lag !== null && (!Number.isInteger(e.lag) || e.lag < 0 || e.lag > 4 || !isManual(e.kind)))) {
        throw new RangeError('Invalid usage aggregate');
      }
      if (e.day < start || e.day > today || e.day < row.measured_since) throw new RangeError('Usage outside window');
      const manual = isManual(e.kind);
      if (manual) {
        if (!active.has(e.day)) throw new RangeError('Missing manual day');
        counted.add(e.day);
        if (e.lag === null) unknownLag = true;
        else manualLag = Math.min(manualLag, e.lag);
        if (e.kind !== 'income') {
          hasExpense = true;
          if (e.lag === null) unknownExpenseLag = true;
          else expenseLag = Math.min(expenseLag, e.lag);
        }
      }
      const day = days.get(e.day);
      if (!day) continue;
      features.get(e.kind)!.hits += e.n;
      visited.add(e.kind);
      seenOn.add(e.platform);
      if (manual) {
        activeOn.add(e.platform);
        devices.get(e.platform)!.entries += e.n;
        day.entries += e.n;
      }
    }

    // One account can use multiple platforms, never multiple times on one
    // platform. Tab visits alone do not constitute feature adoption.
    for (const kind of visited) features.get(kind)!.accounts++;
    for (const platform of seenOn) devices.get(platform)!.accounts++;
    for (const platform of activeOn) devices.get(platform)!.active++;
    if ([...visited].some(kind => kind === 'create_fund' || kind.startsWith('fund_'))) funds++;
    if (visited.has('create_trip') || visited.has('trip_expense')) trips++;

    const incomplete = [...active].some(day => day >= row.measured_since! && !counted.has(day));
    for (const d of days.values()) {
      if (d.date < row.measured_since) continue;
      d.participants++;
      if (active.has(d.date)) {
        d.active++;
        if (!counted.has(d.date)) d.unknown++;
      }
    }

    if (!row.registration || row.registration < start || row.registration > today) continue;
    onboarding.registered++;
    if (incomplete || unknownExpenseLag) onboarding.expenseUnknown++;
    else if (!hasExpense) onboarding.noExpense++;
    else onboarding.firstExpense[expenseLag]!++;

    if (!row.matured) {
      onboarding.pending++;
    } else {
      onboarding.matured++;
      if (manualLag < 4) onboarding.inTime++;
      else if (incomplete || unknownLag || row.previously_active) onboarding.unknown++;
      else if (manualLag === 4) onboarding.late++;
      else onboarding.noEntry++;
    }
  }

  return {
    onboarding, inactive, funds, trips,
    entries: totals([...days.values()]),
    daily: [...days.values()].map(d => ({ date: d.date, ...totals([d]) })),
    tabs: tabs.map(kind => features.get(kind)!).sort((a, b) => b.hits - a.hits),
    actions: actions.map(kind => features.get(kind)!).sort((a, b) => b.hits - a.hits),
    platforms: [...devices.values()],
  };
}
