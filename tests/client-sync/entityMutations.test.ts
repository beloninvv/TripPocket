import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  deleteFundRows,
  deleteSphereRows,
  deleteTripRows,
  deleteUnusedGroup,
} from '../../src/repositories/entityMutations';
import { listDirty } from '../../src/sync/store';
import {
  createLocalDb,
  dbPath,
  insertCategory,
  insertFund,
  insertFundEntry,
  insertSphere,
  insertTransaction,
  insertTrip,
  setSetting,
  tempDir,
} from './helpers/fixtures';

describe('cascading mutations', () => {
  it('only removes unused custom areas and unused categories and clears stale selections', async () => {
    const db = await createLocalDb(dbPath(await tempDir()));
    try {
      await insertSphere(db, 'fitness');
      await insertCategory(db, 'tennis', { sphere_id: 'fitness' });
      await setSetting(db, 'last_sphere', 'fitness');
      await setSetting(db, 'last_category', 'tennis');
      assert.equal(await deleteUnusedGroup(db, 'sphere', 'sphere_major'), false);
      assert.equal(await deleteUnusedGroup(db, 'sphere', 'fitness'), false);
      await db.runAsync("INSERT INTO templates (id,user_id,name,category_id) VALUES ('t','local','test','tennis')", []);
      assert.equal(await deleteUnusedGroup(db, 'category', 'tennis'), false);
      await db.runAsync("DELETE FROM templates WHERE id = 't'", []);
      await insertTransaction(db, 'tx', { category_id: 'tennis', sphere_id: 'fitness' });
      assert.equal(await deleteUnusedGroup(db, 'category', 'tennis'), false);
      await db.runAsync("UPDATE categories SET sphere_id = NULL WHERE id = 'tennis'", []);
      assert.equal(await deleteUnusedGroup(db, 'sphere', 'fitness'), false);
      await db.runAsync("DELETE FROM transactions WHERE id = 'tx'", []);
      assert.equal(await deleteUnusedGroup(db, 'category', 'tennis'), true);
      assert.equal(await deleteUnusedGroup(db, 'sphere', 'fitness'), true);
      const saved = await db.getAllAsync<{ value: string }>(
        "SELECT value FROM settings WHERE key IN ('last_category','last_sphere')", []);
      assert.deepEqual(saved.map(s => s.value), ['', '']);
    } finally { await db.closeAsync(); }
  });

  it('deletes journal rows, not a legacy expenses table, and repairs the active trip', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    await insertTrip(db, 'trip_active', { created_at: 100 });
    await insertTrip(db, 'trip_newer', { created_at: 200 });
    await setSetting(db, 'active_trip_id', 'trip_active');
    await insertTransaction(db, 'tx_1', { trip_id: 'trip_active' });

    await deleteTripRows(db, 'trip_active');

    assert.equal(await db.getFirstAsync('SELECT id FROM trips WHERE id = ?', ['trip_active']), null);
    assert.equal(await db.getFirstAsync('SELECT id FROM transactions WHERE id = ?', ['tx_1']), null);
    const active = await db.getFirstAsync<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'active_trip_id'",
      []
    );
    assert.equal(active?.value, 'trip_newer');
    const dirty = await listDirty(db);
    assert.ok(dirty.some((row) => row.entity === 'trips' && row.key === 'trip_active'));
    assert.ok(dirty.some((row) => row.entity === 'transactions' && row.key === 'tx_1'));
    await db.closeAsync();
  });

  it('clears sphere references and captures every affected row', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    await insertSphere(db, 'sphere_1');
    await insertCategory(db, 'cat_1', { sphere_id: 'sphere_1' });
    await insertTransaction(db, 'tx_1', { category_id: 'cat_1', sphere_id: 'sphere_1' });

    await deleteSphereRows(db, 'sphere_1');

    assert.equal(await db.getFirstAsync('SELECT id FROM spheres WHERE id = ?', ['sphere_1']), null);
    const category = await db.getFirstAsync<{ sphere_id: string | null }>(
      'SELECT sphere_id FROM categories WHERE id = ?',
      ['cat_1']
    );
    assert.equal(category?.sphere_id, null);
    const tx = await db.getFirstAsync<{ sphere_id: string | null }>(
      'SELECT sphere_id FROM transactions WHERE id = ?',
      ['tx_1']
    );
    assert.equal(tx?.sphere_id, null);
    const dirty = await listDirty(db);
    assert.ok(dirty.some((row) => row.entity === 'spheres'));
    assert.ok(dirty.some((row) => row.entity === 'categories'));
    assert.ok(dirty.some((row) => row.entity === 'transactions'));
    await db.closeAsync();
  });

  it('deletes fund entries before the fund', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    await insertFund(db, 'fund_1');
    await insertFundEntry(db, 'entry_1', 'fund_1');

    await deleteFundRows(db, 'fund_1');

    assert.equal(await db.getFirstAsync('SELECT id FROM funds WHERE id = ?', ['fund_1']), null);
    assert.equal(await db.getFirstAsync('SELECT id FROM fund_entries WHERE id = ?', ['entry_1']), null);
    const dirty = await listDirty(db);
    assert.ok(dirty.some((row) => row.entity === 'funds'));
    assert.ok(dirty.some((row) => row.entity === 'fund_entries'));
    await db.closeAsync();
  });
});
