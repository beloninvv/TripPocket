export { renderMetricsHtml } from './report-html.js';

type Activity = { days: string[]; previously_active: boolean };

const DAY = 86_400_000;
const iso = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);

// The database has already assigned Moscow calendar dates. UTC is used only
// to count whole dates, independently of the machine running the report.
function ordinal(value: string) {
  const day = Date.parse(value + 'T00:00:00Z') / DAY;
  if (!Number.isInteger(day) || iso(day) !== value) throw new RangeError('Invalid metrics date');
  return day;
}

/** One row for every consenting account, including those without a recorded day. */
export function buildMetricsReport(rows: Activity[], today: string) {
  const end = ordinal(today);
  const trend = Array.from({ length: 30 }, (_, i) => ({ date: iso(end - 29 + i), active: 0 }));
  const frequency = Array.from({ length: 8 }, (_, days) => ({ days, accounts: 0 }));
  const retention = [1, 7, 30].map(day => ({ day, returned: 0, eligible: 0, dueToday: 0 }));
  let activated = 0;
  let repeated = 0;
  let previouslyActive = 0;
  let priorOnly = 0;
  let mau = 0;
  let wau = 0;

  for (const row of rows) {
    if (typeof row.previously_active !== 'boolean') throw new TypeError('Invalid metrics activity flag');
    const days = new Set(row.days.map(ordinal));
    let week = 0;
    let month = false;
    for (const day of days) {
      const age = end - day;
      if (age < 0 || age > 89) throw new RangeError('Metrics date outside the 90-day window');
      if (age < 7) week++;
      if (age < 30) {
        month = true;
        trend[29 - age]!.active++;
      }
    }
    frequency[week]!.accounts++;
    if (week > 0) wau++;
    if (month) mau++;
    if (row.previously_active || days.size) activated++;
    if (days.size >= 2 || (row.previously_active && days.size > 0)) repeated++;
    if (row.previously_active) {
      previouslyActive++;
      if (!days.size) priorOnly++;
      continue; // The earliest retained day cannot stand in for the first day.
    }
    if (!days.size) continue;
    const first = Math.min(...days);
    for (const interval of retention) {
      const target = first + interval.day;
      if (target > end) continue;
      interval.eligible++;
      if (target === end) interval.dueToday++;
      if (days.has(target)) interval.returned++;
    }
  }

  return {
    today, start: iso(end - 89), consented: rows.length, activated, repeated, previouslyActive, priorOnly,
    dau: trend[29]!.active, wau, mau, trend, frequency, retention,
  };
}
