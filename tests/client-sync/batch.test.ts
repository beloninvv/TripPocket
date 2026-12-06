import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bodyByteLength, prepareBatch } from '../../src/sync/batch';
import { SyncEngine } from '../../src/sync/engine';
import { deleteFundRows, deleteSphereRows, deleteTripRows } from '../../src/repositories/entityMutations';
import { FakeSyncServer, FakeTransport } from './helpers/fakeServer';
import {
  createLocalDb,
  dbPath,
  insertCategory,
  insertFund,
  insertFundEntry,
  insertSphere,
  insertTemplate,
  insertTransaction,
  insertTrip,
  makeClock,
  makeUuid,
  setSetting,
  tempDir,
} from './helpers/fixtures';

describe('push batching', () => {
  it('orders parent puts before children and child deletes before parents', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const server = new FakeSyncServer();
    const transport = new FakeTransport(server);
    const engine = new SyncEngine({
      db,
      serverUserId: 'user_a',
      transport,
      now: makeClock().now,
      uuid: makeUuid(),
    });

    await insertSphere(db, 'sphere_1');
    await insertCategory(db, 'cat_1', { sphere_id: 'sphere_1' });
    await insertTrip(db, 'trip_1');
    await insertFund(db, 'fund_1');
    await insertTransaction(db, 'tx_1', {
      category_id: 'cat_1',
      sphere_id: 'sphere_1',
      trip_id: 'trip_1',
    });
    await insertTemplate(db, 'tpl_1', { category_id: 'cat_1' });
    await insertFundEntry(db, 'entry_1', 'fund_1');
    await setSetting(db, 'active_trip_id', 'trip_1');

    const upload = await engine.runOnce();
    assert.equal(upload.state, 'success', upload.error ?? undefined);
    const putKeys = transport.pushCalls.flat().map((operation) => operation.key);
    assert.ok(putKeys.indexOf('sphere_1') < putKeys.indexOf('cat_1'));
    assert.ok(putKeys.indexOf('cat_1') < putKeys.indexOf('tx_1'));
    assert.ok(putKeys.indexOf('trip_1') < putKeys.indexOf('tx_1'));
    assert.ok(putKeys.indexOf('fund_1') < putKeys.indexOf('entry_1'));

    await deleteSphereRows(db, 'sphere_1');
    await deleteTripRows(db, 'trip_1');
    await deleteFundRows(db, 'fund_1');
    transport.pushCalls.length = 0;
    const deletes = await engine.runOnce();
    assert.equal(deletes.state, 'success', deletes.error ?? undefined);

    const deleteOps = transport.pushCalls.flat().filter((operation) => operation.kind === 'delete');
    const order = deleteOps.map((operation) => operation.key);
    assert.ok(order.indexOf('tx_1') < order.indexOf('trip_1'));
    assert.ok(order.indexOf('entry_1') < order.indexOf('fund_1'));
    assert.ok(order.includes('sphere_1'));
    const sphereDelete = deleteOps.find((operation) => operation.key === 'sphere_1');
    assert.equal(sphereDelete?.entity, 'spheres');
    await db.closeAsync();
  });

  it('splits batches by actual UTF-8 body bytes, not string length', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const clock = makeClock();
    const longName = '€'.repeat(180);
    await insertSphere(db, 'sphere_a', { name: longName });
    await insertSphere(db, 'sphere_b', { name: longName });

    const all = await prepareBatch({ db, now: clock.now(), uuid: makeUuid('all') });
    assert.ok(all);
    assert.equal(all.operations.length, 2);
    const encoded = bodyByteLength([all.operations[0]!]);
    assert.ok(encoded > JSON.stringify(all.operations[0]).length, 'multibyte payload is counted in bytes');

    const maxBytes = Math.max(
      bodyByteLength([all.operations[0]!]),
      bodyByteLength([all.operations[1]!])
    );
    const split = await prepareBatch({
      db,
      now: clock.now(),
      uuid: makeUuid('split'),
      maxBytes,
    });
    assert.ok(split);
    assert.equal(split.operations.length, 1);
    assert.ok(bodyByteLength(split.operations) <= maxBytes);
    await db.closeAsync();
  });

  it('rejects a single operation larger than the batch byte limit', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    await insertSphere(db, 'sphere_big', { name: 'x'.repeat(500) });
    await assert.rejects(
      () => prepareBatch({ db, now: makeClock().now(), uuid: makeUuid(), maxBytes: 100 }),
      /exceeds the batch byte limit/
    );
    await db.closeAsync();
  });
});
