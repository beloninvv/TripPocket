import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { writeFundEntry, type NewFundEntry } from '../../src/repositories/fundWrites';
import { insertTransactionRow, updateTransactionRow } from '../../src/repositories/transactionWrites';
import { importBackupV2 } from '../../src/services/backupImport';
import { moscowDay, prepareUsage, ProductActivity, type MetricsEnrollment, type MetricsTransport }
  from '../../src/services/productActivity';
import { usageLag, usagePlatform, screenKind, type UsageEvent } from '../../src/services/usage';
import { readWalletSnapshot } from '../../src/services/walletSnapshot';
import { applyEntityPut } from '../../src/sync/mapping';
import { createLocalDb, insertCategory, insertFund, countRows } from './helpers/fixtures';

const sample = { type: 'expense' as const, amount: 354.88, categoryId: 'private-category',
  note: 'private-note', currency: 'RUB', spentAt: Date.UTC(2020, 1, 1) };
const payment: NewFundEntry = { fundId: 'f', type: 'expense', amount: 80, source: null,
  personalAmount: 32, spentAt: sample.spentAt, note: 'private-note' };
const off = { generation: null, since: null, registeredAt: null };
const yes = { generation: '0daac24b-7824-415c-baa7-e478ee52f502', since: '2026-01-01', registeredAt: null };

class Api implements MetricsTransport {
  choice: MetricsEnrollment = yes;
  offline = false;
  readonly events: UsageEvent[] = [];
  async start() {
    if (this.offline) throw new Error('offline');
    return this.choice;
  }
  async sendEvents(consentId: string, events: UsageEvent[]) {
    if (this.offline) throw new Error('offline');
    if (this.choice.generation !== consentId) return 'revoked' as const;
    this.events.push(...events);
    return 'ok' as const;
  }
  readonly sent: { consentId: string; days: string[] }[] = [];
  async send(consentId: string, days: string[]) {
    if (this.offline) throw new Error('offline');
    if (this.choice.generation !== consentId) return 'revoked' as const;
    this.sent.push({ consentId, days });
    return 'ok' as const;
  }
}

async function setup() {
  const db = await createLocalDb(':memory:');
  await insertFund(db, 'f');
  await insertCategory(db, 'private-category');
  const api = new Api();
  let time = Date.parse('2026-01-30T20:59:59Z');
  const controller = new ProductActivity(db, api, () => time);
  await controller.start();
  return { db, api, controller, advance: (ms: number) => { time += ms; } };
}

