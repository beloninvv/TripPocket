import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { AccountSyncManager, openAccountSync, type AccountDependencies } from '../../src/sync/account';
import { applyPullPage } from '../../src/sync/apply';
import { prepareBatch } from '../../src/sync/batch';
import { runMigrations } from '../../src/db/migrations';
import { getMeta } from '../../src/sync/schema';
import { withWriteLock, type SyncDatabase } from '../../src/sync/db';
import type { JsonObject } from '../../src/sync/types';
import { isVersionString } from '../../src/sync/decimal';
import { SyncEngine } from '../../src/sync/engine';
import { SyncAccountChangedError, SyncBootstrapRequiredError } from '../../src/sync/errors';
import { AccountIdentityMismatchError } from '../../src/sync/identity';
import {
  createNoopLockAdapter,
  createWebLockAdapter,
  SyncLockBusyError,
  SyncLockUnsupportedError,
  type NavigatorLockManagerLike,
} from '../../src/sync/lock';
import {
  countOpenConflicts,
  getShadow,
  listDirty,
  listOutbox,
  upsertShadow,
} from '../../src/sync/store';
import { SyncNetworkError } from '../../src/sync/transport';
import { SyncProtocolError, validatePullResponse } from '../../src/sync/wire';
import { validateEntityData } from '../../src/sync/validate';
import { FakeSyncServer, FakeTransport, type TransportHooks } from './helpers/fakeServer';
import {
  createLocalDb,
  dbPath,
  insertSphere,
  makeClock,
  makeUuid,
  tempDir,
} from './helpers/fixtures';
import { NodeSyncDatabase } from './helpers/nodeDatabase';

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function sphereData(name: string): JsonObject {
  return {
    name,
    icon: null,
    monthly_limit: null,
    daily_limit: null,
    is_default: false,
    sort_order: 0,
  };
}

function makeDeps(
  dir: string,
  server: FakeSyncServer,
  options: {
    hooks?: TransportHooks;
    lock?: AccountDependencies['accountLock'];
    resumePolicy?: AccountDependencies['resumePolicy'];
    onOpen?: (fileName: string) => void;
  } = {}
): AccountDependencies {
  return {
    openDatabase: async (fileName) => {
      options.onOpen?.(fileName);
      return new NodeSyncDatabase(dbPath(dir, fileName));
    },
    migrate: async (db) => runMigrations(db as unknown as Parameters<typeof runMigrations>[0]),
    hashUserId: async (userId) => sha256(userId),
    createTransport: (userId) => new FakeTransport(server, options.hooks, userId),
    now: makeClock().now,
    uuid: makeUuid(),
    accountLock: options.lock ?? createNoopLockAdapter(),
    resumePolicy: options.resumePolicy,
  };
}

