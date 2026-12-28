import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { writeSetting } from '../../src/repositories/entityMutations';
import { applyPullPage } from '../../src/sync/apply';
import { prepareBatch } from '../../src/sync/batch';
import { SyncEngine } from '../../src/sync/engine';
import { ConflictChangedError } from '../../src/sync/errors';
import { readEntityRow, rowToWireData } from '../../src/sync/mapping';
import { getMeta } from '../../src/sync/schema';
import { SyncHttpError } from '../../src/sync/transport';
import { getDirty, getShadow, listDirty, listOutbox, upsertShadow } from '../../src/sync/store';
import type { WireChange } from '../../src/sync/types';
import { FakeSyncServer, FakeTransport } from './helpers/fakeServer';
import {
  createLocalDb, insertCategory, insertFund, insertFundEntry, insertSphere, insertTransaction,
  insertTrip, makeClock, makeUuid, setSetting,
} from './helpers/fixtures';

const key = 'last_currency';
const change = (value: string, version = '1', name = key): WireChange => ({
  entity: 'settings', key: name, version, cursor: version, data: { value }, kind: 'put',
});

async function fixture() {
  const db = await createLocalDb(':memory:');
  const server = new FakeSyncServer();
  const transport = new FakeTransport(server);
  const engine = new SyncEngine({
    db, transport, serverUserId: 'user_a', uuid: makeUuid(), now: makeClock().now, pullPageLimit: 1,
  });
  return { db, server, transport, engine };
}

