import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runMigrations } from '../../src/db/migrations';
import { importBackupV1, importBackupV2 } from '../../src/services/backupImport';
import { openAccountSync, SyncAccountMismatchError, type AccountDependencies } from '../../src/sync/account';
import { prepareBatch } from '../../src/sync/batch';
import type { SyncDatabase } from '../../src/sync/db';
import { getMeta, setMeta } from '../../src/sync/schema';
import { getShadow, listConflicts, listDirty, listOutbox, upsertShadow } from '../../src/sync/store';
import { DEVICE_SETTING_KEYS, isDeviceSetting, SETTINGS_KEYS, SYNCED_SETTING_KEYS } from '../../src/sync/types';
import { validateEntityData } from '../../src/sync/validate';
import { FakeSyncServer, FakeTransport } from './helpers/fakeServer';
import {
  createLocalDb,
  dbPath,
  insertCategory,
  insertTransaction,
  makeClock,
  makeUuid,
  setSetting,
  tempDir,
} from './helpers/fixtures';
import { NodeSyncDatabase } from './helpers/nodeDatabase';

const local = { theme: 'dark', language: 'en', last_category: 'cat_1' };
const shared = {
  base_currency: 'USD',
  active_trip_id: 'trip_1',
  last_currency: 'EUR',
  last_sphere: 'sphere_1',
  last_in_trip: '1',
};

function dependencies(file: string, transport: FakeTransport, now = makeClock().now): AccountDependencies {
  return {
    openDatabase: async () => new NodeSyncDatabase(file),
    migrate: async (db) => runMigrations(db as unknown as Parameters<typeof runMigrations>[0]),
    hashUserId: async () => 'a'.repeat(64),
    transport,
    now,
    uuid: makeUuid('new'),
  };
}

async function settings(db: SyncDatabase): Promise<Record<string, string>> {
  const rows = await db.getAllAsync<{ key: string; value: string }>('SELECT key, value FROM settings', []);
  return Object.fromEntries(rows.map(({ key, value }) => [key, value]));
}

// Recreate the previous capture behavior and persisted work, including a retry
// without a dirty marker and a dirty row without a materialized operation.
async function installLegacyState(db: SyncDatabase): Promise<void> {
  await db.execAsync(`
    DROP TRIGGER sync_capture_settings_insert;
    CREATE TRIGGER sync_capture_settings_insert AFTER INSERT ON settings
    BEGIN
      INSERT INTO sync_dirty(entity, key, generation) VALUES ('settings', NEW.key, 1);
    END;
  `);
  for (const [key, value] of Object.entries(local)) await setSetting(db, key, value);
  await db.execAsync(`
    INSERT INTO sync_dirty(entity, key, generation) VALUES ('settings', 'language', 4);
    DELETE FROM sync_dirty WHERE entity = 'settings' AND key = 'theme';
    INSERT INTO sync_outbox(operation_id, entity, key, kind, base_version, data, generation, status, attempts, created_at)
    VALUES ('old-theme', 'settings', 'theme', 'put', '1', '{"value":"light"}', 1, 'inflight', 2, 10),
           ('old-language', 'settings', 'language', 'delete', '2', NULL, 3, 'pending', 0, 20);
    INSERT INTO sync_conflicts(entity, key, reason, local_data, remote_version, remote_data, remote_deleted, created_at, resolved_at)
    VALUES ('settings', 'language', 'pull_remote_changed', '{"value":"en"}', '2', '{"value":"ru"}', 0, 12, 14),
           ('settings', 'theme', 'pull_remote_changed', '{"value":"system"}', '3', '{"value":"light"}', 0, 30, NULL);
  `);
  for (const [key, value] of Object.entries(local)) {
    await upsertShadow(db, 'settings', key, '1', false, { value }, 10);
  }
  await setMeta(db, 'pull_cursor', '9007199254740993');
}

