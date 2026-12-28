import assert from 'node:assert/strict';
import { it, type TestContext } from 'node:test';
import { deleteActiveFundEntry, writeFundEntry } from '../../src/repositories/fundWrites';
import {
  deleteTransactionRow, insertTransactionRow, updateTransactionRow,
} from '../../src/repositories/transactionWrites';
import { importBackupV2 } from '../../src/services/backupImport';
import { readWalletSnapshot } from '../../src/services/walletSnapshot';
import { RAW_DATABASE, type SyncDatabase } from '../../src/sync/db';
import { SyncEngine } from '../../src/sync/engine';
import { notifyLocalChange, subscribeLocalChanges } from '../../src/sync/localChanges';
import { SyncAuthError, SyncHttpError, SyncNetworkError } from '../../src/sync/transport';
import { SyncProtocolError } from '../../src/sync/wire';
import { FakeSyncServer, FakeTransport } from './helpers/fakeServer';
import { createLocalDb, insertCategory, insertFund, makeUuid } from './helpers/fixtures';

const purchase = { type: 'expense' as const, amount: 25, currency: 'RUB', categoryId: 'c' };
const fundPurchase = { fundId: 'f', type: 'expense' as const, amount: 40,
  personalAmount: 20, source: null, note: null, spentAt: 1_700_000_000_000 };

// Let promise-based SQLite/HTTP work finish without advancing mocked timers.
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

async function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_700_000_000_000 });
  const db = await createLocalDb(':memory:');
  await insertCategory(db, 'c');
  await insertFund(db, 'f');
  const server = new FakeSyncServer();
  const transport = new FakeTransport(server);
  const engine = new SyncEngine({ db, serverUserId: 'user_a', transport, uuid: makeUuid() });
  t.after(async () => { await engine.close(); await db.closeAsync(); });
  engine.start();
  t.mock.timers.tick(0);
  await settle();
  assert.equal((await engine.getStatus()).state, 'success');
  assert.equal(transport.meCalls, 1);
  return { db, server, transport, engine };
}

it('keeps startup immediate when a local commit precedes its timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_700_000_000_000 });
  const db = await createLocalDb(':memory:');
  await insertCategory(db, 'c');
  const server = new FakeSyncServer();
  const transport = new FakeTransport(server);
  const engine = new SyncEngine({ db, serverUserId: 'user_a', transport, uuid: makeUuid() });
  t.after(async () => { await engine.close(); await db.closeAsync(); });
  engine.start();
  engine.start();
  await insertTransactionRow(db, 'before-start', purchase);
  assert.equal(transport.meCalls, 0);
  t.mock.timers.tick(0);
  await settle();
  assert.equal(transport.meCalls, 1);
  assert.equal(server.record('transactions', 'before-start')?.version, 1n);
});

it('groups expense, income and fund commits within 1.5 seconds and keeps the 30-second poll', async t => {
  const { db, server, transport } = await setup(t);
  // Repository handles are read-gated wrappers around the account connection.
  const wrapper: SyncDatabase = Object.create(db);
  Object.defineProperty(wrapper, RAW_DATABASE, { value: db });
  await insertTransactionRow(wrapper, 'expense', purchase);
  t.mock.timers.tick(1000);
  await insertTransactionRow(wrapper, 'income', { ...purchase, type: 'income' });
  await writeFundEntry(wrapper, 'fund', fundPurchase, false);
  assert.equal(server.record('transactions', 'expense'), null);
  assert.equal(transport.meCalls, 1, 'saving never awaits or starts HTTP work');
  t.mock.timers.tick(499);
  await settle();
  assert.equal(transport.meCalls, 1);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(transport.meCalls, 2);
  assert.equal(server.record('transactions', 'expense')?.version, 1n);
  assert.equal(server.record('transactions', 'income')?.version, 1n);
  assert.equal(server.record('fund_entries', 'fund')?.version, 1n);
  assert.equal(transport.pushCalls.at(-1)?.length, 3);
  t.mock.timers.tick(29_999);
  await settle();
  assert.equal(transport.meCalls, 2);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(transport.meCalls, 3);
  assert.equal(server.record('transactions', 'expense')?.version, 1n);
});

it('flushes a pending local commit without a timer or duplicate cycles', async t => {
  const { db, server, transport, engine } = await setup(t);
  await insertTransactionRow(db, 'departing', purchase);
  assert.equal(engine.flushLocalChangeSoon(), undefined);
  engine.flushLocalChangeSoon();
  await settle();
  assert.equal(transport.meCalls, 2);
  assert.equal(server.record('transactions', 'departing')?.version, 1n);
  t.mock.timers.tick(1500);
  await settle();
  assert.equal(transport.meCalls, 2);
});