describe('review fix: stale echo and lost queue operations', () => {
  it('never rewinds the shadow or deletes an operation from an old pull echo', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const clock = makeClock();
    await insertSphere(db, 'sphere_echo', { name: 'A' });
    // The server had already confirmed version 3 before the local edit.
    await upsertShadow(db, 'spheres', 'sphere_echo', '3', false, sphereData('B') as never, clock.now());

    const prepared = await prepareBatch({
      db,
      now: clock.now(),
      uuid: makeUuid(),
    });
    assert.ok(prepared);
    assert.equal(prepared.operations[0]!.baseVersion, '3');
    assert.equal(prepared.operations[0]!.data?.name, 'A');
    const operationId = prepared.operations[0]!.operationId;

    // A stale journal page from version 1 (same content as the old local
    // draft) is not proof that this operation committed.
    await applyPullPage(
      db,
      [
        {
          cursor: '1',
          entity: 'spheres',
          key: 'sphere_echo',
          kind: 'put',
          version: '1',
          data: sphereData('A') as never,
        },
      ],
      '1',
      clock.now()
    );

    const shadow = await getShadow(db, 'spheres', 'sphere_echo');
    assert.equal(shadow?.version, '3');
    assert.equal(shadow?.data?.name, 'B');
    assert.deepEqual(
      (await listDirty(db)).map((row) => [row.entity, row.key]),
      [['spheres', 'sphere_echo']]
    );
    const outbox = await listOutbox(db);
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0]!.operationId, operationId);
    assert.equal(outbox[0]!.status, 'inflight');
    await db.closeAsync();
  });

  it('protects a queued delete from a stale recreate echo', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const clock = makeClock();
    await insertSphere(db, 'sphere_echo_delete', { name: 'Live' });
    await db.runAsync('DELETE FROM spheres WHERE id = ?', ['sphere_echo_delete']);
    await upsertShadow(
      db,
      'spheres',
      'sphere_echo_delete',
      '3',
      false,
      sphereData('Live') as never,
      clock.now()
    );

    const prepared = await prepareBatch({ db, now: clock.now(), uuid: makeUuid() });
    assert.ok(prepared);
    assert.equal(prepared.operations[0]!.kind, 'delete');
    assert.equal(prepared.operations[0]!.baseVersion, '3');

    await applyPullPage(
      db,
      [
        {
          cursor: '1',
          entity: 'spheres',
          key: 'sphere_echo_delete',
          kind: 'put',
          version: '1',
          data: sphereData('Live') as never,
        },
      ],
      '1',
      clock.now()
    );

    assert.equal(await db.getFirstAsync('SELECT id FROM spheres WHERE id = ?', ['sphere_echo_delete']), null);
    assert.equal((await listOutbox(db)).length, 1);
    assert.equal((await listDirty(db)).length, 1);
    await db.closeAsync();
  });

  it('keeps other in-flight operations when one batch operation conflicts', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const server = new FakeSyncServer();
    server.seed('spheres', 'sphere_a', sphereData('Server A'));
    const transport = new FakeTransport(server);
    const engine = new SyncEngine({
      db,
      serverUserId: 'user_a',
      transport,
      now: makeClock().now,
      uuid: makeUuid(),
    });

    await insertSphere(db, 'sphere_a', { name: 'Local A' });
    await insertSphere(db, 'sphere_b', { name: 'Local B' });
    const conflicted = await engine.runOnce();
    assert.equal(conflicted.state, 'conflict');

    // The conflicting operation is no longer queued; its batch neighbour is
    // still durable and replays on the next cycle.
    const afterConflict = await listOutbox(db);
    assert.deepEqual(afterConflict.map((entry) => entry.key), ['sphere_b']);
    assert.equal(afterConflict[0]!.status, 'inflight');

    // An old history page for B cannot acknowledge the in-flight operation.
    await applyPullPage(
      db,
      [
        {
          cursor: '1',
          entity: 'spheres',
          key: 'sphere_b',
          kind: 'put',
          version: '1',
          data: sphereData('Other device B') as never,
        },
      ],
      '1',
      makeClock().now()
    );
    assert.equal((await listOutbox(db)).length, 1);

    const [openConflict] = await engine.getConflicts();
    assert.ok(openConflict);
    await engine.resolveConflict(openConflict.id, 'use_remote');
    const retried = await engine.runOnce();
    assert.equal(retried.state, 'success', retried.error ?? undefined);
    assert.equal(server.record('spheres', 'sphere_b')?.data?.name, 'Local B');
    assert.equal((await listOutbox(db)).length, 0);
    await db.closeAsync();
  });
});