describe('pilot activity', () => {
  it('enrolls automatically and never starts collecting for a service or excluded account', async () => {
    const { db, api, controller } = await setup();
    try {
      assert.equal(controller.snapshot(), 'on');
      assert.equal(controller.notice(), true);
      assert.equal('setEnabled' in controller, false);
      const late = prepareUsage(db, 'expense')!;
      api.choice = off;
      await controller.refresh();
      assert.equal(controller.snapshot(), 'off');
      assert.equal(controller.notice(), false);
      await late();
      await insertTransactionRow(db, 'excluded', sample);
      assert.equal(await countRows(db, 'metrics_events'), 0);
      assert.equal(await countRows(db, 'metrics_local'), 0);
      assert.equal(api.events.length, 0);
    } finally { controller.stop(); await db.closeAsync(); }
  });

  it('ignores a delayed reply and a delayed write after a different owner takes over', async () => {
    const { db, api, controller } = await setup();
    const another = new ProductActivity(db, new Api());
    let finish!: (value: MetricsEnrollment) => void;
    try {
      const afterCommit = controller.prepare('income')!;
      api.start = () => new Promise(resolve => { finish = resolve; });
      const stale = controller.refresh();
      controller.stop();
      await another.start();
      finish(off);
      await stale;
      await afterCommit();
      assert.equal(another.snapshot(), 'on');
      assert.equal(await countRows(db, 'metrics_local'), 1);
      assert.equal(await countRows(db, 'metrics_events'), 0);
    } finally { controller.stop(); another.stop(); await db.closeAsync(); }
  });

  it('uses the creation day in Moscow even for backdated entries, preserving individual operations', async () => {
    const { db, api, controller, advance } = await setup();
    try {
      assert.equal(controller.snapshot(), 'on');
      assert.equal(api.events.length, 0);
      await insertTransactionRow(db, 'one', sample);
      await controller.refresh();
      await insertTransactionRow(db, 'two', sample);
      await controller.refresh();
      advance(1000);
      await insertTransactionRow(db, 'income', { ...sample, type: 'income' });
      await controller.refresh();
      assert.deepEqual(api.events.map(e => [e.kind, e.day]), [
        ['expense', '2026-01-30'], ['expense', '2026-01-30'], ['income', '2026-01-31'],
      ]);
      assert.equal(new Set(api.events.map(e => e.delivery)).size, 3);
      assert.doesNotMatch(JSON.stringify(api.events), /private|354\.88|RUB|2020-02/);
      assert.ok(api.events.every(e => e.lag === null));
      const snapshot = await readWalletSnapshot(db);
      assert.ok(!JSON.stringify(snapshot).includes(yes.generation));
      assert.ok(!Object.keys(snapshot).some(key => /metrics/i.test(key)));
      assert.equal((await db.getFirstAsync<{ n: number }>(
        "SELECT count(*) AS n FROM sync_dirty WHERE entity LIKE 'metrics%'", []))?.n, 0);
    } finally { controller.stop(); await db.closeAsync(); }
  });

  it('counts positive personal shares only, excluding returns, deposits, edits, failed writes, sync and import', async () => {
    const { db, api, controller } = await setup();
    try {
      await insertTransactionRow(db, 'one', sample);
      await controller.refresh();
      api.events.length = 0;
      await writeFundEntry(db, 'deposit', { ...payment, type: 'deposit', source: 'me', personalAmount: null }, false);
      await writeFundEntry(db, 'return', { ...payment, isReturn: true, source: 'me', personalAmount: null }, false);
      await writeFundEntry(db, 'other', { ...payment, personalAmount: 0 }, false);
      await writeFundEntry(db, 'other', payment, true);
      await updateTransactionRow(db, 'one', { amount: 44 });
      await assert.rejects(() => insertTransactionRow(db, 'one', sample));
      await assert.rejects(() => writeFundEntry(db, 'bad', { ...payment, fundId: 'missing' }, false));
      await applyEntityPut(db, 'fund_entries', 'from-sync', { fund_id: 'f', type: 'expense',
        amount: '50', personal_amount: '20', source: 'me', note: null, spent_at: 1700000000000, created_at: 1700000000000 });
      await importBackupV2(db, await readWalletSnapshot(db));
      await controller.refresh();
      assert.equal(api.sent.length, 0);
      assert.equal(await countRows(db, 'metrics_events'), 0);
      await writeFundEntry(db, 'purchase', payment, false);
      await controller.refresh();
      assert.deepEqual(api.events.map(e => e.kind), ['fund_deposit', 'fund_return', 'fund_other', 'fund_expense']);
      assert.deepEqual(api.events.map(e => e.day), Array(4).fill('2026-01-30'));
    } finally { controller.stop(); await db.closeAsync(); }
  });

  it('replays an offline day after restart, but never into a new enrollment generation', async () => {
    const { db, api, controller, advance } = await setup();
    const another = new ProductActivity(db, api, () => Date.parse('2026-02-02T08:00:00Z'));
    try {
      api.offline = true;
      await insertTransactionRow(db, 'offline', sample);
      await controller.refresh();
      assert.equal(await countRows(db, 'metrics_events'), 1);
      controller.stop();
      api.offline = false;
      await another.start();
      assert.deepEqual(api.events.map(event => event.day), ['2026-01-30']);
      assert.equal(await countRows(db, 'metrics_events'), 0);
      api.offline = true;
      await insertTransactionRow(db, 'pending', sample);
      await another.refresh();
      api.choice = { ...yes, generation: '8daac24b-7824-415c-baa7-e478ee52f502' };
      api.offline = false;
      await another.refresh();
      assert.equal(api.events.length, 1);
      assert.equal(await countRows(db, 'metrics_events'), 0);
      advance(1000);
    } finally { controller.stop(); another.stop(); await db.closeAsync(); }
  });

  it('does not reconstruct activity for old wallets or collect without an enrolled generation', async () => {
    const db = await createLocalDb(':memory:');
    const api = new Api();
    api.offline = true;
    const controller = new ProductActivity(db, api, () => Date.parse('2026-02-02T08:00:00Z'));
    try {
      await insertCategory(db, 'private-category');
      await controller.start();
      assert.equal(controller.snapshot(), 'unavailable');
      await insertTransactionRow(db, 'old', sample);
      api.offline = false;
      await controller.refresh();
      assert.equal(controller.snapshot(), 'on');
      assert.equal(api.events.length, 0);
      assert.equal(await countRows(db, 'metrics_events'), 0);
    } finally { controller.stop(); await db.closeAsync(); }
  });

  it('prunes offline days outside the 90-day window and never mixes owner files', async () => {
    const { db, api, controller, advance } = await setup();
    const other = await createLocalDb(':memory:', { owner: 'user_b' });
    try {
      assert.equal(prepareUsage(other, 'expense'), undefined);
      assert.equal(moscowDay(Date.parse('2026-12-31T21:00:00Z')), '2027-01-01');
      api.offline = true;
      await insertTransactionRow(db, 'stale', sample);
      await controller.refresh();
      advance(90 * 86_400_000);
      api.offline = false;
      await controller.refresh();
      assert.equal(api.events.length, 0);
      assert.equal(await countRows(db, 'metrics_events'), 0);
      assert.equal(prepareUsage(other, 'expense'), undefined);
    } finally { controller.stop(); await db.closeAsync(); await other.closeAsync(); }
  });
});