describe('device settings', () => {
  it('keeps explicit JSON imports compatible without publishing the imported device preferences', async t => {
    const saved = Object.entries({ ...local, base_currency: 'RUB' }).map(([key, value]) => ({ key, value }));
    for (const version of [1, 2] as const) {
      const db = await createLocalDb(':memory:');
      t.after(() => db.closeAsync());
      const common = { trips: [], categories: [], settings: saved };
      if (version === 1) {
        await importBackupV1(db, { ...common, version, expenses: [] });
      } else {
        await importBackupV2(db, {
          ...common, version, exportedAt: 123, homeCurrency: 'RUB', transactions: [], rates: [], spheres: [],
        });
      }
      assert.deepEqual(await settings(db), { ...local, base_currency: 'RUB' });
      const batch = await prepareBatch({ db, now: 1, uuid: makeUuid() });
      const keys = batch?.operations.filter(op => op.entity === 'settings').map(op => op.key);
      assert.deepEqual(keys, ['base_currency']);
    }
  });

  it('settles only matching legacy rows with a current shadow and no unconfirmed operation', async () => {
    const file = dbPath(await tempDir());
    const db = await createLocalDb(file);
    for (const [key, value] of Object.entries(shared)) {
      await setSetting(db, key, value);
      await db.runAsync(
        `INSERT INTO sync_conflicts(entity, key, reason, remote_version, remote_data, remote_deleted, created_at)
         VALUES ('settings', ?, 'pull_remote_changed', '4', ?, 0, 100)`,
        [key, JSON.stringify({ value })]
      );
      if (key !== 'last_sphere') {
        await upsertShadow(db, 'settings', key, key === 'base_currency' ? '5' : '4',
          false, { value: key === 'last_currency' ? 'USD' : value }, 100);
      }
    }
    await db.execAsync(`
      INSERT INTO sync_outbox(operation_id, entity, key, kind, base_version, data, generation, status, created_at)
      VALUES ('retry-trip', 'settings', 'active_trip_id', 'put', '1', '{"value":"trip_1"}', 1, 'inflight', 10)
    `);
    const queued = await listOutbox(db);
    await db.closeAsync();
    const transport = new FakeTransport(new FakeSyncServer());
    const account = await openAccountSync({
      deps: dependencies(file, transport), serverUserId: 'user_a', resumePolicy: 'trusted_offline',
    });
    try {
      const retained = ['active_trip_id', 'base_currency', 'last_currency', 'last_sphere'];
      assert.deepEqual((await account.getConflicts()).map(row => row.key).sort(), retained);
      assert.deepEqual((await listDirty(account.db)).map(row => row.key).sort(), retained);
      assert.deepEqual(await listOutbox(account.db), queued);
      assert.equal((await settings(account.db)).last_in_trip, '1');
      assert.equal(transport.meCalls, 0);
    } finally { await account.close(); }
  });

  it('accepts all eight wire keys but only captures and batches the five shared settings', async () => {
    const db = await createLocalDb(':memory:');
    assert.deepEqual(new Set(DEVICE_SETTING_KEYS), new Set(Object.keys(local)));
    assert.deepEqual(new Set(SYNCED_SETTING_KEYS), new Set(Object.keys(shared)));
    assert.deepEqual(new Set(SETTINGS_KEYS), new Set(Object.keys({ ...local, ...shared })));
    assert.equal(isDeviceSetting('private_key'), false);
    for (const [key, value] of Object.entries({ ...local, ...shared })) {
      assert.equal(isDeviceSetting(key), key in local);
      validateEntityData('settings', key, { value });
      await setSetting(db, key, value);
      await db.runAsync('UPDATE settings SET value = ? WHERE key = ?', [value, key]);
      await db.runAsync('DELETE FROM settings WHERE key = ?', [key]);
      await setSetting(db, key, value);
    }
    const dirty = await listDirty(db);
    assert.deepEqual(new Set(dirty.map((row) => row.key)), new Set(Object.keys(shared)));
    assert.ok(dirty.every((row) => row.generation === 4));
    const batch = await prepareBatch({ db, now: 1, uuid: makeUuid() });
    assert.deepEqual(new Set(batch?.operations.map((op) => op.key)), new Set(Object.keys(shared)));
    await db.closeAsync();
  });

  it('never sends or acknowledges legacy device rows even before open-time cleanup', async () => {
    const db = await createLocalDb(':memory:');
    await installLegacyState(db);
    const dirty = await listDirty(db);
    const outbox = await listOutbox(db);
    const uuid = makeUuid();
    assert.equal(await prepareBatch({ db, now: 55, uuid }), null);
    assert.deepEqual(await listDirty(db), dirty);
    assert.deepEqual(await listOutbox(db), outbox);
    assert.equal((await getShadow(db, 'settings', 'theme'))?.version, '1');
    await insertTransaction(db, 'theme');
    const batch = await prepareBatch({ db, now: 56, uuid, maxOperations: 1 });
    assert.equal(batch?.operations[0]?.entity, 'transactions');
    assert.equal(batch?.operations[0]?.operationId, 'op-1');
    await db.closeAsync();
  });

  it('upgrades offline once, retaining cursor, history, shared conflicts and immutable financial retries', async () => {
    const file = dbPath(await tempDir());
    const clock = makeClock();
    const db = await createLocalDb(file);
    await insertTransaction(db, 'theme', { amount: 12.34 });
    await setSetting(db, 'last_currency', 'EUR');
    const original = await prepareBatch({ db, now: 1, uuid: makeUuid('old') });
    assert.ok(original);
    const oldOutbox = await listOutbox(db);
    const oldDirty = await listDirty(db);
    await upsertShadow(db, 'settings', 'base_currency', '2', false, { value: 'USD' }, 10);
    await db.execAsync(`
      INSERT INTO sync_conflicts(entity, key, reason, local_data, remote_version, remote_data, remote_deleted, created_at)
      VALUES ('settings', 'base_currency', 'pull_remote_changed', '{"value":"RUB"}', '2', '{"value":"USD"}', 0, 30);
    `);
    await installLegacyState(db);
    const before = await settings(db);
    await db.closeAsync();

    const transport = new FakeTransport(new FakeSyncServer());
    const deps = dependencies(file, transport, clock.now);
    const options = { serverUserId: 'user_a', deps, resumePolicy: 'trusted_offline' } as const;
    const account = await openAccountSync(options);
    const status = await account.getStatus();
    assert.equal(status.state, 'offline');
    assert.equal(status.cursor, '9007199254740993');
    assert.equal(status.pendingCount, 2);
    assert.equal(status.inflightCount, 2);
    assert.equal(status.conflictCount, 1);
    assert.deepEqual(await settings(account.db), before);
    assert.deepEqual(await listOutbox(account.db), oldOutbox);
    assert.deepEqual(await listDirty(account.db), oldDirty);
    for (const key of Object.keys(local)) assert.equal(await getShadow(account.db, 'settings', key), null);
    assert.equal((await getShadow(account.db, 'settings', 'base_currency'))?.version, '2');
    const history = await account.getConflicts(false);
    assert.deepEqual(history.map((row) => [row.key, row.resolvedAt]), [
      ['base_currency', null], ['language', 14], ['theme', clock.now()],
    ]);
    assert.deepEqual(history[2]?.localData, { value: 'system' });
    assert.deepEqual(history[2]?.remoteData, { value: 'light' });
    await account.db.runAsync("DELETE FROM settings WHERE key = 'theme'", []);
    await setSetting(account.db, 'theme', 'system');
    await account.close();

    clock.advance(1000);
    const reopened = await openAccountSync(options);
    assert.deepEqual(await reopened.getConflicts(false), history);
    assert.equal((await settings(reopened.db)).theme, 'system');
    assert.deepEqual(await listDirty(reopened.db), oldDirty);
    const retry = await prepareBatch({ db: reopened.db, now: clock.now(), uuid: makeUuid('retry') });
    assert.deepEqual(retry?.operations, original.operations);
    assert.equal(transport.meCalls, 0);
    assert.deepEqual(transport.pullCalls, []);
    assert.deepEqual(transport.pushCalls, []);
    await reopened.close();
  });

  it('replays a lost financial response across upgrade without sending a device put or delete', async () => {
    const file = dbPath(await tempDir());
    const db = await createLocalDb(file);
    await insertCategory(db, 'cat_1');
    await insertTransaction(db, 'tx_1');
    const batch = await prepareBatch({ db, now: 1, uuid: makeUuid('old') });
    assert.ok(batch);
    const server = new FakeSyncServer();
    server.push(batch.operations); // Server committed, but the client never received the response.
    await installLegacyState(db);
    await setMeta(db, 'pull_cursor', '0');
    await db.closeAsync();

    const transport = new FakeTransport(server);
    const account = await openAccountSync({ serverUserId: 'user_a', deps: dependencies(file, transport) });
    const result = await account.runOnce();
    assert.equal(result.state, 'success', result.error ?? undefined);
    assert.deepEqual(transport.pushCalls, [batch.operations]);
    assert.equal(server.record('transactions', 'tx_1')?.version, 1n);
    assert.equal((await account.getStatus()).pendingCount, 0);
    await account.close();
  });

  it('leaves legacy rows intact on owner mismatch or failed cleanup', async () => {
    const file = dbPath(await tempDir());
    const db = await createLocalDb(file, { owner: 'user_b' });
    await installLegacyState(db);
    const dirty = await listDirty(db);
    const outbox = await listOutbox(db);
    const conflicts = await listConflicts(db, false);
    await db.closeAsync();

    const transport = new FakeTransport(new FakeSyncServer());
    const deps = dependencies(file, transport);
    const open = () => openAccountSync({ serverUserId: 'user_a', deps, resumePolicy: 'trusted_offline' });
    await assert.rejects(open, SyncAccountMismatchError);
    const other = new NodeSyncDatabase(file);
    assert.deepEqual(await listOutbox(other), outbox);
    assert.deepEqual(await listDirty(other), dirty);
    assert.deepEqual(await listConflicts(other, false), conflicts);
    await setMeta(other, 'server_user_id', 'user_a');
    await other.execAsync(`
      CREATE TRIGGER fail_resolution BEFORE UPDATE ON sync_conflicts
      BEGIN SELECT RAISE(ABORT, 'failed resolution'); END;
    `);
    await other.closeAsync();
    await assert.rejects(open, /failed resolution/);
    const rolledBack = new NodeSyncDatabase(file);
    assert.deepEqual(await listOutbox(rolledBack), outbox);
    assert.deepEqual(await listDirty(rolledBack), dirty);
    assert.deepEqual(await listConflicts(rolledBack, false), conflicts);
    assert.ok(await getShadow(rolledBack, 'settings', 'language'));
    assert.equal(await getMeta(rolledBack, 'pull_cursor'), '9007199254740993');
    await rolledBack.closeAsync();
  });

  it('seeds only shared settings and makes no push after device-only edits', async () => {
    const transport = new FakeTransport(new FakeSyncServer());
    const deps = dependencies(dbPath(await tempDir()), transport);
    const account = await openAccountSync({ serverUserId: 'user_a', deps });
    assert.equal((await settings(account.db)).language, 'ru');
    const seeded = (await listDirty(account.db)).filter((row) => row.entity === 'settings');
    assert.deepEqual(seeded.map((row) => row.key), ['base_currency']);
    assert.equal((await account.runOnce()).state, 'success');
    const pushed = transport.pushCalls.flat().filter((op) => op.entity === 'settings');
    assert.deepEqual(pushed.map((op) => op.key), ['base_currency']);
    const calls = transport.pushCalls.length;
    for (const [key, value] of Object.entries(local)) await setSetting(account.db, key, value);
    assert.equal((await account.runOnce()).state, 'success');
    assert.equal(transport.pushCalls.length, calls);
    assert.equal((await account.getStatus()).pendingCount, 0);
    await account.close();
  });

  it('restores a cloud baseline while keeping each account’s preferences and fresh Russian default', async () => {
    const dir = await tempDir();
    for (const owner of ['user_a', 'user_b']) {
      const file = dbPath(dir, owner + '.db');
      const server = new FakeSyncServer();
      server.sessionUserId = owner;
      server.seed('settings', 'language', { value: owner === 'user_a' ? 'ru' : 'en' });
      server.seed('settings', 'theme', { value: 'light' });
      server.seed('settings', 'last_category', { value: 'another-category' });
      server.seed('settings', 'last_currency', { value: 'EUR' });
      const transport = new FakeTransport(server, {}, owner);
      if (owner === 'user_a') {
        const db = await createLocalDb(file, { owner, bootstrap: 'required' });
        await setMeta(db, 'bootstrap_origin', 'fresh_seed');
        for (const [key, value] of Object.entries(local)) await setSetting(db, key, value);
        await db.closeAsync();
      }
      const account = await openAccountSync({ serverUserId: owner, deps: dependencies(file, transport) });
      assert.deepEqual(await settings(account.db), {
        ...(owner === 'user_a' ? local : { language: 'ru' }),
        last_currency: 'EUR',
      });
      assert.equal(await prepareBatch({ db: account.db, now: 1, uuid: makeUuid() }), null);
      assert.equal((await account.getStatus()).cursor, '4');
      assert.deepEqual(transport.pushCalls, []);
      await account.close();
    }
  });
});