describe('review fix: offline account resume', () => {
  it('opens a completed owner-bound file offline and keeps its queue', async () => {
    const dir = await tempDir();
    const server = new FakeSyncServer();
    let offline = false;
    const hooks: TransportHooks = {
      me: () => {
        if (offline) throw new SyncNetworkError('offline');
        return server.me();
      },
    };
    const deps = makeDeps(dir, server, { hooks });

    const first = await openAccountSync({ serverUserId: 'user_a', deps });
    await insertSphere(first.db, 'sphere_offline', { name: 'Saved offline' });
    await first.runOnce();
    // A write queued before the app was closed must survive the offline reopen.
    await insertSphere(first.db, 'sphere_offline_queued', { name: 'Queued before close' });
    await first.close();

    // Scene: the app reopens while the network is down. The saved wallet must
    // be usable and the locally queued write must survive.
    offline = true;
    await insertSphereAfterOpen(dir, server, hooks, async (account) => {
      const row = await account.db.getFirstAsync<{ name: string }>(
        'SELECT name FROM spheres WHERE id = ?',
        ['sphere_offline']
      );
      assert.equal(row?.name, 'Saved offline');
      const queued = await account.db.getFirstAsync<{ name: string }>(
        'SELECT name FROM spheres WHERE id = ?',
        ['sphere_offline_queued']
      );
      assert.equal(queued?.name, 'Queued before close');
      const status = await account.getStatus();
      assert.equal(status.state, 'offline');
      assert.equal(status.bootstrap, 'complete');
      assert.equal(status.pendingCount, 1);
    });

    // A write made offline remains pending and can be pushed after recovery.
    const reopened = await openAccountSync({ serverUserId: 'user_a', deps });
    await insertSphere(reopened.db, 'sphere_offline_2', { name: 'Queued' });
    const status = await reopened.getStatus();
    assert.equal(status.pendingCount, 2);
    const failed = await reopened.runOnce();
    assert.equal(failed.state, 'offline');
    assert.equal((await reopened.getStatus()).pendingCount, 2);

    offline = false;
    const recovered = await reopened.runOnce();
    assert.equal(recovered.state, 'success', recovered.error ?? undefined);
    assert.equal((await reopened.getStatus()).pendingCount, 0);
    assert.equal(server.record('spheres', 'sphere_offline_queued')?.data?.name, 'Queued before close');
    assert.equal(server.record('spheres', 'sphere_offline_2')?.data?.name, 'Queued');
    await reopened.close();
  });

  it('trusted_offline skips /me only for an already completed owner-bound file', async () => {
    const dir = await tempDir();
    const server = new FakeSyncServer();
    let meCalls = 0;
    const hooks: TransportHooks = {
      me: () => {
        meCalls += 1;
        return server.me();
      },
    };
    const first = await openAccountSync({
      serverUserId: 'user_a',
      deps: makeDeps(dir, server, { hooks }),
    });
    await insertSphere(first.db, 'sphere_trusted', { name: 'Trusted offline' });
    await first.runOnce();
    await first.close();

    const before = meCalls;
    const reopened = await openAccountSync({
      serverUserId: 'user_a',
      deps: makeDeps(dir, server, { hooks, resumePolicy: 'trusted_offline' }),
    });
    assert.equal(meCalls, before);
    const status = await reopened.getStatus();
    assert.equal(status.state, 'offline');
    assert.equal(status.bootstrap, 'complete');
    assert.equal(
      (await reopened.db.getFirstAsync<{ name: string }>('SELECT name FROM spheres WHERE id = ?', [
        'sphere_trusted',
      ]))?.name,
      'Trusted offline'
    );
    await reopened.close();
  });

  it('refuses an incomplete account offline but retries it cleanly', async () => {
    const dir = await tempDir();
    const server = new FakeSyncServer();
    server.seed('spheres', 'cloud_sphere', sphereData('Cloud'));
    let offline = true;
    const deps = makeDeps(dir, server, {
      // Even an explicit offline policy cannot bootstrap a file that has never
      // completed its first sync.
      resumePolicy: 'trusted_offline',
      hooks: {
        me: () => {
          if (offline) throw new SyncNetworkError('offline');
          return server.me();
        },
      },
    });

    await assert.rejects(
      () => openAccountSync({ serverUserId: 'user_a', deps }),
      (error: unknown) => error instanceof SyncNetworkError
    );

    offline = false;
    const account = await openAccountSync({ serverUserId: 'user_a', deps });
    assert.equal(await getMeta(account.db, 'bootstrap_state'), 'complete');
    const cloud = await account.db.getFirstAsync<{ name: string }>(
      'SELECT name FROM spheres WHERE id = ?',
      ['cloud_sphere']
    );
    assert.equal(cloud?.name, 'Cloud');
    await account.close();
  });

  it('does not disguise a wrong owner or malformed /me as offline', async () => {
    const dir = await tempDir();
    const server = new FakeSyncServer();
    const deps = makeDeps(dir, server);
    const account = await openAccountSync({ serverUserId: 'user_a', deps });
    await account.close();

    server.sessionUserId = 'user_b';
    await assert.rejects(
      () => openAccountSync({ serverUserId: 'user_a', deps: makeDeps(dir, server) }),
      (error: unknown) => error instanceof SyncAccountChangedError
    );

    server.sessionUserId = 'user_a';
    const malformed = makeDeps(dir, server, {
      hooks: { me: () => ({ user: {} }) },
    });
    await assert.rejects(
      () => openAccountSync({ serverUserId: 'user_a', deps: malformed }),
      (error: unknown) => error instanceof SyncProtocolError
    );
  });

  /** Opens the same account once, runs a check, then closes it again. */
  async function insertSphereAfterOpen(
    dir: string,
    server: FakeSyncServer,
    hooks: TransportHooks,
    check: (account: Awaited<ReturnType<typeof openAccountSync>>) => Promise<void>
  ): Promise<void> {
    const account = await openAccountSync({
      serverUserId: 'user_a',
      deps: makeDeps(dir, server, { hooks }),
    });
    await check(account);
    await account.close();
  }
});

