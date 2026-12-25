import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildMetricsReport, renderMetricsHtml } from '../../src/metrics/report.js';

const today = '2024-03-01';
const ago = (n: number) => new Date(Date.UTC(2024, 2, 1 - n)).toISOString().slice(0, 10);
const account = (ages: number[], previously_active = false) => ({ days: ages.map(ago), previously_active });

describe('consented account activity', () => {
  it('counts unique accounts in inclusive calendar windows, including leap day and the year boundary', () => {
    const report = buildMetricsReport([
      account([0, 0]), account([1]), account([6]), account([7]), account([29]),
      account([30]), account([89]), account([]), account([0, 6, 6, 7, 30]),
    ], today);
    assert.equal(report.consented, 9);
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
    assert.match(empty, /Пока никто не дал согласия/);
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
