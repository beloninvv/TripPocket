import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  AccountSyncManager,
  accountFileName,
  openAccountSync,
  SyncAccountMismatchError,
  type AccountDependencies,
} from '../../src/sync/account';
import { runMigrations } from '../../src/db/migrations';
import type { SyncDatabase } from '../../src/sync/db';
import { listDirty } from '../../src/sync/store';
import { FakeSyncServer, FakeTransport } from './helpers/fakeServer';
import { insertSphere, makeClock, makeUuid, tempDir, dbPath } from './helpers/fixtures';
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
});