describe('review fix: durable bootstrap origin', () => {
  for (const failure of ['me', 'first-pull', 'later-page'] as const) {
    it(`retries a fresh account after its ${failure} failed and still restores the cloud`, async () => {
      const dir = await tempDir();
      const server = new FakeSyncServer();
      server.seed('spheres', 'cloud_origin', sphereData('Cloud origin'));
      server.seed('spheres', 'cloud_origin_2', sphereData('Cloud origin 2'));
      let fail = true;
      const hooks: TransportHooks = {
        me: () => {
          if (failure === 'me' && fail) throw new SyncNetworkError('offline');
          return server.me();
        },
        pullOverride: (cursor, limit) => {
          if (failure === 'first-pull' && fail) {
            fail = false;
            throw new SyncNetworkError('offline during first pull');
          }
          if (failure === 'later-page' && cursor === '1' && fail) {
            fail = false;
            throw new SyncNetworkError('offline during a later restore page');
          }
          return server.pull(cursor, limit);
        },
      };
      const deps = makeDeps(dir, server, { hooks });
      // Force the restore to span pages for the later-page scenario.
      deps.pullPageLimit = 1;

      await assert.rejects(
        () => openAccountSync({ serverUserId: 'user_a', deps }),
        (error: unknown) => error instanceof SyncNetworkError
      );
      // The fresh origin was written before the network work, so the reopened
      // file is still allowed to replace its seeded defaults.
      const raw = await openRaw(dbPath(dir, accountNameFor('user_a')));
      assert.equal(await getMeta(raw, 'bootstrap_origin'), 'fresh_seed');
      await raw.closeAsync();

      fail = false;
      const account = await openAccountSync({ serverUserId: 'user_a', deps });
      assert.equal(await getMeta(account.db, 'bootstrap_origin'), 'fresh_seed');
      assert.equal(await getMeta(account.db, 'bootstrap_state'), 'complete');
      assert.equal(
        (await account.db.getAllAsync<{ id: string }>(
          "SELECT id FROM spheres WHERE id LIKE 'cloud_origin%' ORDER BY id",
          []
        )).length,
        2
      );
      assert.equal(await countTable(account.db, 'spheres', 'sphere_daily'), 0);
      await account.close();
    });
  }

  it('does not clear an existing local wallet against a non-empty cloud', async () => {
    const dir = await tempDir();
    const fileName = accountNameFor('user_a');
    const file = dbPath(dir, fileName);
    // A previously written owner-bound file without a bootstrap origin (for
    // example after an app upgrade) is not a fresh seed.
    const db = await createLocalDb(file, { owner: 'user_a', bootstrap: 'required' });
    await db.closeAsync();
    const server = new FakeSyncServer();
    server.seed('spheres', 'cloud_legacy', sphereData('Cloud'));
    const deps = makeDeps(dir, server);

    await assert.rejects(
      () => openAccountSync({ serverUserId: 'user_a', deps }),
      (error: unknown) => error instanceof SyncBootstrapRequiredError
    );
    const raw = await openRaw(file);
    assert.equal(await getMeta(raw, 'bootstrap_origin'), 'existing_local');
    assert.ok(await raw.getFirstAsync('SELECT id FROM spheres WHERE id = ?', ['sphere_daily']));
    await raw.closeAsync();
  });
});