it('uses fixed visit and platform codes and half-open time buckets including the exact 168h boundary', () => {
  assert.equal(usagePlatform('iPhone OS 18 Safari'), 'ios');
  assert.equal(usagePlatform('Mozilla Android 10; Pixel'), 'android');
  assert.equal(usagePlatform('Macintosh'), 'other');
  for (const path of ['/fund/personal-key', '/expenses?name=private', '/login/', '/user@example.com', '/constructor']) {
    assert.equal(screenKind(path), null);
  }
  assert.deepEqual(['/', '/expenses', '/analytics', '/funds', '/trips', '/settings'].map(screenKind),
    ['tab_add', 'tab_journal', 'tab_overview', 'tab_funds', 'tab_trips', 'profile']);
  const start = 100;
  const times = [-1, 0, 299999, 300000, 3599999, 3600000, 86399999, 86400000, 604799999, 604800000];
  assert.deepEqual(times.map(t => usageLag('expense', start + t, start)), [null, 0, 0, 1, 1, 2, 2, 3, 3, 4]);
  for (const kind of ['fund_return', 'fund_deposit', 'fund_other', 'tab_journal'] as const) {
    assert.equal(usageLag(kind, 150, start), null);
  }
});

it('persists dismissal per account, computes lag offline, erases pending data on operator exclusion', async () => {
  const { db, controller, api } = await setup();
  api.choice = { ...yes, registeredAt: Date.parse('2026-01-30T20:59:00Z') };
  try {
    await controller.refresh();
    assert.equal(controller.notice(), true);
    controller.dismissNotice();
    await controller.prepare('tab_add')?.();
    await controller.refresh();
    assert.equal(api.events[0]?.lag, null);
    controller.stop();
    api.offline = true;
    await controller.start();
    assert.equal(controller.notice(), false);
    await controller.prepare('trip_expense')?.();
    await controller.refresh();
    const [offline] = await db.getAllAsync<UsageEvent>('SELECT * FROM metrics_events', []);
    assert.equal(offline?.lag, 0);
    controller.stop();
    api.offline = false;
    api.choice = off;
    await controller.start();
    assert.equal(controller.snapshot(), 'off');
    controller.stop();
    api.offline = true;
    await controller.start();
    assert.equal(controller.snapshot(), 'off');
    assert.equal(controller.prepare('tab_trips'), undefined);
    assert.equal(api.events.length, 1);
    assert.equal(await countRows(db, 'metrics_events'), 0);
  } finally { controller.stop(); await db.closeAsync(); }
});

it('flushes pre-upgrade days and reuses original delivery IDs after a lost response in bounded batches', async () => {
  const { db, controller, api } = await setup();
  try {
    await db.runAsync("INSERT INTO metrics_queue(day) VALUES('2026-01-20')", []);
    const attempts: string[][] = [];
    let lost = true;
    api.sendEvents = async (_, events) => {
      attempts.push(events.map(e => e.delivery));
      if (lost) { lost = false; throw new Error('response lost'); }
      return 'ok';
    };
    for (let n = 0; n < 52; n++) await controller.prepare('tab_funds')?.();
    await controller.refresh();
    assert.equal(await countRows(db, 'metrics_events'), 52);
    controller.stop();
    await controller.start();
    assert.deepEqual(api.sent.map(r => r.days), [['2026-01-20']]);
    assert.deepEqual(attempts.map(a => a.length), [50, 50, 2]);
    assert.deepEqual(attempts[0], attempts[1]);
    assert.equal(await countRows(db, 'metrics_events'), 0);
    assert.equal(await countRows(db, 'metrics_queue'), 0);
  } finally { controller.stop(); await db.closeAsync(); }
});

it('removes pending events if the operator erases the generation during delivery', async () => {
  const { db, controller, api } = await setup();
  try {
    await controller.prepare('income')?.();
    api.sendEvents = async () => 'revoked';
    await controller.refresh();
    assert.equal(controller.snapshot(), 'off');
    assert.equal(await countRows(db, 'metrics_events'), 0);
    assert.equal(controller.prepare('expense'), undefined);
  } finally { controller.stop(); await db.closeAsync(); }
});

it('records a quick first save once without waiting for enrollment, and drops it on exclusion', async () => {
  for (const allowed of [true, false]) {
    const db = await createLocalDb(':memory:');
    await insertCategory(db, 'private-category');
    const api = new Api();
    let release!: (v: MetricsEnrollment) => void;
    const waiting = new Promise<MetricsEnrollment>(resolve => { release = resolve; });
    api.start = () => waiting;
    const created = Date.parse('2026-01-30T20:59:58Z');
    let now = created + 1000;
    const controller = new ProductActivity(db, api, () => now);
    try {
      const startup = controller.start();
      await insertTransactionRow(db, 'first', sample);
      assert.equal(api.events.length, 0);
      assert.equal(await countRows(db, 'metrics_events'), 0);
      now += 3600000;
      release(allowed ? { ...yes, registeredAt: created } : off);
      await startup;
      await controller.refresh();
      assert.equal(api.events.length, allowed ? 1 : 0);
      if (allowed) {
        assert.equal(api.events[0]?.lag, 0);
        assert.equal(api.events[0]?.day, '2026-01-30');
      }
    } finally { controller.stop(); await db.closeAsync(); }
  }
});
