import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { writeFundEntry, type NewFundEntry } from '../../src/repositories/fundWrites';
import { insertTransactionRow, updateTransactionRow } from '../../src/repositories/transactionWrites';
import { importBackupV2 } from '../../src/services/backupImport';
import { moscowDay, prepareManualActivity, ProductActivity, type MetricsConsent, type MetricsTransport }
  from '../../src/services/productActivity';
import { readWalletSnapshot } from '../../src/services/walletSnapshot';
import { applyEntityPut } from '../../src/sync/mapping';
import { createLocalDb, insertCategory, insertFund, countRows } from './helpers/fixtures';

const sample = { type: 'expense' as const, amount: 354.88, categoryId: 'private-category',
  note: 'private-note', currency: 'RUB', spentAt: Date.UTC(2020, 1, 1) };
const payment: NewFundEntry = { fundId: 'f', type: 'expense', amount: 80, source: null,
  personalAmount: 32, spentAt: sample.spentAt, note: 'private-note' };
const off = { consentId: null, since: null };
const yes = { consentId: '0daac24b-7824-415c-baa7-e478ee52f502', since: '2026-01-01' };

class Api implements MetricsTransport {
  choice: MetricsConsent = off;
  offline = false;
  readonly sent: { consentId: string; days: string[] }[] = [];
  async consent(enabled?: boolean) {
    if (this.offline) throw new Error('offline');
    if (enabled === false) this.choice = off;
    else if (enabled === true) this.choice = yes;
    return this.choice;
  }
  async send(consentId: string, days: string[]) {
    if (this.offline) throw new Error('offline');
    if (this.choice.consentId !== consentId) return 'revoked' as const;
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

describe('opt-in pilot activity', () => {
  it('does not refresh old consent while enabling or persisting an offline withdrawal', async () => {
    const { db, api, controller } = await setup();
    const original = api.consent.bind(api);
    const calls: (boolean | undefined)[] = [];
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    api.consent = async enabled => {
      calls.push(enabled);
      if (enabled === true) await pending;
      return original(enabled);
    };
    try {
      const enabling = controller.setEnabled(true);
      await controller.refresh();
      assert.equal(controller.snapshot(), 'loading');
      assert.equal(prepareManualActivity(db), undefined);
      release();
      await enabling;
      assert.equal(controller.snapshot(), 'on');
      api.offline = true;
      const withdrawing = controller.setEnabled(false);
      await controller.refresh();
      await withdrawing;
      assert.equal(controller.snapshot(), 'pending-off');
      assert.deepEqual(calls, [true, false]);
      controller.stop();
      api.offline = false;
      const starting = controller.start();
      await controller.refresh();
      await starting;
      assert.equal(controller.snapshot(), 'off');
      assert.deepEqual(calls, [true, false, false]);
    } finally { release(); controller.stop(); await db.closeAsync(); }
  });

  it('does not accept an old consent response after withdrawal has completed', async () => {
    const { db, api, controller } = await setup();
    const original = api.consent.bind(api);
    let finish!: (value: MetricsConsent) => void;
    try {
      await controller.setEnabled(true);
      api.consent = enabled => enabled === undefined
        ? new Promise(resolve => { finish = resolve; }) : original(enabled);
      const stale = controller.refresh();
      await controller.setEnabled(false);
      finish(yes);
      await stale;
      assert.equal(controller.snapshot(), 'off');
      assert.equal(prepareManualActivity(db), undefined);
      assert.equal(await countRows(db, 'metrics_local'), 0);
    } finally { controller.stop(); await db.closeAsync(); }
  });

  it('uses the creation day in Moscow even for backdated entries, only once a day', async () => {
    const { db, api, controller, advance } = await setup();
    try {
      assert.equal(controller.snapshot(), 'off');
      await insertTransactionRow(db, 'pre', sample);
      assert.equal(await countRows(db, 'metrics_queue'), 0);
      assert.equal(await countRows(db, 'metrics_local'), 0);
      await controller.setEnabled(true);
      assert.equal(api.sent.length, 0);
      await insertTransactionRow(db, 'one', sample);
      await controller.refresh();
      await insertTransactionRow(db, 'two', sample);
      await controller.refresh();
      advance(1000);
      await insertTransactionRow(db, 'income', { ...sample, type: 'income' });
      await controller.refresh();
      assert.deepEqual(api.sent, [
        { consentId: yes.consentId, days: ['2026-01-30'] },
        { consentId: yes.consentId, days: ['2026-01-31'] },
      ]);
      const snapshot = await readWalletSnapshot(db);
      assert.ok(!JSON.stringify(snapshot).includes(yes.consentId));
      assert.ok(!Object.keys(snapshot).some(key => /metrics/i.test(key)));
      assert.equal((await db.getFirstAsync<{ n: number }>(
        "SELECT count(*) AS n FROM sync_dirty WHERE entity LIKE 'metrics%'", []))?.n, 0);
    } finally { controller.stop(); await db.closeAsync(); }
  });

  it('counts positive personal shares only, excluding returns, deposits, edits, failed writes, sync and import', async () => {
    const { db, api, controller } = await setup();
    try {
      await insertTransactionRow(db, 'one', sample);
      await controller.setEnabled(true);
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
      assert.equal(await countRows(db, 'metrics_queue'), 0);
      await writeFundEntry(db, 'purchase', payment, false);
      await controller.refresh();
      assert.deepEqual(api.sent, [{ consentId: yes.consentId, days: ['2026-01-30'] }]);
    } finally { controller.stop(); await db.closeAsync(); }
  });

  it('replays an offline day after restart, but never into a new consent generation', async () => {
    const { db, api, controller, advance } = await setup();
    const another = new ProductActivity(db, api, () => Date.parse('2026-02-02T08:00:00Z'));
    try {
      await controller.setEnabled(true);
      api.offline = true;
      await insertTransactionRow(db, 'offline', sample);
      await controller.refresh();
      assert.equal(await countRows(db, 'metrics_queue'), 1);
      controller.stop();
      api.offline = false;
      await another.start();
      assert.deepEqual(api.sent.map(event => event.days), [['2026-01-30']]);
      assert.equal(await countRows(db, 'metrics_queue'), 0);
      api.offline = true;
      await insertTransactionRow(db, 'pending', sample);
      await another.refresh();
      api.choice = { ...yes, consentId: '8daac24b-7824-415c-baa7-e478ee52f502' };
      api.offline = false;
      await another.refresh();
      assert.equal(api.sent.length, 1);
      assert.equal(await countRows(db, 'metrics_queue'), 0);
      advance(1000);
    } finally { controller.stop(); another.stop(); await db.closeAsync(); }
  });

  it('stops collecting offline, persists withdrawal and ignores a delayed completion', async () => {
    const { db, api, controller } = await setup();
    const reopened = new ProductActivity(db, api);
    try {
      await controller.setEnabled(true);
      const late = prepareManualActivity(db)!;
      api.offline = true;
      await insertTransactionRow(db, 'a', sample);
      await controller.setEnabled(false);
      assert.equal(controller.snapshot(), 'pending-off');
      await late();
      assert.equal(await countRows(db, 'metrics_queue'), 0);
      await insertTransactionRow(db, 'b', sample);
      controller.stop();
      await reopened.start();
      assert.equal(reopened.snapshot(), 'pending-off');
      assert.equal(prepareManualActivity(db), undefined);
      api.offline = false;
      await reopened.refresh();
      assert.equal(api.choice.consentId, null);
      assert.equal(reopened.snapshot(), 'off');
      assert.equal(api.sent.length, 0);
      assert.equal(await countRows(db, 'metrics_local'), 0);
    } finally { controller.stop(); reopened.stop(); await db.closeAsync(); }
  });

  it('prunes offline days outside the 90-day window and never mixes owner files', async () => {
    const { db, api, controller, advance } = await setup();
    const other = await createLocalDb(':memory:', { owner: 'user_b' });
    try {
      assert.equal(prepareManualActivity(other), undefined);
      assert.equal(moscowDay(Date.parse('2026-12-31T21:00:00Z')), '2027-01-01');
      await controller.setEnabled(true);
      api.offline = true;
      await insertTransactionRow(db, 'stale', sample);
      await controller.refresh();
      advance(90 * 86_400_000);
      api.offline = false;
      await controller.refresh();
      assert.equal(api.sent.length, 0);
      assert.equal(await countRows(db, 'metrics_queue'), 0);
      assert.equal(prepareManualActivity(other), undefined);
    } finally { controller.stop(); await db.closeAsync(); await other.closeAsync(); }
  });
});
