import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildMetricsReport, renderMetricsHtml } from '../../src/metrics/report.js';

const today = '2024-03-01';
const ago = (n: number) => new Date(Date.UTC(2024, 2, 1 - n)).toISOString().slice(0, 10);
const account = (ages: number[], previously_active = false) => ({ days: ages.map(ago), previously_active });

describe('participants account activity', () => {
  it('counts unique accounts in inclusive calendar windows, including leap day and the year boundary', () => {
    const report = buildMetricsReport([
      account([0, 0]), account([1]), account([6]), account([7]), account([29]),
      account([30]), account([89]), account([]), account([0, 6, 6, 7, 30]),
    ], today);
    assert.equal(report.participants, 9);
    assert.equal(report.activated, 8);
    assert.equal(report.repeated, 1);
    assert.deepEqual([report.dau, report.wau, report.mau], [2, 4, 6]);
    assert.equal(report.start, '2023-12-03');
    assert.equal(report.trend.length, 30);
    assert.deepEqual(report.trend[0], { date: '2024-02-01', active: 1 });
    assert.deepEqual(report.trend[28], { date: '2024-02-29', active: 1 });
    assert.deepEqual(report.trend[29], { date: today, active: 2 });
    assert.equal(report.trend[23]?.active, 2);
    assert.equal(report.trend[22]?.active, 2);
    assert.equal(report.trend[21]?.active, 0);
    assert.deepEqual(report.frequency.map(bin => bin.accounts), [5, 3, 1, 0, 0, 0, 0, 0]);
  });

  it('bins all consenting accounts, even if they had no activity in the seven days', () => {
    const accounts = Array.from({ length: 8 }, (_, days) => account(Array.from({ length: days }, (_, i) => i)));
    const report = buildMetricsReport(accounts, today);
    assert.deepEqual(report.frequency, accounts.map((_, days) => ({ days, accounts: 1 })));
    assert.equal(report.wau, 7);
    assert.equal(report.repeated, 6);
  });

  it('uses the earliest distinct day, exact offsets and independently matured denominators', () => {
    const report = buildMetricsReport([
      account([1, 31, 24, 30, 30]), // All three targets reached.
      account([30, 28, 22, 0]), // D2 and D8 do not count as D1 and D7.
      account([7, 0]), account([6, 5]), account([1, 0]), account([0]), account([]),
      account([31, 30, 24, 1], true), // Unknown first date, excluded even with exact-looking repeats.
    ], today);
    assert.deepEqual(report.retention, [
      { day: 1, returned: 3, eligible: 5, dueToday: 1 },
      { day: 7, returned: 2, eligible: 3, dueToday: 1 },
      { day: 30, returned: 2, eligible: 2, dueToday: 1 },
    ]);
  });

  it('distinguishes known repeat activity from unobservable pre-window history', () => {
    const report = buildMetricsReport([
      account([], true), account([0], true), account([89, 15], true), account([0, 0]), account([]),
    ], today);
    assert.equal(report.previouslyActive, 3);
    assert.equal(report.priorOnly, 1);
    assert.equal(report.activated, 4);
    assert.equal(report.repeated, 2);
    assert.equal(report.dau, 2);
    assert.ok(report.retention.every(item => item.eligible === 0));
    const text = renderMetricsHtml(report);
    assert.match(text, /4 из 5/);
    assert.match(text, /2 из 5/);
    assert.match(text, /2 из 4/);
  });

  it('rejects malformed, impossible and out-of-window dates without silently changing the cohort', () => {
    for (const day of ['2024-02-30', '2023-02-29', '2024-2-2', '2024-02-27T23:59:59Z', ago(-1), ago(90)]) {
      assert.throws(() => buildMetricsReport([{ days: [day], previously_active: false }], today), RangeError);
    }
    assert.throws(() => buildMetricsReport([], '2024-03-01</title><script>1</script>'), RangeError);
    assert.throws(() => buildMetricsReport([{ days: [], previously_active: null as never }], today), TypeError);
  });
});