describe('review fix: account switching and identity', () => {
  it('returns each caller the account it requested instead of another switch result', async () => {
    const dir = await tempDir();
    const server = new FakeSyncServer();
    const deps = makeDeps(dir, server, {
      hooks: { me: (call) => ({ user: { id: 'ignored' } }) },
    });
    // Read the owner from the transport binding so two concurrent switches do
    // not depend on one mutable session value.
    deps.createTransport = (userId) =>
      new FakeTransport(server, { me: () => ({ user: { id: userId } }) }, userId);
    deps.hashUserId = async (userId) => sha256(userId);
    const manager = new AccountSyncManager(deps);

    const [a, b] = await Promise.all([manager.switchTo('user_a'), manager.switchTo('user_b')]);
    assert.equal(a.serverUserId, 'user_a');
    assert.equal(b.serverUserId, 'user_b');
    assert.equal(manager.getCurrent(), b);
    assert.throws(() => manager.assertWritable(a.identity), AccountIdentityMismatchError);
    assert.doesNotThrow(() => manager.assertWritable(b.identity));
    await manager.close();
  });

  it('queues a same-owner call behind a pending switch instead of returning a closing handle', async () => {
    const dir = await tempDir();
    const server = new FakeSyncServer();
    const deps = makeDeps(dir, server);
    deps.createTransport = (userId) =>
      new FakeTransport(server, { me: () => ({ user: { id: userId } }) }, userId);
    const manager = new AccountSyncManager(deps);

    const first = await manager.switchTo('user_a');
    const [b, aAgain] = await Promise.all([
      manager.switchTo('user_b'),
      manager.switchTo('user_a'),
    ]);
    assert.equal(manager.getCurrent(), aAgain);
    assert.equal(aAgain.serverUserId, 'user_a');
    // The intermediate B account was closed before A was reopened.
    const bResult = await b.runOnce();
    assert.equal(bResult.error, 'account closed');
    assert.equal((await first.runOnce()).error, 'account closed');
    await manager.close();
  });

  it('makes concurrent close calls idempotent', async () => {
    const dir = await tempDir();
    const server = new FakeSyncServer();
    const account = await openAccountSync({
      serverUserId: 'user_a',
      deps: makeDeps(dir, server),
    });
    await Promise.all([account.close(), account.close(), account.close()]);
    assert.throws(
      () => account.assertIdentity(account.identity),
      AccountIdentityMismatchError
    );
  });

  it('waits for an already queued business write before closing the handle', async () => {
    const dir = await tempDir();
    const server = new FakeSyncServer();
    const account = await openAccountSync({
      serverUserId: 'user_a',
      deps: makeDeps(dir, server),
    });
    const pendingWrite = withWriteLock(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      await insertSphere(account.db, 'sphere_late_write', { name: 'Settled before close' });
    });
    const closed = account.close();
    await Promise.all([pendingWrite, closed]);

    const reopened = new NodeSyncDatabase(dbPath(dir, accountNameFor('user_a')));
    assert.equal(
      (await reopened.getFirstAsync<{ name: string }>('SELECT name FROM spheres WHERE id = ?', [
        'sphere_late_write',
      ]))?.name,
      'Settled before close'
    );
    await reopened.closeAsync();
  });

  it('cleans up a failed open and lets the next switch succeed', async () => {
    const dir = await tempDir();
    const server = new FakeSyncServer();
    let wrongOwner = true;
    const deps = makeDeps(dir, server, {
      hooks: {
        me: () => ({ user: { id: wrongOwner ? 'user_b' : 'user_a' } }),
      },
    });
    const manager = new AccountSyncManager(deps);
    await assert.rejects(() => manager.switchTo('user_a'), SyncAccountChangedError);
    assert.equal(manager.getCurrent(), null);
    assert.equal(manager.getIdentity(), null);

    wrongOwner = false;
    const account = await manager.switchTo('user_a');
    assert.equal(manager.getCurrent(), account);
    assert.equal(account.identity.generation, 1);
    await manager.close();
  });
});

