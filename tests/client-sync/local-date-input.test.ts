import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { dayCount } from '../../src/lib/date';
import { earliestLocalDateInput, localDateInput, parseLocalDateInput } from '../../src/lib/localDateInput';
import { computeFundStats, computeTripStats } from '../../src/services/analytics';

// Scope timezone changes to this test process and reset them even on failure.
function inZone(zone: string, run: () => void) {
  const previous = process.env.TZ;
  try {
    process.env.TZ = zone;
    run();
  } finally {
    if (previous == null) delete process.env.TZ;
    else process.env.TZ = previous;
  }
}

describe('local calendar fields', () => {
  for (const zone of ['Europe/Moscow', 'America/New_York', 'UTC', 'Asia/Kathmandu']) {
    it('uses the local day and minute and respects the sync epoch in ' + zone, () => inZone(zone, () => {
      const withTime = new Date(2024, 1, 29, 23, 59).getTime();
      const day = new Date(2024, 1, 29).getTime();
      assert.equal(localDateInput(withTime, true), '2024-02-29T23:59');
      assert.equal(parseLocalDateInput('2024-02-29T23:59', true), withTime);
      assert.equal(parseLocalDateInput('2024-02-29T23:59:00.000', true), withTime);
      assert.equal(localDateInput(withTime, false), '2024-02-29');
      assert.equal(parseLocalDateInput('2024-02-29', false), day);
      assert.equal(parseLocalDateInput(earliestLocalDateInput(true), true), 0);
      assert.equal(parseLocalDateInput(localDateInput(-60000, true), true), null);
      const firstDay = parseLocalDateInput(earliestLocalDateInput(false), false);
      assert.ok(firstDay != null && firstDay >= 0);
      const previous = new Date(firstDay);
      previous.setDate(previous.getDate() - 1);
      assert.equal(parseLocalDateInput(localDateInput(previous.getTime(), false), false), null);
    }));
  }

  it('rejects invalid dates and times, UTC notation and partial inputs', () => {
    for (const date of ['2025-02-29', '2026-02-30', '1968-12-30', '2026-13-01', '2026-2-2', '']) {
      assert.equal(parseLocalDateInput(date, false), null, date);
      assert.equal(parseLocalDateInput(date + 'T12:30', true), null, date);
    }
    for (const time of ['24:00', '10:60', '12:30Z', '05:40:01', '12:30-05:00', '']) {
      assert.equal(parseLocalDateInput('2026-12-31T' + time, true), null, time);
    }
  });

  it('never rolls a skipped hour forward into a different purchase time', () => inZone('America/New_York', () => {
    assert.equal(parseLocalDateInput('2026-03-08T02:30', true), null);
    for (const text of ['2026-03-08T01:59', '2026-03-08T03:00', '2026-11-01T01:15']) {
      const value = parseLocalDateInput(text, true);
      assert.ok(value != null);
      assert.equal(localDateInput(value, true), text);
    }
  }));

  it('counts calendar days inclusively even across 23- and 25-hour days', () => inZone('America/New_York', () => {
    const begin = new Date(2025, 2, 8, 23, 55).getTime();
    const end = new Date(2025, 2, 10, 0, 5).getTime();
    assert.equal(dayCount(begin, end), 3);
    assert.equal(dayCount(end, begin), 1);
    assert.equal(dayCount(begin, begin), 1);
    assert.equal(dayCount(new Date(2025, 10, 1).getTime(), new Date(2025, 10, 3).getTime()), 3);
    const shared = { id: 'demo', user_id: 'test', name: 'Demo', budget: 300, created_at: begin };
    const trip = computeTripStats({ ...shared, base_currency: 'RUB', start_date: begin, end_date: end }, []);
    assert.equal(trip.days, 3);
    const fund = computeFundStats({ ...shared, currency: 'RUB', target_date: end, goal: 300 }, [], begin);
    assert.equal(fund.daysLeft, 3);
    assert.equal(fund.balance, 0);
  }));
});
