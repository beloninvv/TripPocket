import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { prepareBatch } from '../../src/sync/batch';
import { listDirty, listOutbox, upsertShadow } from '../../src/sync/store';
import type { JsonObject } from '../../src/sync/types';
import { NodeSyncDatabase } from './helpers/nodeDatabase';
import {
  createLocalDb,
  dbPath,
  insertCategory,
  insertFund,
  insertFundEntry,
  insertRate,
  insertSphere,
  insertTemplate,
  insertTransaction,
  insertTrip,
  makeClock,
  makeUuid,
  setSetting,
  tempDir,
} from './helpers/fixtures';

describe('trigger based capture', () => {
  it('captures every syncable entity offline and keeps the queue across reopen', async () => {
    const dir = await tempDir();
    const file = dbPath(dir);
    const clock = makeClock();
    let db = await createLocalDb(file);

    await insertSphere(db, 'sphere_1');
    await insertCategory(db, 'cat_1', { sphere_id: 'sphere_1' });
    await insertTrip(db, 'trip_1');
    await insertFund(db, 'fund_1');
    await insertTransaction(db, 'tx_1', { category_id: 'cat_1', sphere_id: 'sphere_1', trip_id: 'trip_1' });
    await insertTemplate(db, 'tpl_1', { category_id: 'cat_1' });
    await insertFundEntry(db, 'entry_1', 'fund_1');
    await insertRate(db, 'USD', 'EUR', 0.9, { manual: 1 });
    await insertRate(db, 'RUB', 'USD', 0.011, { manual: 0 });
    await setSetting(db, 'last_currency', 'EUR');
    await setSetting(db, 'internal_secret', 'do-not-sync');

    const dirty = await listDirty(db);
    assert.deepEqual(
      new Set(dirty.map((row) => row.entity)),
      new Set([
        'spheres',
        'categories',
        'trips',
        'transactions',
        'templates',
        'rates',
        'funds',
        'fund_entries',
        'settings',
      ])
    );
    assert.equal(dirty.some((row) => row.entity === 'settings' && row.key === 'internal_secret'), false);
    assert.equal(dirty.some((row) => row.entity === 'rates' && row.key === 'RUB:USD'), false);

    const first = await prepareBatch({ db, now: clock.now(), uuid: makeUuid('a') });
    assert.ok(first);
    const entities = first.operations.map((operation) => operation.entity);
    assert.deepEqual(entities, [
      'spheres',
      'categories',
      'trips',
      'funds',
      'transactions',
      'templates',
      'fund_entries',
      'rates',
      'settings',
    ]);
    assert.equal(first.operations.some((operation) => operation.key === 'internal_secret'), false);
    assert.equal(first.operations.some((operation) => operation.key === 'RUB:USD'), false);

    const operationIds = first.operations.map((operation) => operation.operationId);
    const persisted = await listOutbox(db);
    assert.equal(persisted.length, first.operations.length);
    assert.deepEqual(persisted.map((entry) => entry.operationId).sort(), [...operationIds].sort());

    await db.closeAsync();
    db = new NodeSyncDatabase(file);
    const retried = await prepareBatch({ db, now: clock.now(), uuid: makeUuid('b') });
    assert.ok(retried);
    assert.deepEqual(retried.operations.map((operation) => operation.operationId), operationIds);
    assert.deepEqual(
      retried.operations.map((operation) => operation.data),
      first.operations.map((operation) => operation.data)
    );
    await db.closeAsync();
  });

  it('coalesces a local create followed by a delete before the first send', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const clock = makeClock();
    await insertSphere(db, 'sphere_temp');
    await db.runAsync('DELETE FROM spheres WHERE id = ?', ['sphere_temp']);
    const afterDelete = await prepareBatch({ db, now: clock.now(), uuid: makeUuid('b') });
    assert.equal(afterDelete, null);
    assert.equal((await listOutbox(db)).length, 0);
  });

  it('does not coalesce when the create was already in flight', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const clock = makeClock();
    await insertSphere(db, 'sphere_inflight');
    const first = await prepareBatch({ db, now: clock.now(), uuid: makeUuid('a') });
    assert.ok(first);
    // Simulate a lost response: the operation stays inflight.
    await db.runAsync('DELETE FROM spheres WHERE id = ?', ['sphere_inflight']);
    const retry = await prepareBatch({ db, now: clock.now(), uuid: makeUuid('b') });
    assert.ok(retry);
    assert.equal(retry.operations.length, 1);
    assert.equal(retry.operations[0]!.operationId, first.operations[0]!.operationId);
    assert.equal(retry.operations[0]!.kind, 'put');
  });

  it('captures side effects and direct SQL mutations atomically', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const clock = makeClock();
    await db.runAsync(
      `INSERT INTO transactions (id, user_id, type, amount, currency, amount_home, rate_home,
         amount_base, rate_used, category_id, sphere_id, trip_id, note, one_time, spent_at, created_at)
       VALUES ('tx_bulk', 'local', 'expense', 10, 'RUB', 10, 1, NULL, NULL, 'cat_bulk', NULL, NULL, NULL, 0, 1, 1)`,
      []
    );
    await db.runAsync("UPDATE transactions SET note = 'edited by import' WHERE id = 'tx_bulk'", []);
    const dirty = await listDirty(db);
    assert.equal(dirty.length, 1);
    assert.equal(dirty[0]!.entity, 'transactions');
    assert.ok(dirty[0]!.generation >= 2);
  });

  it('reuses high precision shadow strings for unchanged decimal fields', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const clock = makeClock();
    const precise = '12345678901234567890.1234567890123456789012345678';
    await insertTransaction(db, 'tx_precise', { amount: Number(precise), amount_home: Number('0.0000012345678901234567') });
    const shadow: JsonObject = {
      type: 'expense',
      amount: precise,
      currency: 'RUB',
      amount_home: '0.0000012345678901234567',
      rate_home: '0.0000012345678901234567',
      amount_base: null,
      rate_used: null,
      category_id: 'cat_1',
      sphere_id: null,
      trip_id: null,
      note: 'old',
      one_time: false,
      spent_at: 1_700_000_000_000,
      created_at: 1_700_000_000_000,
    };
    await upsertShadow(db, 'transactions', 'tx_precise', '1', false, shadow, clock.now());
    await db.runAsync("UPDATE transactions SET note = 'new note' WHERE id = 'tx_precise'", []);

    const prepared = await prepareBatch({ db, now: clock.now(), uuid: makeUuid() });
    assert.ok(prepared);
    const operation = prepared.operations[0]!;
    assert.equal(operation.entity, 'transactions');
    assert.equal(operation.baseVersion, '1');
    assert.equal(operation.data?.amount, precise);
    assert.equal(operation.data?.amount_home, '0.0000012345678901234567');
    assert.equal(operation.data?.note, 'new note');

    // Simulate a successful ack, then edit the amount.
    await db.runAsync('DELETE FROM sync_outbox', []);
    await db.runAsync("DELETE FROM sync_dirty WHERE entity = 'transactions' AND key = 'tx_precise'", []);
    await db.runAsync("UPDATE transactions SET amount = 4.5 WHERE id = 'tx_precise'", []);
    const next = await prepareBatch({ db, now: clock.now(), uuid: makeUuid('b') });
    assert.ok(next);
    assert.equal(next.operations[0]!.data?.amount, '4.5');
  });

  it('materializes tiny exponents as plain decimals on create', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    await insertTransaction(db, 'tx_tiny', { amount: 1e-7, amount_home: 1e-7 });
    const prepared = await prepareBatch({ db, now: makeClock().now(), uuid: makeUuid() });
    assert.ok(prepared);
    assert.equal(prepared.operations[0]!.data?.amount, '0.0000001');
    assert.equal(prepared.operations[0]!.data?.amount_home, '0.0000001');
  });
});
