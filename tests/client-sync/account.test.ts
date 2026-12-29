import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import {
  AccountSyncManager,
  accountFileName,
  openAccountSync,
  SyncAccountMismatchError,
  type AccountDependencies,
} from '../../src/sync/account';
import { runMigrations, TARGET_VERSION } from '../../src/db/migrations';
import type { SyncDatabase } from '../../src/sync/db';
import { SyncAccountChangedError } from '../../src/sync/errors';
import { getMeta } from '../../src/sync/schema';
import { listDirty } from '../../src/sync/store';
import { FakeSyncServer, FakeTransport } from './helpers/fakeServer';
import { createLocalDb, insertSphere, makeClock, makeUuid, tempDir, dbPath } from './helpers/fixtures';
import { NodeSyncDatabase } from './helpers/nodeDatabase';

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function makeDeps(
  dir: string,
  server: FakeSyncServer,
  overrides: Partial<AccountDependencies> = {}
): AccountDependencies {
  return {
    openDatabase: async (fileName) => new NodeSyncDatabase(dbPath(dir, fileName)),
    migrate: async (db) => runMigrations(db as unknown as Parameters<typeof runMigrations>[0]),
    hashUserId: async (userId) => sha256(userId),
    createTransport: (userId) => new FakeTransport(server, {}, userId),
    now: makeClock().now,
    uuid: makeUuid(),
    ...overrides,
  };
}