type FakeLockHandle = { name: string };

/** Minimal Web Locks implementation with strict ifAvailable semantics. */
class FakeLockManager implements NavigatorLockManagerLike {
  private held = new Map<string, () => void>();

  async request(
    name: string,
    options: { mode: 'exclusive'; ifAvailable: true },
    callback: (lock: FakeLockHandle | null) => Promise<void>
  ): Promise<unknown> {
    if (this.held.has(name)) return callback(null);
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.held.set(name, () => {
      this.held.delete(name);
      release();
    });
    try {
      return await callback({ name });
    } finally {
      // A callback that throws still terminates the request.
      this.held.delete(name);
      release();
    }
  }
}

describe('review fix: strict single-writer lock', () => {
  it('rejects a second tab, fails closed without Web Locks, and has no TTL', async () => {
    const manager = new FakeLockManager();
    const adapter = createWebLockAdapter(manager);
    const first = await adapter.acquire('account');
    await assert.rejects(() => adapter.acquire('account'), SyncLockBusyError);

    // Time passing does not expire a live lease: only release frees it.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await assert.rejects(() => adapter.acquire('account'), SyncLockBusyError);

    await first.release();
    const second = await adapter.acquire('account');
    await second.release();

    await assert.rejects(
      () => createWebLockAdapter(null).acquire('account'),
      SyncLockUnsupportedError
    );
  });

  it('suspends the active database before switching and restores legacy only on request', async () => {
    const dir = await tempDir();
    const server = new FakeSyncServer();
    const deps = makeDeps(dir, server);
    const events: string[] = [];
    deps.beginAccountMode = () => events.push('account_mode');
    deps.activateDatabase = (db) => events.push(db ? 'activate' : 'suspend');
    deps.endAccountMode = () => events.push('legacy_mode');
    const manager = new AccountSyncManager(deps);

    const a = await manager.switchTo('user_a');
    assert.deepEqual(events, ['account_mode', 'activate']);
    server.sessionUserId = 'user_b';
    const b = await manager.switchTo('user_b');
    assert.deepEqual(events, ['account_mode', 'activate', 'account_mode', 'suspend', 'activate']);
    assert.equal(manager.getCurrent(), b);
    assert.throws(() => manager.assertWritable(a.identity), AccountIdentityMismatchError);

    // The default close leaves explicit account mode suspended, never silently
    // falling back to the legacy wallet.
    await manager.close();
    assert.equal(events.at(-1), 'suspend');
    assert.ok(!events.includes('legacy_mode'));

    const legacy = new AccountSyncManager(deps);
    server.sessionUserId = 'user_a';
    await legacy.switchTo('user_a');
    await legacy.close({ resumeLegacy: true });
    assert.equal(events.at(-1), 'legacy_mode');
  });

  it('does not open the account file in a second tab until the first tab closes', async () => {
    const dir = await tempDir();
    const server = new FakeSyncServer();
    const manager = new FakeLockManager();
    const lock = createWebLockAdapter(manager);
    let opens = 0;
    const deps = makeDeps(dir, server, { lock, onOpen: () => (opens += 1) });

    const first = await openAccountSync({ serverUserId: 'user_a', deps });
    assert.equal(opens, 1);
    await assert.rejects(
      () => openAccountSync({ serverUserId: 'user_a', deps }),
      SyncLockBusyError
    );
    assert.equal(opens, 1);
    await first.close();

    const second = await openAccountSync({ serverUserId: 'user_a', deps });
    assert.equal(opens, 2);
    await second.close();
  });
});