it('does not flush a periodic timer without a pending local commit', async t => {
  const { transport, engine } = await setup(t);
  t.mock.timers.tick(29_999);
  engine.flushLocalChangeSoon();
  await settle();
  assert.equal(transport.meCalls, 1);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(transport.meCalls, 2);
});

it('drops a queued departure flush if the engine stops before its microtask', async t => {
  const { db, transport, engine } = await setup(t);
  await insertTransactionRow(db, 'departing', purchase);
  engine.flushLocalChangeSoon();
  await engine.stop();
  await settle();
  assert.equal(transport.meCalls, 1);
});

it('wakes after editing or deleting ordinary and fund entries', async t => {
  const { db, server, transport } = await setup(t);
  await insertTransactionRow(db, 'expense', purchase);
  await writeFundEntry(db, 'fund', fundPurchase, false);
  t.mock.timers.tick(1500);
  await settle();
  await updateTransactionRow(db, 'expense', { amount: 26 });
  await writeFundEntry(db, 'fund', { ...fundPurchase, amount: 41 }, true);
  t.mock.timers.tick(1500);
  await settle();
  assert.equal(server.record('transactions', 'expense')?.data?.amount, '26');
  assert.equal(server.record('fund_entries', 'fund')?.data?.amount, '41');
  await deleteTransactionRow(db, 'expense');
  await deleteActiveFundEntry(db, 'fund');
  t.mock.timers.tick(1500);
  await settle();
  assert.equal(transport.meCalls, 4);
  assert.equal(server.record('transactions', 'expense')?.deleted, true);
  assert.equal(server.record('fund_entries', 'fund')?.deleted, true);
});

it('publishes only successful committed writes and isolates listener failures', async t => {
  const { db, transport } = await setup(t);
  await insertTransactionRow(db, 'existing', purchase);
  let committed = false;
  const observations: boolean[] = [];
  const transaction = db.withTransactionAsync.bind(db);
  db.withTransactionAsync = async task => {
    committed = false;
    await transaction(task);
    committed = true;
  };
  const unsubscribe = subscribeLocalChanges(db, () => { observations.push(committed); });
  const unsubscribeBroken = subscribeLocalChanges(db, () => { throw new Error('listener failure'); });
  t.after(() => { unsubscribe(); unsubscribeBroken(); });
  await writeFundEntry(db, 'fund', fundPurchase, false);
  assert.deepEqual(observations, [true]);
  observations.length = 0;
  await assert.rejects(() => writeFundEntry(db, 'bad', { ...fundPurchase, fundId: 'missing' }, false));
  await assert.rejects(() => insertTransactionRow(db, 'existing', purchase));
  await updateTransactionRow(db, 'missing', { amount: 2 });
  await updateTransactionRow(db, 'missing', {});
  await deleteTransactionRow(db, 'missing');
  await assert.rejects(() => deleteActiveFundEntry(db, 'missing'));
  assert.deepEqual(observations, []);
  t.mock.timers.tick(1500);
  await settle();
  assert.equal(transport.meCalls, 2, 'only successful commits scheduled work');
});

it('follows a write during an in-flight pull without waiting for the next poll', async t => {
  const { db, server, transport, engine } = await setup(t);
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const pulling = new Promise<void>(resolve => { started = resolve; });
  transport.hooks.onPull = async () => { started(); await gate; };
  const running = engine.runOnce();
  await pulling;
  await insertTransactionRow(db, 'during-pull', purchase);
  await insertTransactionRow(db, 'during-pull-2', purchase);
  await writeFundEntry(db, 'during-pull-fund', fundPurchase, false);
  t.mock.timers.tick(2000);
  await settle();
  assert.equal(transport.meCalls, 2);
  assert.equal(server.record('transactions', 'during-pull'), null);
  assert.equal(engine.runOnce(), running, 'concurrent triggers keep the single flight');
  transport.hooks.onPull = undefined;
  release();
  await running;
  t.mock.timers.tick(0);
  await settle();
  assert.equal(transport.meCalls, 3);
  assert.equal(server.record('transactions', 'during-pull')?.version, 1n);
  assert.equal(server.record('transactions', 'during-pull-2')?.version, 1n);
  assert.equal(server.record('fund_entries', 'during-pull-fund')?.version, 1n);
});

