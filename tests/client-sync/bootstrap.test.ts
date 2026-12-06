import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  bootstrapAccount,
  isBootstrapComplete,
  SyncAccountChangedError,
  SyncBootstrapRequiredError,
} from '../../src/sync/bootstrap';
import { getMeta } from '../../src/sync/schema';
import { countOutbox, listDirty } from '../../src/sync/store';
import { SyncNetworkError } from '../../src/sync/transport';
import { FakeSyncServer, FakeTransport } from './helpers/fakeServer';
import { createLocalDb, dbPath, makeClock, tempDir } from './helpers/fixtures';

const cloudSphere = {
  name: 'Cloud wallet',
  icon: null,
  monthly_limit: null,
  daily_limit: null,
  is_default: false,
  sort_order: 0,
};

describe('bootstrap', () => {
  it('keeps seeded defaults and enqueues them when the server is empty', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir), { owner: 'user_a', bootstrap: 'required' });
    const server = new FakeSyncServer();
    const transport = new FakeTransport(server);

    const result = await bootstrapAccount({
      db,
      transport,
      expectedUserId: 'user_a',
      now: makeClock().now,
      fresh: true,
    });
    assert.equal(result.restoredFromCloud, false);
    assert.equal(await isBootstrapComplete(db), true);
    assert.equal(await getMeta(db, 'pull_cursor'), '0');
    assert.ok((await listDirty(db)).length > 0);
    assert.equal(await countOutbox(db), 0);
    await db.closeAsync();
  });

  it('restores a non-empty cloud baseline without reviving local defaults', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir), { owner: 'user_a', bootstrap: 'required' });
    const server = new FakeSyncServer();
    server.seed('spheres', 'cloud_sphere', cloudSphere);
    const transport = new FakeTransport(server);

    const result = await bootstrapAccount({
      db,
      transport,
      expectedUserId: 'user_a',
      now: makeClock().now,
      fresh: true,
    });
    assert.equal(result.restoredFromCloud, true);
    assert.equal(await isBootstrapComplete(db), true);
    assert.equal(await getMeta(db, 'pull_cursor'), '1');
    assert.equal(await listDirty(db).then((rows) => rows.length), 0);
    assert.equal(await countOutbox(db), 0);
    const cloud = await db.getFirstAsync<{ name: string }>(
      'SELECT name FROM spheres WHERE id = ?',
      ['cloud_sphere']
    );
    assert.equal(cloud?.name, 'Cloud wallet');
    const defaults = await db.getAllAsync<{ id: string }>(
      "SELECT id FROM spheres WHERE id IN ('sphere_daily', 'sphere_major', 'sphere_home', 'sphere_travel')",
      []
    );
    assert.equal(defaults.length, 0);
    await db.closeAsync();
  });

  it('refuses to clear a pre-existing local wallet against a non-empty cloud', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir), { owner: 'user_a', bootstrap: 'required' });
    const server = new FakeSyncServer();
    server.seed('spheres', 'cloud_sphere', cloudSphere);
    const transport = new FakeTransport(server);

    await assert.rejects(
      () =>
        bootstrapAccount({
          db,
          transport,
          expectedUserId: 'user_a',
          now: makeClock().now,
          fresh: false,
        }),
      SyncBootstrapRequiredError
    );
    assert.equal(await isBootstrapComplete(db), false);
    assert.equal(await getMeta(db, 'pull_cursor'), '0');
    const localDefault = await db.getFirstAsync('SELECT id FROM spheres WHERE id = ?', ['sphere_daily']);
    assert.ok(localDefault);
    await db.closeAsync();
  });

  it('rejects a different authenticated owner before touching local data', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir), { owner: 'user_a', bootstrap: 'required' });
    const server = new FakeSyncServer();
    server.sessionUserId = 'user_b';
    const transport = new FakeTransport(server);

    await assert.rejects(
      () =>
        bootstrapAccount({
          db,
          transport,
          expectedUserId: 'user_a',
          now: makeClock().now,
          fresh: true,
        }),
      SyncAccountChangedError
    );
    assert.equal(await isBootstrapComplete(db), false);
    await db.closeAsync();
  });

  it('does not move the cursor or clear defaults when the first page is malformed', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir), { owner: 'user_a', bootstrap: 'required' });
    const server = new FakeSyncServer();
    const transport = new FakeTransport(server, {
      pullOverride: () => ({ changes: [{ cursor: '9' }], nextCursor: '9', hasMore: false }),
    });

    await assert.rejects(() =>
      bootstrapAccount({
        db,
        transport,
        expectedUserId: 'user_a',
        now: makeClock().now,
        fresh: true,
      })
    );
    assert.equal(await isBootstrapComplete(db), false);
    assert.equal(await getMeta(db, 'pull_cursor'), '0');
    assert.ok(await db.getFirstAsync('SELECT id FROM spheres WHERE id = ?', ['sphere_daily']));
    await db.closeAsync();
  });

  it('resumes a partially applied restore from its durable cursor', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir), { owner: 'user_a', bootstrap: 'required' });
    const server = new FakeSyncServer();
    server.seed('spheres', 'cloud_one', cloudSphere);
    server.seed('spheres', 'cloud_two', { ...cloudSphere, name: 'Second wallet' });
    let failNext = true;
    const transport = new FakeTransport(server, {
      pullOverride: (cursor, limit) => {
        if (cursor === '1' && failNext) {
          failNext = false;
          throw new SyncNetworkError('offline during restore');
        }
        return server.pull(cursor, limit);
      },
    });

    await assert.rejects(() =>
      bootstrapAccount({
        db,
        transport,
        expectedUserId: 'user_a',
        now: makeClock().now,
        fresh: true,
        pullPageLimit: 1,
      })
    );
    assert.equal(await isBootstrapComplete(db), false);
    assert.equal(await getMeta(db, 'bootstrap_state'), 'restoring');
    assert.equal(await getMeta(db, 'pull_cursor'), '1');
    assert.equal(
      (await db.getAllAsync<{ id: string }>("SELECT id FROM spheres WHERE id LIKE 'cloud_%'", [])).length,
      1
    );

    const resumed = await bootstrapAccount({
      db,
      transport,
      expectedUserId: 'user_a',
      now: makeClock().now,
      fresh: true,
      pullPageLimit: 1,
    });
    assert.equal(resumed.restoredFromCloud, true);
    assert.equal(await isBootstrapComplete(db), true);
    assert.equal(await getMeta(db, 'pull_cursor'), '2');
    assert.equal(
      (await db.getAllAsync<{ id: string }>("SELECT id FROM spheres WHERE id LIKE 'cloud_%'", [])).length,
      2
    );
    await db.closeAsync();
  });
});