describe('review fix: strict wire and conflict validation', () => {
  const page = (change: Record<string, unknown>) => ({
    changes: [change],
    nextCursor: '1',
    hasMore: false,
  });

  it('bounds versions to int64 and rejects zero change versions', () => {
    assert.equal(isVersionString('9223372036854775807'), true);
    assert.equal(isVersionString('9223372036854775808'), false);
    assert.equal(isVersionString('9999999999999999999'), false);
    assert.throws(
      () =>
        validatePullResponse(
          page({
            cursor: '1',
            entity: 'spheres',
            key: 'sphere_v',
            kind: 'put',
            version: '0',
            data: sphereData('V'),
          }),
          '0'
        ),
      SyncProtocolError
    );
  });

  it('rejects unknown fields, enums, settings and malformed conflict data', () => {
    assert.throws(
      () =>
        validatePullResponse(
          page({
            cursor: '1',
            entity: 'spheres',
            key: 'sphere_v',
            kind: 'put',
            version: '1',
            data: { ...sphereData('V'), extra: true },
          }),
          '0'
        ),
      SyncProtocolError
    );
    assert.throws(
      () =>
        validatePullResponse(
          page({
            cursor: '1',
            entity: 'settings',
            key: 'session_token',
            kind: 'put',
            version: '1',
            data: { value: 'secret' },
          }),
          '0'
        ),
      SyncProtocolError
    );
    assert.throws(
      () =>
        validatePullResponse(
          page({
            cursor: '1',
            entity: 'categories',
            key: 'cat_v',
            kind: 'put',
            version: '1',
            data: {
              name: 'Cat',
              icon: null,
              is_default: false,
              sort_order: 0,
              kind: 'transfer',
              sphere_id: null,
            },
          }),
          '0'
        ),
      SyncProtocolError
    );
  });

  it('allows server-legal note control characters but never NUL', () => {
    const transaction = {
      type: 'expense',
      amount: '10',
      currency: 'RUB',
      amount_home: null,
      rate_home: null,
      amount_base: null,
      rate_used: null,
      category_id: 'cat_1',
      sphere_id: null,
      trip_id: null,
      note: 'line one\nline two\t',
      one_time: false,
      spent_at: 1_700_000_000_000,
      created_at: 1_700_000_000_000,
    };
    assert.doesNotThrow(() => validateEntityData('transactions', 'tx_note', transaction));
    assert.throws(
      () => validateEntityData('transactions', 'tx_note', { ...transaction, note: 'bad\u0000' }),
      SyncProtocolError
    );
    assert.throws(
      () => validateEntityData('settings', 'language', { value: 'ru\u0000' }),
      SyncProtocolError
    );
  });

  it('rolls back the whole malformed page before any shadow or cursor write', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const beforeShadow = await getShadow(db, 'spheres', 'sphere_good');
    const beforeCursor = await getMeta(db, 'pull_cursor');

    await assert.rejects(() =>
      applyPullPage(
        db,
        [
          {
            cursor: '1',
            entity: 'spheres',
            key: 'sphere_good',
            kind: 'put',
            version: '1',
            data: sphereData('Good') as never,
          },
          {
            cursor: '2',
            entity: 'spheres',
            key: 'sphere_bad',
            kind: 'put',
            version: '2',
            data: { ...sphereData('Bad'), unknown: true } as never,
          },
        ],
        '2',
        makeClock().now()
      )
    );
    assert.equal(await getMeta(db, 'pull_cursor'), beforeCursor);
    assert.equal(beforeShadow, await getShadow(db, 'spheres', 'sphere_good'));
    assert.equal(await db.getFirstAsync('SELECT id FROM spheres WHERE id = ?', ['sphere_good']), null);
    await db.closeAsync();
  });

  it('rejects a conflict response for a different entity or key', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const server = new FakeSyncServer();
    let sent: { operationId: string; entity: string; key: string } | null = null;
    const transport = new FakeTransport(server, {
      pushOverride: (operations) => {
        const operation = operations[0]!;
        sent = { operationId: operation.operationId, entity: 'categories', key: operation.key };
        return {
          error: 'SYNC_CONFLICT',
          operationId: operation.operationId,
          entity: 'categories',
          key: operation.key,
          currentVersion: '1',
          deleted: false,
          data: { name: 'X', icon: null, is_default: false, sort_order: 0, kind: 'expense', sphere_id: null },
        };
      },
    });
    // The engine must reject the response before storing it as a conflict.
    const engine = new SyncEngine({
      db,
      serverUserId: 'user_a',
      transport,
      now: makeClock().now,
      uuid: makeUuid(),
    });
    await insertSphere(db, 'sphere_conflict_shape', { name: 'Local' });
    const result = await engine.runOnce();
    assert.equal(result.state, 'error');
    assert.equal((await countOpenConflicts(db)), 0);
    assert.equal((await listOutbox(db)).length, 1);
    assert.ok(sent);
    await db.closeAsync();
  });

  it('accepts the legal missing-row conflict (version 0, deleted false, data null)', async () => {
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

    await insertSphere(db, 'sphere_missing', { name: 'Never uploaded' });
    await upsertShadow(db, 'spheres', 'sphere_missing', '1', false, sphereData('Ghost') as never, makeClock().now());
    await db.runAsync('DELETE FROM spheres WHERE id = ?', ['sphere_missing']);

    const result = await engine.runOnce();
    assert.equal(result.state, 'conflict');
    const conflicts = await engine.getConflicts();
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0]!.remoteVersion, '0');
    assert.equal(conflicts[0]!.remoteDeleted, false);
    assert.equal(conflicts[0]!.remoteData, null);

    await engine.resolveConflict(conflicts[0]!.id, 'use_remote');
    assert.equal((await listDirty(db)).length, 0);
    assert.equal((await countOpenConflicts(db)), 0);
    assert.equal(await getShadow(db, 'spheres', 'sphere_missing'), null);
    await db.closeAsync();
  });
});

