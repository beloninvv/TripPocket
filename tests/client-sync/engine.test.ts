import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SyncEngine } from '../../src/sync/engine';
import { getMeta } from '../../src/sync/schema';
import { countOutbox, listDirty, listOutbox } from '../../src/sync/store';
import { RequestTimeout } from '../../src/lib/requestDeadline';
import { SyncAuthError, SyncHttpError, SyncNetworkError } from '../../src/sync/transport';
import { FakeSyncServer, FakeTransport } from './helpers/fakeServer';
import { NodeSyncDatabase } from './helpers/nodeDatabase';
import {
  createLocalDb,
  dbPath,
  insertCategory,
  insertSphere,
  insertTransaction,
  insertTrip,
  makeClock,
  makeUuid,
  tempDir,
} from './helpers/fixtures';

function makeEngine(
  db: NodeSyncDatabase,
  transport: FakeTransport,
  options: { clock?: ReturnType<typeof makeClock>; userId?: string } = {}
) {
  const clock = options.clock ?? makeClock();
  return new SyncEngine({
    db,
    serverUserId: options.userId ?? 'user_a',
    transport,
    now: clock.now,
    uuid: makeUuid(),
    pullPageLimit: 100,
  });
}

describe('sync engine', () => {
  it('pushes offline changes, then pulls and persists the cursor', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const server = new FakeSyncServer();
    const transport = new FakeTransport(server);
    const engine = makeEngine(db, transport);

    await insertSphere(db, 'sphere_1', { name: 'Wallet' });
    const result = await engine.runOnce();
    assert.equal(result.state, 'success', result.error ?? undefined);
    assert.equal(result.pushed, 1);
    assert.equal(server.record('spheres', 'sphere_1')?.version, 1n);
    assert.equal(server.record('spheres', 'sphere_1')?.data?.name, 'Wallet');
    assert.equal(await getMeta(db, 'pull_cursor'), '1');
    assert.equal(await countOutbox(db), 0);

    const clean = await engine.runOnce();
    assert.equal(clean.pushed, 0);
    assert.equal(server.cursor, 1n);
    await db.closeAsync();
  });

  it('retries a lost response with the same operation ids and payload', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const server = new FakeSyncServer();
    const transport = new FakeTransport(server, { loseResponseOnce: true });
    const engine = makeEngine(db, transport);

    await insertSphere(db, 'sphere_1', { name: 'Stable' });
    const first = await engine.runOnce();
    assert.equal(first.state, 'offline');
    assert.equal(server.record('spheres', 'sphere_1')?.version, 1n);
    assert.equal(await countOutbox(db, 'inflight'), 1);

    const sentIds = transport.pushCalls[0]!.map((operation) => operation.operationId);
    const sentPayloads = transport.pushCalls[0]!.map((operation) => operation.data);
    const second = await engine.runOnce();
    assert.equal(second.state, 'success', second.error ?? undefined);
    assert.deepEqual(
      transport.pushCalls[1]!.map((operation) => operation.operationId),
      sentIds
    );
    assert.deepEqual(
      transport.pushCalls[1]!.map((operation) => operation.data),
      sentPayloads
    );
    assert.equal(server.record('spheres', 'sphere_1')?.version, 1n);
    await db.closeAsync();
  });

  it('keeps a newer local edit when an in-flight push is acknowledged', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const server = new FakeSyncServer();
    const transport = new FakeTransport(server, {
      afterPush: async (operations, _response, call) => {
        if (call === 1 && operations.some((operation) => operation.entity === 'spheres')) {
          await db.runAsync("UPDATE spheres SET name = 'Edited during push' WHERE id = 'sphere_1'", []);
        }
      },
    });
    const engine = makeEngine(db, transport);

    await insertSphere(db, 'sphere_1', { name: 'Original' });
    const first = await engine.runOnce();
    assert.equal(first.state, 'success', first.error ?? undefined);
    // The same cycle drains the edit that arrived while the first push was in
    // flight, using the confirmed version as the next base.
    assert.equal(server.record('spheres', 'sphere_1')?.data?.name, 'Edited during push');
    assert.equal(server.record('spheres', 'sphere_1')?.version, 2n);
    assert.equal(transport.pushCalls[1]![0]!.baseVersion, '1');
    const local = await db.getFirstAsync<{ name: string }>('SELECT name FROM spheres WHERE id = ?', ['sphere_1']);
    assert.equal(local?.name, 'Edited during push');

    const second = await engine.runOnce();
    assert.equal(second.state, 'success', second.error ?? undefined);
    assert.equal(second.pushed, 0);
    await db.closeAsync();
  });

  it('sends a versioned delete when the row is deleted during an in-flight put', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const server = new FakeSyncServer();
    const transport = new FakeTransport(server, {
      afterPush: async (operations) => {
        if (operations.some((operation) => operation.entity === 'spheres')) {
          await db.runAsync('DELETE FROM spheres WHERE id = ?', ['sphere_1']);
        }
      },
    });
    const engine = makeEngine(db, transport);

    await insertSphere(db, 'sphere_1');
    const first = await engine.runOnce();
    assert.equal(first.state, 'success', first.error ?? undefined);
    assert.equal(transport.pushCalls[1]![0]!.kind, 'delete');
    assert.equal(transport.pushCalls[1]![0]!.baseVersion, '1');
    assert.equal(server.record('spheres', 'sphere_1')?.version, 2n);
    assert.equal(server.record('spheres', 'sphere_1')?.deleted, true);

    const second = await engine.runOnce();
    assert.equal(second.state, 'success', second.error ?? undefined);
    assert.equal(second.pushed, 0);
    await db.closeAsync();
  });

  it('turns a CAS conflict into an explicit record and keeps local data', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const server = new FakeSyncServer();
    const transport = new FakeTransport(server);
    const engine = makeEngine(db, transport);

    server.seed('spheres', 'sphere_1', {
      name: 'Cloud',
      icon: null,
      monthly_limit: null,
      daily_limit: null,
      is_default: false,
      sort_order: 0,
    });
    const pulled = await engine.runOnce();
    assert.equal(pulled.state, 'success', pulled.error ?? undefined);

    await db.runAsync("UPDATE spheres SET name = 'Local edit' WHERE id = 'sphere_1'", []);
    server.seed('spheres', 'sphere_1', {
      name: 'Other device',
      icon: null,
      monthly_limit: null,
      daily_limit: null,
      is_default: false,
      sort_order: 0,
    });

    const conflictRun = await engine.runOnce();
    assert.equal(conflictRun.state, 'conflict');
    const conflicts = await engine.getConflicts();
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0]!.remoteVersion, '2');
    const local = await db.getFirstAsync<{ name: string }>('SELECT name FROM spheres WHERE id = ?', ['sphere_1']);
    assert.equal(local?.name, 'Local edit');
    assert.equal((await listOutbox(db)).length, 0);

    // Nothing replays automatically while the conflict is open.
    const blocked = await engine.runOnce();
    assert.equal(blocked.pushed, 0);
    assert.equal(server.record('spheres', 'sphere_1')?.data?.name, 'Other device');

    await engine.resolveConflict(conflicts[0]!.id, 'keep_local');
    const resolved = await engine.runOnce();
    assert.equal(resolved.state, 'success', resolved.error ?? undefined);
    assert.equal(server.record('spheres', 'sphere_1')?.version, 3n);
    assert.equal(server.record('spheres', 'sphere_1')?.data?.name, 'Local edit');
    await db.closeAsync();
  });

  it('applies pull pages page-by-page and replays safely', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const server = new FakeSyncServer();
    for (let index = 0; index < 5; index++) {
      server.seed('spheres', `sync_test_sphere_${index}`, {
        name: `Sphere ${index}`,
        icon: null,
        monthly_limit: null,
        daily_limit: null,
        is_default: false,
        sort_order: index,
      });
    }
    const transport = new FakeTransport(server);
    const clock = makeClock();
    const engine = new SyncEngine({
      db,
      serverUserId: 'user_a',
      transport,
      now: clock.now,
      uuid: makeUuid(),
      pullPageLimit: 2,
    });

    const result = await engine.runOnce();
    assert.equal(result.state, 'success', result.error ?? undefined);
    assert.deepEqual(
      transport.pullCalls.map((call) => call.cursor),
      ['0', '2', '4']
    );
    assert.equal(await getMeta(db, 'pull_cursor'), '5');
    const rows = await db.getAllAsync<{ id: string }>(
      "SELECT id FROM spheres WHERE id LIKE 'sync_test_sphere_%' ORDER BY id",
      []
    );
    assert.equal(rows.length, 5);

    // A full rebuild from cursor 0 is idempotent.
    await db.runAsync("UPDATE sync_meta SET value = '0' WHERE key = 'pull_cursor'", []);
    const rebuild = await engine.runOnce();
    assert.equal(rebuild.state, 'success', rebuild.error ?? undefined);
    const rebuilt = await db.getAllAsync<{ id: string }>(
      "SELECT id FROM spheres WHERE id LIKE 'sync_test_sphere_%' ORDER BY id",
      []
    );
    assert.deepEqual(rebuilt, rows);
    await db.closeAsync();
  });

  it('rejects a malformed pull page without moving the cursor or applying rows', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const server = new FakeSyncServer();
    server.seed('spheres', 'sphere_1', {
      name: 'One',
      icon: null,
      monthly_limit: null,
      daily_limit: null,
      is_default: false,
      sort_order: 0,
    });
    const transport = new FakeTransport(server, {
      pullOverride: () => ({
        changes: [
          {
            cursor: '1',
            entity: 'spheres',
            key: 'sphere_1',
            kind: 'put',
            version: '1',
            data: { name: 'One' },
          },
        ],
        nextCursor: '7',
        hasMore: false,
      }),
    });
    const engine = makeEngine(db, transport);
    const result = await engine.runOnce();
    assert.equal(result.state, 'error');
    assert.equal(await getMeta(db, 'pull_cursor'), '0');
    assert.equal((await db.getAllAsync("SELECT id FROM spheres WHERE id IN ('sphere_1', 'sphere_2', 'sphere_broken')", [])).length, 0);
    await db.closeAsync();
  });

  it('rolls back a pull page when a later change cannot be applied', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const server = new FakeSyncServer();
    const valid = {
      name: 'Valid',
      icon: null,
      monthly_limit: null,
      daily_limit: null,
      is_default: false,
      sort_order: 0,
    };
    server.seed('spheres', 'sphere_1', valid);
    server.seed('spheres', 'sphere_2', valid);
    let injected = false;
    const transport = new FakeTransport(server, {
      pullOverride: (cursor, limit) => {
        if (injected) return server.pull(cursor, limit);
        injected = true;
        return {
          changes: [
            {
              cursor: '1',
              entity: 'spheres',
              key: 'sphere_1',
              kind: 'put',
              version: '1',
              data: valid,
            },
            {
              cursor: '2',
              entity: 'spheres',
              key: 'sphere_broken',
              kind: 'put',
              version: '1',
              data: { name: 123 },
            },
          ],
          nextCursor: '2',
          hasMore: false,
        };
      },
    });
    const engine = makeEngine(db, transport);
    const result = await engine.runOnce();
    assert.equal(result.state, 'error');
    assert.equal(await getMeta(db, 'pull_cursor'), '0');
    assert.equal((await db.getAllAsync("SELECT id FROM spheres WHERE id IN ('sphere_1', 'sphere_2', 'sphere_broken')", [])).length, 0);
    await db.closeAsync();
  });

  it('pauses on 401 without dropping the queue, then resumes', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const server = new FakeSyncServer();
    const transport = new FakeTransport(server);
    const engine = makeEngine(db, transport);
    await insertSphere(db, 'sphere_1');

    transport.hooks.me = () => {
      throw new SyncAuthError();
    };
    const paused = await engine.runOnce();
    assert.equal(paused.state, 'paused_auth');
    assert.equal((await listDirty(db)).length, 1);
    assert.equal(transport.pushCalls.length, 0);

    transport.hooks.me = () => undefined;
    const resumed = await engine.runOnce();
    assert.equal(resumed.state, 'success', resumed.error ?? undefined);
    assert.equal(server.record('spheres', 'sphere_1')?.version, 1n);
    await db.closeAsync();
  });

  it('stops before pushing when the session owner changed', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const server = new FakeSyncServer();
    const transport = new FakeTransport(server, { me: () => ({ user: { id: 'user_b' } }) });
    const engine = makeEngine(db, transport);
    await insertSphere(db, 'sphere_1');

    const result = await engine.runOnce();
    assert.equal(result.state, 'account_changed');
    assert.equal(transport.pushCalls.length, 0);
    assert.equal((await listDirty(db)).length, 1);
    await db.closeAsync();
  });

  it('single-flights concurrent cycles', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const server = new FakeSyncServer();
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const transport = new FakeTransport(server, {
      onPush: async () => {
        await gate;
      },
    });
    const engine = makeEngine(db, transport);
    await insertSphere(db, 'sphere_1');

    const first = engine.runOnce();
    const second = engine.runOnce();
    assert.equal(first, second);
    release!();
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.state, 'success', a.error ?? undefined);
    assert.equal(b.state, 'success', b.error ?? undefined);
    assert.equal(transport.pushCalls.length, 1);
    await db.closeAsync();
  });

  it('stop aborts the loop and waits for an in-flight cycle', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const server = new FakeSyncServer();
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started: (() => void) | null = null;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const transport = new FakeTransport(server, {
      onPush: async () => {
        started!();
        await gate;
      },
    });
    const engine = makeEngine(db, transport);
    await insertSphere(db, 'sphere_1');
    engine.start();
    await startedPromise;
    const stopping = engine.stop();
    release!();
    await stopping;
    assert.equal(await countOutbox(db, 'inflight'), 1);
    await db.closeAsync();
  });

  it('splits large dependency deletes into bounded ordered batches', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const server = new FakeSyncServer();
    const transport = new FakeTransport(server);
    const engine = makeEngine(db, transport);

    await insertSphere(db, 'sphere_1');
    await insertCategory(db, 'cat_1', { sphere_id: 'sphere_1' });
    await insertTrip(db, 'trip_1');
    for (let index = 0; index < 130; index++) {
      await insertTransaction(db, `tx_${index}`, {
        category_id: 'cat_1',
        sphere_id: 'sphere_1',
        trip_id: 'trip_1',
      });
    }
    const upload = await engine.runOnce();
    assert.equal(upload.state, 'success', upload.error ?? undefined);
    assert.equal(server.all('transactions').length, 130);

    await db.runAsync("DELETE FROM transactions WHERE trip_id = 'trip_1'", []);
    await db.runAsync("DELETE FROM trips WHERE id = 'trip_1'", []);
    const deletes = await engine.runOnce();
    assert.equal(deletes.state, 'success', deletes.error ?? undefined);
    assert.equal(server.record('trips', 'trip_1')?.deleted, true);
    assert.equal(server.all('transactions').filter((row) => !row.record.deleted).length, 0);
    assert.ok(transport.pushCalls.length >= 3);
    for (const call of transport.pushCalls) {
      assert.ok(call.length <= 100);
    }
    await db.closeAsync();
  });

  it('does not treat a push cursor as the pull cursor', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    const server = new FakeSyncServer();
    const transport = new FakeTransport(server);
    const engine = makeEngine(db, transport);
    await insertSphere(db, 'sphere_1');
    await engine.runOnce();
    // The push response cursor was 1, but the pull cursor is only advanced by
    // the pull endpoint, which also returns 1 here. Reset it to 0 and confirm a
    // later push never writes its cursor into meta.
    await db.runAsync("UPDATE sync_meta SET value = '0' WHERE key = 'pull_cursor'", []);
    await db.runAsync("UPDATE spheres SET name = 'Changed' WHERE id = 'sphere_1'", []);
    const result = await engine.runOnce();
    assert.equal(result.state, 'success', result.error ?? undefined);
    assert.equal(await getMeta(db, 'pull_cursor'), '2');
    await db.closeAsync();
  });
});

it('does not bypass Retry-After on wake or manual sync, then clears the issue', async () => {
  const db = await createLocalDb(dbPath(await tempDir()));
  const clock = makeClock();
  const server = new FakeSyncServer();
  const transport = new FakeTransport(server, {
    me: async (count) => {
      if (count === 1) throw new SyncHttpError(429, 'RATE_LIMITED', null, 6000);
      if (count === 2) throw new SyncNetworkError('network', new RequestTimeout());
      return server.me();
    },
  });
  const engine = makeEngine(db, transport, { clock });
  await insertSphere(db, 's', { name: 'Pending' });
  assert.equal((await engine.runOnce()).state, 'offline');
  assert.equal((await engine.getStatus()).issue, 'rateLimit');
  await engine.runOnce();
  assert.equal(transport.meCalls, 1);
  clock.advance(6001);
  await engine.runOnce();
  assert.equal((await engine.getStatus()).issue, 'timeout');
  assert.equal((await engine.getStatus()).pendingCount, 1);
  assert.equal((await engine.runOnce()).state, 'success');
  assert.equal((await engine.getStatus()).issue, null);
  assert.equal((await engine.getStatus()).httpStatus, null);
  assert.equal(server.cursor, 1n);
  await db.closeAsync();
});
