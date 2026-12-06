import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyPullPage } from '../../src/sync/apply';
import { SyncEngine } from '../../src/sync/engine';
import { upsertShadow } from '../../src/sync/store';
import type { JsonObject, WireChange } from '../../src/sync/types';
import { FakeSyncServer, FakeTransport } from './helpers/fakeServer';
import {
  createLocalDb,
  dbPath,
  insertSphere,
  makeClock,
  makeUuid,
  tempDir,
} from './helpers/fixtures';

const baseSphere: JsonObject = {
  name: 'Cloud',
  icon: null,
  monthly_limit: null,
  daily_limit: null,
  is_default: false,
  sort_order: 0,
};

function change(overrides: Partial<WireChange>): WireChange {
  return {
    cursor: '2',
    entity: 'spheres',
    key: 'sphere_1',
    kind: 'put',
    version: '2',
    data: baseSphere,
    ...overrides,
  };
}

describe('remote settings apply', () => {
  it('accepts the empty active_trip_id the app stores after deleting the last trip', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const clock = makeClock();

    const result = await applyPullPage(
      db,
      [
        {
          cursor: '1',
          entity: 'settings',
          key: 'active_trip_id',
          kind: 'put',
          version: '1',
          data: { value: '' },
        },
      ],
      '1',
      clock.now()
    );

    assert.deepEqual(result, { applied: 1, conflicts: 0 });
    const row = await db.getFirstAsync<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'active_trip_id'",
      []
    );
    assert.equal(row?.value, '');
  });
});

describe('pull conflicts', () => {
  it('records a conflict instead of overwriting a dirty local row', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const clock = makeClock();
    await insertSphere(db, 'sphere_1', { name: 'Local edit' });
    await upsertShadow(db, 'spheres', 'sphere_1', '1', false, baseSphere, clock.now());

    const result = await applyPullPage(
      db,
      [change({ data: { ...baseSphere, name: 'Remote edit' } })],
      '2',
      clock.now()
    );
    assert.equal(result.conflicts, 1);
    const local = await db.getFirstAsync<{ name: string }>('SELECT name FROM spheres WHERE id = ?', ['sphere_1']);
    assert.equal(local?.name, 'Local edit');
    const shadow = await db.getFirstAsync<{ version: string }>(
      "SELECT version FROM sync_shadow WHERE entity = 'spheres' AND key = 'sphere_1'",
      []
    );
    assert.equal(shadow?.version, '2');

    const conflicts = await db.getAllAsync<{ id: number; remote_data: string }>(
      'SELECT id, remote_data FROM sync_conflicts WHERE resolved_at IS NULL',
      []
    );
    assert.equal(conflicts.length, 1);
    await db.closeAsync();
  });

  it('ignores a stale echo that is older than the shadow without a conflict', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const clock = makeClock();
    await insertSphere(db, 'sphere_1', { name: 'Local edit' });
    await upsertShadow(db, 'spheres', 'sphere_1', '2', false, baseSphere, clock.now());

    const result = await applyPullPage(
      db,
      [change({ version: '1', data: { ...baseSphere, name: 'Old cloud' } })],
      '3',
      clock.now()
    );
    assert.equal(result.conflicts, 0);
    assert.equal(result.applied, 0);
    const local = await db.getFirstAsync<{ name: string }>('SELECT name FROM spheres WHERE id = ?', ['sphere_1']);
    assert.equal(local?.name, 'Local edit');
    const conflicts = await db.getAllAsync('SELECT id FROM sync_conflicts', []);
    assert.equal(conflicts.length, 0);
    await db.closeAsync();
  });

  it('applies remote rows when the local row is clean', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const result = await applyPullPage(
      db,
      [change({ data: { ...baseSphere, name: 'Applied' } })],
      '2',
      1_700_000_000_000
    );
    assert.equal(result.applied, 1);
    const local = await db.getFirstAsync<{ name: string }>('SELECT name FROM spheres WHERE id = ?', ['sphere_1']);
    assert.equal(local?.name, 'Applied');
    await db.closeAsync();
  });

  it('resolves a conflict with the remote snapshot and clears the dirty marker', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const clock = makeClock();
    const engine = new SyncEngine({
      db,
      serverUserId: 'user_a',
      transport: new FakeTransport(new FakeSyncServer()),
      now: clock.now,
      uuid: makeUuid(),
    });
    await insertSphere(db, 'sphere_1', { name: 'Local edit' });
    await upsertShadow(db, 'spheres', 'sphere_1', '1', false, baseSphere, clock.now());
    await applyPullPage(
      db,
      [change({ data: { ...baseSphere, name: 'Remote edit' } })],
      '2',
      clock.now()
    );
    const [conflict] = await engine.getConflicts();
    assert.ok(conflict);
    await engine.resolveConflict(conflict.id, 'use_remote');

    const local = await db.getFirstAsync<{ name: string }>('SELECT name FROM spheres WHERE id = ?', ['sphere_1']);
    assert.equal(local?.name, 'Remote edit');
    assert.equal((await engine.getConflicts()).length, 0);
    const dirty = await db.getAllAsync('SELECT * FROM sync_dirty', []);
    assert.equal(dirty.length, 0);
    await db.closeAsync();
  });

  it('applies a remote delete when resolving with use_remote', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const clock = makeClock();
    const engine = new SyncEngine({
      db,
      serverUserId: 'user_a',
      transport: new FakeTransport(new FakeSyncServer()),
      now: clock.now,
      uuid: makeUuid(),
    });
    await insertSphere(db, 'sphere_1');
    await upsertShadow(db, 'spheres', 'sphere_1', '1', false, baseSphere, clock.now());
    await applyPullPage(
      db,
      [change({ kind: 'delete', data: null })],
      '2',
      clock.now()
    );
    const [conflict] = await engine.getConflicts();
    assert.ok(conflict);
    assert.equal(conflict.remoteDeleted, true);
    await engine.resolveConflict(conflict.id, 'use_remote');
    assert.equal(
      await db.getFirstAsync('SELECT id FROM spheres WHERE id = ?', ['sphere_1']),
      null
    );
    await db.closeAsync();
  });
});