for (const phase of ['push', 'pull'] as const) {
  it(`flushes several saves during ${phase} immediately after the current cycle`, async t => {
    const { db, server, transport, engine } = await setup(t);
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const active = new Promise<void>(resolve => { started = resolve; });
    const hold = async () => { started(); await gate; };
    if (phase === 'push') {
      await insertTransactionRow(db, 'first', purchase);
      transport.hooks.onPush = hold;
    } else transport.hooks.onPull = hold;
    const running = engine.runOnce();
    await active;
    await insertTransactionRow(db, 'second', purchase);
    engine.flushLocalChangeSoon();
    await insertTransactionRow(db, 'income', { ...purchase, type: 'income' });
    await writeFundEntry(db, 'fund', fundPurchase, false);
    engine.flushLocalChangeSoon();
    assert.equal(transport.meCalls, 2);
    transport.hooks.onPush = undefined;
    transport.hooks.onPull = undefined;
    release();
    await running;
    await settle();
    assert.equal(transport.meCalls, 3, 'follow-up does not need a browser timer');
    for (const id of ['second', 'income']) assert.equal(server.record('transactions', id)?.version, 1n);
    assert.equal(server.record('fund_entries', 'fund')?.version, 1n);
    t.mock.timers.tick(1500);
    await settle();
    assert.equal(transport.meCalls, 3);
  });
}

it('can flush the pending follow-up after the current cycle has already finished', async t => {
  const { db, server, transport, engine } = await setup(t);
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const pulling = new Promise<void>(resolve => { started = resolve; });
  transport.hooks.onPull = async () => { started(); await gate; };
  const running = engine.runOnce();
  await pulling;
  await insertTransactionRow(db, 'late', purchase);
  transport.hooks.onPull = undefined;
  release();
  await running;
  assert.equal(transport.meCalls, 2);
  engine.flushLocalChangeSoon();
  await settle();
  assert.equal(transport.meCalls, 3);
  assert.equal(server.record('transactions', 'late')?.version, 1n);
});

it('does not add a follow-up when departure occurs during a cycle without new local writes', async t => {
  const { transport, engine } = await setup(t);
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const pulling = new Promise<void>(resolve => { started = resolve; });
  transport.hooks.onPull = async () => { started(); await gate; };
  const running = engine.runOnce();
  await pulling;
  engine.flushLocalChangeSoon();
  transport.hooks.onPull = undefined;
  release();
  await running;
  await settle();
  assert.equal(transport.meCalls, 2);
  t.mock.timers.tick(1500);
  await settle();
  assert.equal(transport.meCalls, 2);
});

it('drains edits during a push without duplicate operations in the follow-up cycle', async t => {
  const { db, server, transport, engine } = await setup(t);
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const pushing = new Promise<void>(resolve => { started = resolve; });
  transport.hooks.onPush = async () => { started(); await gate; };
  await insertTransactionRow(db, 'during-push', purchase);
  t.mock.timers.tick(1500);
  await pushing;
  await updateTransactionRow(db, 'during-push', { amount: 26 });
  await insertTransactionRow(db, 'during-push-2', purchase);
  await writeFundEntry(db, 'during-push-fund', fundPurchase, false);
  t.mock.timers.tick(1000);
  assert.equal(transport.meCalls, 2);
  transport.hooks.onPush = undefined;
  release();
  await engine.runOnce();
  assert.equal(server.record('transactions', 'during-push')?.version, 2n);
  assert.equal(server.record('transactions', 'during-push')?.data?.amount, '26');
  assert.equal(server.record('transactions', 'during-push-2')?.version, 1n);
  assert.equal(server.record('fund_entries', 'during-push-fund')?.version, 1n);
  const pushes = transport.pushCalls.length;
  t.mock.timers.tick(500);
  await settle();
  assert.equal(transport.meCalls, 3);
  assert.equal(transport.pushCalls.length, pushes);
  assert.equal(server.record('transactions', 'during-push')?.version, 2n);
});

for (const [label, failure, delay] of [
  ['network backoff', new SyncNetworkError('offline'), 2000],
  ['Retry-After', new SyncHttpError(429, 'RATE_LIMITED', null, 6000), 6000],
  ['server backoff', new SyncHttpError(503, 'UNAVAILABLE', null, null), 2000],
] as const) {
  it(`keeps ${label} when more records are saved`, async t => {
    const { db, server, transport, engine } = await setup(t);
    t.mock.method(Math, 'random', () => 0);
    transport.hooks.me = () => { throw failure; };
    await engine.runOnce();
    await insertTransactionRow(db, 'offline', purchase);
    engine.flushLocalChangeSoon();
    t.mock.timers.tick(1500);
    await settle();
    assert.equal(transport.meCalls, 2);
    assert.equal(server.record('transactions', 'offline'), null);
    transport.hooks.me = undefined;
    t.mock.timers.tick(delay - 1500);
    await settle();
    assert.equal(transport.meCalls, 3);
    assert.equal(server.record('transactions', 'offline')?.version, 1n);
  });
}