describe('private HTML report', () => {
  it('distinguishes an empty sample, no eligible accounts and an observed zero', () => {
    const empty = renderMetricsHtml(buildMetricsReport([], today));
    assert.match(empty, /Пока нет участников/);
    const text = empty.split('<body>')[1]!.replace(/<[^>]+>/g, '');
    assert.doesNotMatch(text, /NaN|Infinity|0 из 0|\d\s*%/);
    const inactive = renderMetricsHtml(buildMetricsReport([account([])], today));
    assert.match(inactive, /0 из 1/);
    assert.match(inactive, />0\s*%<\/strong>/);
    assert.match(inactive, /Нет данных/);
    assert.doesNotMatch(inactive, /0 из 0/);
  });

  it('emits only aggregates, without IDs, account fields, executable code or remote assets', () => {
    const row = { ...account([60, 30]), email: 'private@example.test', ownerId: 'private-key', amount: 987654321 };
    const report = buildMetricsReport([row], today);
    const html = renderMetricsHtml(report);
    assert.doesNotMatch(JSON.stringify(report) + html, /private@example|private-key|987654321|2024-01-01/);
    assert.doesNotMatch(html, /<script|<iframe|<link|\b(?:src|href)=|url\(|@import/i);
    assert.match(html, /default-src 'none'/);
    assert.match(html, /Сегодняшний день ещё не завершён/);
    assert.match(html, /prefers-color-scheme:dark/);
    assert.match(html, /@media print/);
  });

  it('rejects forged strings in the report object before they can become markup', () => {
    const report = buildMetricsReport([account([0])], today);
    const markup = '"><img src=x onerror=alert(1)>';
    assert.throws(() => renderMetricsHtml({ ...report, today: markup }), RangeError);
    assert.throws(() => renderMetricsHtml({ ...report, dau: markup as never }), RangeError);
    report.trend[1]!.active = markup as never;
    assert.throws(() => renderMetricsHtml(report), RangeError);
  });
});

describe('pilot funnel, daily denominators and feature adoption', () => {
  type Sample = Parameters<typeof buildMetricsReport>[0][number];
  type Usage = NonNullable<Sample['events']>[number];
  const action = (kind: Usage['kind'], age = 0, n = 1, lag: number | null = null,
    platform: Usage['platform'] = 'ios'): Usage => ({ kind, day: ago(age), n, lag, platform });
  function member(age: number, days: number[], events: Usage[], matured = age > 7): Sample {
    return { ...account(days), measured_since: ago(age), registration: ago(age), matured, events };
  }

  it('uses the exact seven-day timer, distinguishes late starts, income and the first actual expense', () => {
    const { onboarding: f } = buildMetricsReport([
      member(7, [], [], false),                   // same date, fewer than 168 hours
      member(7, [], [], true),                    // exactly 168 hours
      member(10, [2], [action('expense', 2, 1, 4)]),
      member(8, [2], [action('income', 2, 1, 3)]),
      member(8, [8, 1], [action('income', 8, 1, 0), action('fund_expense', 1, 1, 4)]),
      member(1, [1, 0], [action('trip_expense', 0, 1, 3), action('expense', 1, 3, 0)]),
      member(10, [9], [action('expense', 9, 1, null)]), // insufficient device clock information
      { ...member(60, [0], [action('expense')]), registration: null }, // existing user
    ], today).usage;
    assert.deepEqual(f, { registered: 7, pending: 2, matured: 5, inTime: 2, noEntry: 1, late: 1, unknown: 1,
      firstExpense: [1, 0, 0, 0, 2], noExpense: 3, expenseUnknown: 1 });
  });

  it('uses 30 completed dates without entries, excluding never-active participants and returns today', () => {
    const { usage } = buildMetricsReport([
      account([]), account([0, 31]), account([30]), account([31]), account([32, 80]),
      account([], true), account([31], true),
    ], today);
    assert.deepEqual(usage.inactive, { total: 4, firstDayOnly: 1, repeated: 2, unknown: 1 });
  });

  it('divides total entries by active account-days and all observed account-days without pre-registration zeros', () => {
    const usage = buildMetricsReport([
      member(45, [0, 1, 30], [action('income', 0, 3, 4), action('expense', 1, 2, 4), action('expense', 30, 8, 4)]),
      member(1, [0], [action('fund_expense', 0, 1, 3), action('fund_other', 0, 8)]),
      member(0, [], [action('tab_trips'), action('tab_funds'), action('fund_return')]),
    ], today).usage;
    assert.deepEqual(usage.entries, { entries: 6, active: 3, participants: 33, unknown: 0,
      perActive: 2, perParticipant: 6 / 33 });
    assert.deepEqual(usage.daily.at(-1), { date: today, entries: 4, active: 2, participants: 3, unknown: 0,
      perActive: 2, perParticipant: 4 / 3 });
    assert.equal(usage.daily.at(-3)?.perParticipant, 0);
    assert.equal(usage.daily.at(-3)?.perActive, null);
    assert.equal(usage.trips, 0);
    assert.equal(usage.funds, 2);
    assert.equal(usage.actions.find(r => r.kind === 'create_fund')?.hits, 0);
  });

  it('de-duplicates accounts across platforms and keeps views, transfers and other shares out of DAU', () => {
    const r = buildMetricsReport([
      member(20, [0], [action('expense', 0, 2, 4), action('trip_expense', 0, 1, 4, 'android'),
        action('tab_journal', 0, 2), action('tab_journal', 1, 3, null, 'android')]),
      member(1, [], [action('fund_deposit'), action('fund_other'), action('tab_funds'), action('create_fund')]),
    ], today);
    assert.equal(r.dau, 1);
    assert.deepEqual(r.usage.tabs[0], { kind: 'tab_journal', hits: 5, accounts: 1 });
    assert.deepEqual(r.usage.platforms, [
      { platform: 'ios', accounts: 2, active: 1, entries: 2 },
      { platform: 'android', accounts: 1, active: 1, entries: 1 },
      { platform: 'other', accounts: 0, active: 0, entries: 0 },
    ]);
    assert.equal(r.usage.trips, 1);
    assert.equal(r.usage.funds, 1);
  });

  it('keeps missing legacy counts unknown, rejects unsafe input and omits source identifiers in HTML', () => {
    const legacy = { ...member(12, [0], []), proprietary: 'private-marker', email: 'private@example.test' };
    const r = buildMetricsReport([legacy], today);
    assert.equal(r.dau, 1);
    assert.equal(r.usage.entries.unknown, 1);
    assert.equal(r.usage.entries.perActive, null);
    assert.equal(r.usage.entries.perParticipant, null);
    const html = renderMetricsHtml(r);
    assert.doesNotMatch(JSON.stringify(r) + html, /private-marker|private@example|Дали согласие|<script/);
    assert.match(html, /Среднее недоступно/);
    const bad = { ...action('expense'), kind: '<script>' as never };
    assert.throws(() => buildMetricsReport([member(2, [0], [bad])], today), RangeError);
    assert.throws(() => buildMetricsReport([member(2, [], [action('income')])], today), RangeError);
    assert.throws(() => buildMetricsReport([member(2, [], [action('profile', 3)])], today), RangeError);
    r.usage.tabs[0]!.kind = '<script>' as never;
    assert.throws(() => renderMetricsHtml(r), RangeError);
  });
});