describe('account lifecycle', () => {
  it('derives a deterministic collision-safe file name without the raw user id', () => {
    const name = accountFileName('user@example.com', sha256('user@example.com'));
    assert.match(name, /^trippocket-account-[0-9a-f]{32}\.db$/);
    assert.equal(name.includes('user@example.com'), false);
    assert.equal(name, accountFileName('user@example.com', sha256('user@example.com')));
    assert.notEqual(
      accountFileName('user_a', sha256('user_a')),
      accountFileName('user_b', sha256('user_b'))
    );
  });

  it('keeps two accounts in separate databases and never mixes their rows', async () => {
    const dir = await tempDir();
    const serverA = new FakeSyncServer();
    serverA.sessionUserId = 'user_a';
    const serverB = new FakeSyncServer();
    serverB.sessionUserId = 'user_b';
    const depsA = makeDeps(dir, serverA);
    const depsB = makeDeps(dir, serverB);

    const a = await openAccountSync({ serverUserId: 'user_a', deps: depsA });
    assert.equal(a.fileName, accountFileName('user_a', sha256('user_a')));
    await insertSphere(a.db, 'only_in_a');

    const b = await openAccountSync({ serverUserId: 'user_b', deps: depsB });
    assert.notEqual(a.fileName, b.fileName);
    assert.equal(
      (await b.db.getFirstAsync('SELECT id FROM spheres WHERE id = ?', ['only_in_a'])),
      null
    );
    const bRows = await b.db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM spheres', []);
    assert.ok((bRows?.n ?? 0) > 0, 'fresh account receives migrated defaults');

    await a.close();
    await b.close();
  });

  it('serializes switching and publishes the active database to repositories', async () => {
    const dir = await tempDir();
    const server = new FakeSyncServer();
    const active: Array<SyncDatabase | null> = [];
    const deps = makeDeps(dir, server, {
      activateDatabase: (db) => active.push(db),
    });
    const manager = new AccountSyncManager(deps);

    const a = await manager.switchTo('user_a');
    assert.equal(manager.getCurrent(), a);
    assert.equal(active.length, 1);
    assert.equal(active[0], a.db);

    const same = await manager.switchTo('user_a');
    assert.equal(same, a);
    assert.equal(active.length, 1);

    server.sessionUserId = 'user_b';
    const [b, bAgain] = await Promise.all([
      manager.switchTo('user_b'),
      manager.switchTo('user_b'),
    ]);
    assert.equal(b, bAgain);
    assert.equal(manager.getCurrent(), b);
    assert.deepEqual(active, [a.db, null, b.db]);

    await manager.close();
    assert.equal(manager.getCurrent(), null);
    assert.equal(active[active.length - 1], null);
  });

  it('refuses a database that already belongs to another owner', async () => {
    const dir = await tempDir();
    const server = new FakeSyncServer();
    const constantHash = async () => 'c'.repeat(64);
    const depsA = makeDeps(dir, server, { hashUserId: constantHash });
    const a = await openAccountSync({ serverUserId: 'user_a', deps: depsA });
    await a.close();

    const depsB = makeDeps(dir, server, { hashUserId: constantHash });
    await assert.rejects(
      () => openAccountSync({ serverUserId: 'user_b', deps: depsB }),
      (error: unknown) =>
        error instanceof SyncAccountMismatchError &&
        error.storedOwner === 'user_a' &&
        error.requestedOwner === 'user_b'
    );
  });

  it('bootstraps a fresh empty account and uploads seeded defaults only on push', async () => {
    const dir = await tempDir();
    const server = new FakeSyncServer();
    const deps = makeDeps(dir, server);
    const account = await openAccountSync({ serverUserId: 'user_a', deps });
    const dirty = await listDirty(account.db);
    assert.ok(dirty.some((row) => row.entity === 'spheres'));
    assert.equal(server.cursor, 0n);

    const result = await account.runOnce();
    assert.equal(result.state, 'success', result.error ?? undefined);
    assert.equal(server.cursor > 0n, true);

    await account.close();
  });

  it('resumes first setup after interruption between business migrations and sync setup', async () => {
    const dir = await tempDir();
    const server = new FakeSyncServer();
    server.seed('spheres', 'restored', {
      name: 'Restored', icon: null, monthly_limit: null, daily_limit: null, is_default: false, sort_order: 0,
    });
    const deps = makeDeps(dir, server);
    const migrate = deps.migrate;
    const open = () => openAccountSync({ deps, serverUserId: 'user_a' });
    deps.migrate = async db => {
      await migrate(db);
      throw new Error('test interruption');
    };
    await assert.rejects(open(), /test interruption/);
    deps.migrate = migrate;
    const account = await open();
    assert.equal(account.fileName, accountFileName('user_a', sha256('user_a')));
    assert.equal(await getMeta(account.db, 'server_user_id'), 'user_a');
    assert.equal(await getMeta(account.db, 'bootstrap_origin'), 'fresh_seed');
    const restored = await account.db.getAllAsync<{ id: string }>('SELECT id FROM spheres', []);
    assert.deepEqual(restored.map(row => row.id), ['restored']);
    assert.deepEqual(await listDirty(account.db), []);
    await account.close();
  });

  it('rolls back migration changes and version together when first setup stops mid-step', async () => {
    const db = new NodeSyncDatabase(':memory:');
    const up = () => runMigrations(db as unknown as Parameters<typeof runMigrations>[0]);
    const exec = db.execAsync.bind(db);
    db.execAsync = async sql => {
      if (sql.includes('PRAGMA user_version = 1')) throw new Error('test interruption');
      return exec(sql);
    };
    await assert.rejects(up(), /test interruption/);
    assert.equal(await db.getFirstAsync("SELECT name FROM sqlite_master WHERE name='users'", []), null);
    db.execAsync = exec;
    await up();
    assert.equal((await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version', []))?.user_version, TARGET_VERSION);
    await db.closeAsync();
  });

  for (const owner of [null, 'user_b']) {
    it(`keeps an existing ${owner ? 'other-owner' : 'unclaimed'} file intact and opens only a confirmed server copy`, async () => {
      const dir = await tempDir();
      const primary = accountFileName('user_a', sha256('user_a'));
      const path = dbPath(dir, primary);
      const old = await createLocalDb(path, { owner });
      await insertSphere(old, 'pending_local_only');
      await old.closeAsync();
      const original = await readFile(path);
      const server = new FakeSyncServer();
      server.seed('spheres', 'from_server', {
        name: 'Server', icon: null, monthly_limit: null, daily_limit: null, is_default: false, sort_order: 0,
      });
      const transport = new FakeTransport(server);
      const locks: string[] = [];
      let held = false;
      const deps = makeDeps(dir, server, {
        allowServerCopy: true, createTransport: () => transport,
        accountLock: {
          async acquire(name) {
            assert.equal(held, false);
            locks.push(name);
            held = true;
            return { async release() { held = false; } };
          },
        },
      });
      const manager = new AccountSyncManager(deps);
      for (let attempt = 0; attempt < 2; attempt++) {
        await assert.rejects(manager.switchTo('user_a'), (error: unknown) =>
          error instanceof SyncAccountMismatchError && error.storedOwner === owner && error.canRestore);
        assert.equal(manager.getCurrent(), null);
        assert.equal(held, false);
      }
      await assert.rejects(manager.switchTo('user_a', { resumePolicy: 'trusted_offline', restoreFromServer: true }),
        (error: unknown) => error instanceof SyncAccountMismatchError && !error.canRestore);
      assert.equal(transport.meCalls, 0);
      server.sessionUserId = 'user_b';
      await assert.rejects(manager.switchTo('user_a', { restoreFromServer: true }), SyncAccountChangedError);
      assert.equal(transport.pullCalls.length, 0);
      assert.equal(transport.pushCalls.length, 0);
      assert.deepEqual(await readFile(path), original);

      server.sessionUserId = 'user_a';
      const copy = await manager.switchTo('user_a', { restoreFromServer: true });
      assert.equal(copy.fileName, primary.replace('trippocket-account-', 'trippocket-copy-'));
      assert.ok(Buffer.byteLength('/' + copy.fileName + '-journal') < 64);
      const restored = await copy.db.getAllAsync<{ id: string }>('SELECT id FROM spheres', []);
      assert.deepEqual(restored.map(row => row.id), ['from_server']);
      assert.equal((await copy.runOnce()).pushed, 0);
      await insertSphere(copy.db, 'new_pending');
      await manager.close();

      const before = transport.meCalls;
      const offline = await openAccountSync({ serverUserId: 'user_a', deps, resumePolicy: 'trusted_offline' });
      assert.equal(offline.fileName, copy.fileName);
      assert.equal(transport.meCalls, before);
      assert.ok(await offline.db.getFirstAsync("SELECT id FROM spheres WHERE id='new_pending'", []));
      assert.equal((await offline.runOnce()).pushed, 1);
      await offline.close();
      assert.equal(held, false);
      assert.deepEqual([...new Set(locks)], [`trippocket-account:${primary}`]);
      assert.equal(server.record('spheres', 'pending_local_only'), null);
      assert.ok(server.record('spheres', 'new_pending'));
      assert.deepEqual(await readFile(path), original);
    });
  }

  it('resumes a confirmed server copy from the last page without publishing a partial wallet', async () => {
    const dir = await tempDir();
    const path = dbPath(dir, accountFileName('user_a', sha256('user_a')));
    const original = await createLocalDb(path, { owner: null });
    await insertSphere(original, 'private_pending');
    await original.closeAsync();
    const before = await readFile(path);
    const server = new FakeSyncServer();
    for (const id of ['one', 'two']) {
      server.seed('spheres', id, {
        name: id, icon: null, monthly_limit: null, daily_limit: null, is_default: false, sort_order: 0,
      });
    }
    const transport = new FakeTransport(server, {
      onPull: (_cursor, _limit, call) => {
        if (call === 3) throw new Error('test interrupted download');
      },
    });
    let activations = 0;
    const manager = new AccountSyncManager(makeDeps(dir, server, {
      allowServerCopy: true, pullPageLimit: 1, createTransport: () => transport,
      activateDatabase: db => { if (db) activations++; },
    }));
    await assert.rejects(manager.switchTo('user_a', { restoreFromServer: true }), /interrupted download/);
    assert.equal(manager.getCurrent(), null);
    assert.equal(activations, 0);
    const copy = await manager.switchTo('user_a');
    assert.equal(activations, 1);
    assert.deepEqual(transport.pullCalls.map(call => call.cursor), ['0', '0', '1', '1']);
    const rows = await copy.db.getAllAsync<{ id: string }>('SELECT id FROM spheres ORDER BY id', []);
    assert.deepEqual(rows.map(row => row.id), ['one', 'two']);
    assert.equal(transport.pushCalls.length, 0);
    await manager.close();
    assert.deepEqual(await readFile(path), before);
  });

  it('never claims unversioned application tables or replaces a second unverified file', async () => {
    const dir = await tempDir();
    const primary = accountFileName('user_a', sha256('user_a'));
    const files = [primary, primary.replace('trippocket-account-', 'trippocket-copy-')].map(name => dbPath(dir, name));
    for (const path of files) {
      const db = new NodeSyncDatabase(path);
      await db.execAsync('CREATE TABLE saved (value TEXT);');
      await db.closeAsync();
    }
    const before = await Promise.all(files.map(path => readFile(path)));
    const server = new FakeSyncServer();
    const deps = makeDeps(dir, server, { allowServerCopy: true });
    await assert.rejects(openAccountSync({ serverUserId: 'user_a', deps, restoreFromServer: true }),
      (error: unknown) => error instanceof SyncAccountMismatchError && !error.canRestore);
    assert.deepEqual(await Promise.all(files.map(path => readFile(path))), before);
    assert.equal(server.cursor, 0n);
  });
});