for (const [label, failure, delay] of [
  ['Retry-After', new SyncHttpError(429, 'RATE_LIMITED', null, 6000), 6000],
  ['network error', new SyncNetworkError('offline'), 2000],
  ['server error', new SyncHttpError(503, 'UNAVAILABLE', null, null), 2000],
  ['request error', new SyncHttpError(400, 'BAD_REQUEST', null, null), 2000],
  ['protocol error', new SyncProtocolError('bad response'), 2000],
] as const) {
  it(`keeps the normal delay after ${label} with a pending departure flush`, async t => {
    const { db, server, transport, engine } = await setup(t);
    t.mock.method(Math, 'random', () => 0);
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const pulling = new Promise<void>(resolve => { started = resolve; });
    transport.hooks.onPull = async () => {
      started();
      await gate;
      throw failure;
    };
    const running = engine.runOnce();
    await pulling;
    await insertTransactionRow(db, 'during-pull', purchase);
    engine.flushLocalChangeSoon();
    release();
    await running;
    transport.hooks.onPull = undefined;
    await settle();
    t.mock.timers.tick(delay - 1);
    await settle();
    assert.equal(transport.meCalls, 2);
    t.mock.timers.tick(1);
    await settle();
    assert.equal(server.record('transactions', 'during-pull')?.version, 1n);
  });
}

it('retries a lost push response with the same operation while grouping newer saves', async t => {
  const { db, server, transport } = await setup(t);
  t.mock.method(Math, 'random', () => 0);
  transport.hooks.loseResponseOnce = true;
  await insertTransactionRow(db, 'first', purchase);
  t.mock.timers.tick(1500);
  await settle();
  const failed = transport.pushCalls.at(-1)![0]!;
  assert.equal(server.record('transactions', 'first')?.version, 1n);
  await insertTransactionRow(db, 'second', purchase);
  t.mock.timers.tick(1999);
  await settle();
  assert.equal(transport.meCalls, 2);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(transport.pushCalls[2]![0]!.operationId, failed.operationId);
  assert.equal(server.record('transactions', 'first')?.version, 1n);
  assert.equal(server.record('transactions', 'second')?.version, 1n);
});

it('does not wake from remote changes or backup import', async t => {
  const { db, server, transport, engine } = await setup(t);
  const observations: number[] = [];
  const unsubscribe = subscribeLocalChanges(db, () => { observations.push(Date.now()); });
  t.after(unsubscribe);
  server.seed('transactions', 'remote', { type: 'expense', amount: '20', currency: 'RUB',
    category_id: 'c', sphere_id: null, trip_id: null, note: null, one_time: false,
    amount_home: '20', rate_home: '1', amount_base: null, rate_used: null,
    spent_at: 1_700_000_000_000, created_at: 1_700_000_000_000 });
  await engine.runOnce();
  await importBackupV2(db, await readWalletSnapshot(db));
  engine.flushLocalChangeSoon();
  assert.deepEqual(observations, []);
  t.mock.timers.tick(1500);
  await settle();
  assert.equal(transport.meCalls, 2);
});

it('cancels a pending local wake on stop and keeps notifications scoped to one database', async t => {
  const { db, transport, engine } = await setup(t);
  await insertTransactionRow(db, 'pending', purchase);
  await engine.stop();
  engine.flushLocalChangeSoon();
  const otherDb = await createLocalDb(':memory:');
  await insertCategory(otherDb, 'c');
  const otherTransport = new FakeTransport(new FakeSyncServer());
  const other = new SyncEngine({ db: otherDb, serverUserId: 'user_a',
    transport: otherTransport, uuid: makeUuid('other') });
  t.after(async () => { await other.close(); await otherDb.closeAsync(); });
  other.start();
  t.mock.timers.tick(0);
  await settle();
  await insertTransactionRow(db, 'old-account', purchase);
  t.mock.timers.tick(1500);
  await settle();
  assert.equal(transport.meCalls, 1);
  assert.equal(otherTransport.meCalls, 1);
  await engine.close();
  engine.flushLocalChangeSoon();
  notifyLocalChange(db);
  engine.start();
  t.mock.timers.tick(1500);
  await settle();
  assert.equal(transport.meCalls, 1);
});

for (const [label, reply] of [
  ['expired session', () => { throw new SyncAuthError(); }],
  ['changed account', () => ({ user: { id: 'user_b' } })],
] as const) {
  it(`does not restart sync on local writes after ${label}`, async t => {
    const { db, transport, engine } = await setup(t);
    transport.hooks.me = reply;
    await engine.runOnce();
    await insertTransactionRow(db, 'paused', purchase);
    engine.flushLocalChangeSoon();
    t.mock.timers.tick(31_500);
    await settle();
    assert.equal(transport.meCalls, 2);
  });
}