describe('shared preferences converge only on an authoritative match', () => {
  it('settles an existing conflict as soon as the user selects its server value, even offline', async t => {
    const { db, engine, transport } = await fixture();
    t.after(() => db.closeAsync());
    await writeSetting(db, key, 'USD', true);
    await applyPullPage(db, [change('RUB')], '1', 10);
    const [review] = await engine.getConflicts();
    assert.ok(review);
    await writeSetting(db, key, 'EUR', true);
    assert.equal((await engine.getStatus()).conflictCount, 1);
    await writeSetting(db, key, 'RUB', true);
    assert.equal((await engine.getStatus()).pendingCount, 0);
    assert.deepEqual(await engine.getConflicts(), []);
    assert.equal(transport.meCalls, 0);
    await assert.rejects(engine.resolveConflict(review, 'keep_local'), ConflictChangedError);
    await writeSetting(db, key, 'RUB', true);
    assert.equal((await engine.getStatus()).pendingCount, 0);
  });

  it('does not drop an operation on an impossible equal-version 409, even with matching text', async t => {
    const { db, engine, transport } = await fixture();
    t.after(() => db.closeAsync());
    await applyPullPage(db, [change('USD')], '1', 1);
    await setSetting(db, key, 'RUB');
    transport.hooks.pushOverride = ([sent]) => {
      throw new SyncHttpError(409, 'SYNC_CONFLICT', {
        error: 'SYNC_CONFLICT', operationId: sent!.operationId, entity: 'settings',
        key, currentVersion: '1', deleted: false, data: { value: 'RUB' },
      }, null);
    };
    assert.equal((await engine.runOnce()).state, 'error');
    assert.equal((await listOutbox(db))[0]?.operationId, transport.pushCalls[0]?.[0]?.operationId);
    assert.deepEqual((await getShadow(db, 'settings', key))?.data, { value: 'USD' });
    assert.ok(await getDirty(db, 'settings', key));
  });

  it('retries the rejected expense with its original operation id through multiple matching 409s', async t => {
    const { db, engine, server, transport } = await fixture();
    t.after(() => db.closeAsync());
    await insertCategory(db, 'cat_1');
    await insertTransaction(db, 'expense');
    for (const [name, value] of [[key, 'RUB'], ['active_trip_id', ''], ['last_in_trip', '0']]) {
      await setSetting(db, name, value);
      server.seed('settings', name, { value });
    }
    const result = await engine.runOnce();
    assert.equal(result.state, 'success', result.error ?? undefined);
    assert.equal(result.pushed, 2);
    assert.equal(transport.pushCalls.length, 4);
    const payment = transport.pushCalls[0]!.find(op => op.key === 'expense');
    assert.ok(payment);
    for (const batch of transport.pushCalls) {
      assert.deepEqual(batch.find(op => op.key === 'expense'), payment);
    }
    assert.equal(server.record('transactions', 'expense')?.version, 1n);
    assert.equal(server.cursor, 5n);
    assert.equal((await engine.getStatus()).pendingCount, 0);
    assert.equal((await engine.getConflicts()).length, 0);
    await setSetting(db, key, 'USD');
    assert.equal((await engine.runOnce()).state, 'success');
    assert.equal(transport.pushCalls.at(-1)?.[0]?.baseVersion, '1');
    assert.deepEqual(server.record('settings', key)?.data, { value: 'USD' });
  });

  it('rechecks the live value when a new edit overtakes the rejected push', async t => {
    const { db, engine, server, transport } = await fixture();
    t.after(() => db.closeAsync());
    server.seed('settings', key, { value: 'EUR' });
    await setSetting(db, key, 'EUR');
    transport.hooks.onPush = () => setSetting(db, key, 'USD');
    assert.equal((await engine.runOnce()).state, 'conflict');
    const [conflict] = await engine.getConflicts();
    assert.deepEqual(conflict?.localData, { value: 'USD' });
    assert.deepEqual(conflict?.remoteData, { value: 'EUR' });
    assert.equal((await getDirty(db, 'settings', key))?.generation, 2);
    assert.deepEqual(server.record('settings', key)?.data, { value: 'EUR' });
  });

  it('does not acknowledge in-flight work, or an older echo resembling the live row', async t => {
    const { db } = await fixture();
    t.after(() => db.closeAsync());
    await setSetting(db, key, 'EUR');
    await upsertShadow(db, 'settings', key, '2', false, { value: 'USD' }, 1);
    await applyPullPage(db, [change('EUR')], '1', 2);
    assert.equal((await getShadow(db, 'settings', key))?.version, '2');
    assert.ok(await getDirty(db, 'settings', key));
    await prepareBatch({ db, now: 3, uuid: makeUuid() });
    const queued = await listOutbox(db);
    assert.equal(queued.length, 1);
    await applyPullPage(db, [change('EUR', '3')], '3', 4);
    assert.deepEqual(await listOutbox(db), queued);
    assert.ok(await getDirty(db, 'settings', key));
    assert.equal((await getShadow(db, 'settings', key))?.version, '2');
  });

  it('keeps a genuine later difference across pages, including after resolving a stale review', async t => {
    const { db, engine, server, transport } = await fixture();
    t.after(() => db.closeAsync());
    server.seed('settings', key, { value: 'RUB' });
    server.seed('settings', key, { value: 'EUR' });
    transport.hooks.onPull = async (_cursor, _limit, n) => {
      if (n === 1) await setSetting(db, key, 'RUB');
      if (n === 2) {
        assert.ok(await getDirty(db, 'settings', key));
        assert.deepEqual(await engine.getConflicts(), []);
      }
    };
    assert.equal((await engine.runOnce()).state, 'conflict');
    const [before] = await engine.getConflicts();
    assert.deepEqual(before?.localData, { value: 'RUB' });
    assert.deepEqual(before?.remoteData, { value: 'EUR' });
    server.seed('settings', key, { value: 'RUB' });
    server.seed('settings', 'language', { value: 'en' });
    assert.equal((await engine.runOnce()).state, 'success');
    assert.equal((await engine.getStatus()).pendingCount, 0);
    assert.deepEqual(transport.pushCalls, []);
    assert.equal((await getShadow(db, 'settings', key))?.version, '3');
    await assert.rejects(engine.resolveConflict(before!, 'use_remote'), ConflictChangedError);
  });

  it('preserves a newer local generation between an equal page and the last page', async t => {
    const { db, engine, server, transport } = await fixture();
    t.after(() => db.closeAsync());
    server.seed('settings', key, { value: 'EUR' });
    server.seed('settings', 'theme', { value: 'dark' });
    transport.hooks.onPull = async (_cursor, _limit, n) => {
      if (n <= 2) await setSetting(db, key, n === 1 ? 'EUR' : 'USD');
    };
    assert.equal((await engine.runOnce()).state, 'success');
    assert.equal((await getDirty(db, 'settings', key))?.generation, 2);
    assert.equal((await engine.runOnce()).state, 'success');
    assert.deepEqual(server.record('settings', key)?.data, { value: 'USD' });
    assert.equal(transport.pushCalls.length, 1);
  });

  it('uses the last version of a key in a page and keeps absence distinct from an empty selection', async t => {
    const { db, engine } = await fixture();
    t.after(() => db.closeAsync());
    await setSetting(db, key, 'EUR');
    const result = await applyPullPage(db, [change('EUR'), change('USD', '2')], '2', 1);
    assert.equal(result.conflicts, 1);
    assert.deepEqual((await engine.getConflicts())[0]?.remoteData, { value: 'USD' });
    await setSetting(db, 'active_trip_id', '');
    const deleted: WireChange = {
      entity: 'settings', key: 'active_trip_id', cursor: '3', version: '2', kind: 'delete', data: null,
    };
    await applyPullPage(db, [deleted], '3', 2);
    assert.equal((await engine.getConflicts()).length, 2);
    assert.ok(await getDirty(db, 'settings', 'active_trip_id'));
  });

  it('continues requiring explicit choices for journal entries, savings, trips, spheres and categories', async t => {
    const { db, engine } = await fixture();
    t.after(() => db.closeAsync());
    await insertSphere(db, 'sphere');
    await insertCategory(db, 'cat_1');
    await insertTrip(db, 'trip');
    await insertTransaction(db, 'theme');
    await insertTransaction(db, 'income', { type: 'income' });
    await insertFund(db, 'fund');
    await insertFundEntry(db, 'deposit', 'fund');
    const dirty = await listDirty(db);
    assert.equal(dirty.length, 7);
    const page: WireChange[] = [];
    for (const { entity, key } of dirty) {
      const row = await readEntityRow(db, entity, key);
      assert.ok(row);
      const data = rowToWireData(entity, row, null);
      if (entity === 'transactions') data.amount = '99';
      page.push({ entity, key, data, kind: 'put', version: '1', cursor: String(page.length + 1) });
    }
    await applyPullPage(db, page, '7', 10);
    assert.equal((await engine.getConflicts()).length, 7);
    assert.deepEqual(await listDirty(db), dirty);
    assert.equal((await readEntityRow(db, 'transactions', 'theme'))?.amount, 10);
    assert.equal((await readEntityRow(db, 'transactions', 'income'))?.amount, 10);
  });

  it('validates legacy device changes before ignoring them, consuming the complete cursor atomically', async t => {
    const { db } = await fixture();
    t.after(() => db.closeAsync());
    await setSetting(db, 'theme', 'light');
    await setSetting(db, 'last_category', 'coffee');
    const page = [change('USD'), change('dark', '2', 'theme'), change('en', '3', 'language'),
      change('bus', '4', 'last_category')];
    await assert.rejects(applyPullPage(db, [...page, change('bad', '5', 'theme')], '5', 1));
    assert.equal(await getMeta(db, 'pull_cursor'), '0');
    assert.equal(await readEntityRow(db, 'settings', key), null);
    assert.deepEqual(await applyPullPage(db, page, '4', 2), { applied: 1, conflicts: 0 });
    const deletes = ['theme', 'language', 'last_category'].map((name, i): WireChange => ({
      ...change('', String(i + 5), name), kind: 'delete', data: null,
    }));
    await applyPullPage(db, deletes, '7', 3);
    assert.equal(await getMeta(db, 'pull_cursor'), '7');
    for (const [name, value] of Object.entries({ theme: 'light', language: 'ru', last_category: 'coffee' })) {
      assert.equal((await readEntityRow(db, 'settings', name))?.value, value);
      assert.equal(await getShadow(db, 'settings', name), null);
    }
  });
});