describe('review fix: pending status union', () => {
  it('counts a dirty row before any outbox operation is materialized', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const server = new FakeSyncServer();
    const engine = new SyncEngine({
      db,
      serverUserId: 'user_a',
      transport: new FakeTransport(server),
      now: makeClock().now,
      uuid: makeUuid(),
    });
    await insertSphere(db, 'sphere_pending', { name: 'Pending' });
    assert.equal((await listOutbox(db)).length, 0);
    const status = await engine.getStatus();
    assert.equal(status.pendingCount, 1);

    // Once materialized, the same record is not double counted.
    const prepared = await prepareBatch({ db, now: makeClock().now(), uuid: makeUuid() });
    assert.ok(prepared);
    assert.equal((await engine.getStatus()).pendingCount, 1);
    await db.closeAsync();
  });

  it('counts a conflict-blocked local change until it is resolved', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const server = new FakeSyncServer();
    server.seed('spheres', 'sphere_conflicted', sphereData('Server version'));
    const engine = new SyncEngine({
      db,
      serverUserId: 'user_a',
      transport: new FakeTransport(server),
      now: makeClock().now,
      uuid: makeUuid(),
    });

    await insertSphere(db, 'sphere_conflicted', { name: 'Local version' });
    const cycle = await engine.runOnce();
    assert.equal(cycle.state, 'conflict');
    const status = await engine.getStatus();
    assert.equal(status.pendingCount, 1);
    assert.equal(status.conflictCount, 1);
    // The conflicting outbox operation was replaced by an explicit conflict;
    // the dirty marker is what keeps the local change pending.
    assert.equal(status.inflightCount, 0);
    assert.equal((await engine.getPendingOperations()).length, 0);

    const [conflict] = await engine.getConflicts();
    await engine.resolveConflict(conflict!.id, 'use_remote');
    const resolved = await engine.getStatus();
    assert.equal(resolved.pendingCount, 0);
    assert.equal(resolved.conflictCount, 0);
    assert.equal(
      (await db.getFirstAsync<{ name: string }>('SELECT name FROM spheres WHERE id = ?', [
        'sphere_conflicted',
      ]))?.name,
      'Server version'
    );
    await db.closeAsync();
  });
});

async function countTable(db: SyncDatabase, table: string, id: string): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE id = ?`, [id]);
  return row?.n ?? 0;
}

async function openRaw(file: string): Promise<NodeSyncDatabase> {
  return new NodeSyncDatabase(file);
}

function accountNameFor(userId: string): string {
  // Mirrors accountFileName without importing internals into the assertion.
  return `trippocket-account-${sha256(userId).slice(0, 32)}.db`;
}
