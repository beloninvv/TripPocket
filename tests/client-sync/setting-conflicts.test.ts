import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createInstance } from 'i18next';
import ru from '../../src/i18n/ru.json';
import en from '../../src/i18n/en.json';
import { describeSettingConflict } from '../../src/services/settingConflict';
import { applyPullPage } from '../../src/sync/apply';
import { serializedTransaction } from '../../src/sync/db';
import { SyncEngine } from '../../src/sync/engine';
import { ConflictChangedError } from '../../src/sync/errors';
import { getDirty } from '../../src/sync/store';
import { SYNCED_SETTING_KEYS, type SettingKey, type SyncedSettingKey, type SyncConflictRecord } from '../../src/sync/types';
import { FakeSyncServer, FakeTransport } from './helpers/fakeServer';
import {
  createLocalDb, dbPath, insertCategory, insertTransaction, makeClock, makeUuid, tempDir,
} from './helpers/fixtures';

const i18n = createInstance();
void i18n.init({
  lng: 'ru', fallbackLng: false, initAsync: false, interpolation: { escapeValue: false },
  resources: { ru: { translation: ru }, en: { translation: en } },
});
const t = i18n.getFixedT('ru');
const noName = async () => null;
function setting(key: SettingKey, local: string | null, remote: string | null): SyncConflictRecord {
  return {
    id: 1, entity: 'settings', key, createdAt: 1234, resolvedAt: null, operationId: null,
    reason: 'pull_remote_changed', localData: local === null ? null : { value: local },
    remoteData: remote === null ? null : { value: remote }, remoteVersion: '5', remoteDeleted: remote === null,
  };
}

describe('readable setting conflicts', () => {
  it('uses the right number form for outstanding changes', () => {
    for (const [count, noun] of [[1, 'изменение'], [2, 'изменения'], [5, 'изменений'],
      [11, 'изменений'], [21, 'изменение']] as const) {
      assert.equal(t('account.pendingOnDevice', { count }), `${count} ${noun} пока только на этом устройстве`);
    }
    const english = i18n.getFixedT('en');
    assert.equal(english('account.pendingOnDevice', { count: 1 }), '1 change is only on this device');
    assert.equal(english('account.pendingOnDevice', { count: 2 }), '2 changes are only on this device');
  });

  it('names every synced preference and shows its two values in both languages', async () => {
    const values: Record<SyncedSettingKey, [string, string, string, string]> = {
      last_in_trip: ['1', '0', 'Добавлять в поездку', 'Без поездки'],
      base_currency: ['RUB', 'EUR', 'RUB', 'EUR'],
      last_currency: ['GEL', 'CNY', 'GEL', 'CNY'],
      last_sphere: ['three', 'four', 'Дом', 'Спорт'],
      active_trip_id: ['five', 'six', 'Май', 'Июнь'],
    };
    assert.deepEqual([...SYNCED_SETTING_KEYS].sort(), Object.keys(values).sort());
    for (const key of SYNCED_SETTING_KEYS) {
      const [a, b, local, server] = values[key];
      for (const language of ['ru', 'en']) {
        const preview = await describeSettingConflict(setting(key, a, b), i18n.getFixedT(language),
          async (field, id) => {
            assert.equal(field, key);
            return id === a ? local : server;
          });
        for (const label of [preview.title, preview.local, preview.server]) {
          assert.ok(label.trim());
          assert.doesNotMatch(label, /^(settings\.|conflicts\.|—$)/);
        }
        const expected = language === 'en' && key === 'last_in_trip'
          ? ['Add to trip', 'No trip'] : [local, server];
        assert.deepEqual([preview.local, preview.server], expected);
      }
    }
  });

  it('keeps cleared selections distinct from missing and deleted rows', async () => {
    const remoteDelete = setting('active_trip_id', '', null);
    const current = await describeSettingConflict(remoteDelete, t, noName);
    assert.equal(current.local, 'Не выбрано');
    assert.equal(current.server, 'Настройка удалена');
    const missing = await describeSettingConflict({
      ...remoteDelete, remoteVersion: '0', remoteDeleted: false, localData: null,
    }, t, noName);
    assert.equal(missing.local, 'Настройка не задана');
    assert.equal(missing.server, 'Настройки нет на сервере');
    const cleared = await describeSettingConflict(setting('last_sphere', null, ''), t, noName);
    assert.equal(cleared.local, 'Настройка не задана');
    assert.equal(cleared.server, 'Не выбрано');
  });

  it('uses the original IDs even if labels coincide or references disappeared', async () => {
    const collision = setting('last_sphere', 'a', 'b');
    const names = await describeSettingConflict(collision, t, async () => 'Дом');
    assert.deepEqual([names.local, names.server], ['Дом · a', 'Дом · b']);
    const lost = await describeSettingConflict(collision, t, noName);
    assert.deepEqual([lost.local, lost.server], ['Нет в списке · a', 'Нет в списке · b']);
  });

  it('does not present a missing or malformed server snapshot as a valid choice', async () => {
    const conflict = setting('last_currency', 'EUR', 'USD');
    for (const patch of [
      { remoteVersion: null }, { remoteDeleted: null }, { remoteDeleted: true },
      { remoteData: null }, { remoteData: { value: 'blue' } }, { key: 'unknown' },
    ]) await assert.rejects(describeSettingConflict({ ...conflict, ...patch }, t, noName));
  });
});

async function fixture() {
  const db = await createLocalDb(dbPath(await tempDir()));
  const clock = makeClock();
  const engine = new SyncEngine({
    db, serverUserId: 'user_a', transport: new FakeTransport(new FakeSyncServer()),
    now: clock.now, uuid: makeUuid(),
  });
  const edit = (value: string) => db.runAsync(
    "INSERT INTO settings (key, value) VALUES ('last_currency', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    [value]);
  const pull = (version: string, value: string) => applyPullPage(db, [{
    entity: 'settings', key: 'last_currency', version, cursor: version, data: { value }, kind: 'put',
  }], version, clock.now());
  const current = async () => (await db.getFirstAsync<{value: string}>(
    "SELECT value FROM settings WHERE key='last_currency'", []))?.value;
  return { db, engine, edit, pull, current };
}

describe('settings review in a real local database', () => {
  it('reads the committed value when opening review during a queued edit', async () => {
    const { db, edit, pull, engine } = await fixture();
    try {
      await edit('EUR');
      await pull('1', 'USD');
      const saving = serializedTransaction(db, async tx => {
        await tx.runAsync("UPDATE settings SET value='GEL' WHERE key='last_currency'", []);
      });
      const [, [shown]] = await Promise.all([saving, engine.getConflicts()]);
      assert.equal(shown!.localData?.value, 'GEL');
      assert.equal(shown!.remoteData?.value, 'USD');
    } finally { await db.closeAsync(); }
  });

  it('rejects both stale choices after a local edit and accepts the refreshed snapshot', async () => {
    const { db, edit, pull, engine, current } = await fixture();
    try {
      await edit('EUR');
      await pull('1', 'USD');
      const [before] = await engine.getConflicts();
      assert.equal(before!.localData?.value, 'EUR');
      await edit('GEL');
      for (const choice of ['keep_local', 'use_remote'] as const) {
        await assert.rejects(engine.resolveConflict(before!, choice), ConflictChangedError);
      }
      const [next] = await engine.getConflicts();
      assert.equal(next!.localData?.value, 'GEL');
      assert.equal(await current(), 'GEL');
      assert.ok(await getDirty(db, 'settings', 'last_currency'));
      await engine.resolveConflict(next!, 'keep_local');
      assert.equal(await current(), 'GEL');
      assert.ok(await getDirty(db, 'settings', 'last_currency'));
      assert.equal((await engine.getConflicts()).length, 0);
      assert.equal((await engine.getConflicts(false))[0]!.localData?.value, 'EUR');
      await assert.rejects(engine.resolveConflict(next!, 'use_remote'), ConflictChangedError);
    } finally { await db.closeAsync(); }
  });

  it('rejects both stale choices when a pull updates the same conflict in place', async () => {
    const { db, edit, pull, engine, current } = await fixture();
    try {
      await edit('GEL');
      await pull('1', 'EUR');
      const [before] = await engine.getConflicts();
      await pull('2', 'USD');
      const [after] = await engine.getConflicts();
      assert.equal(after!.id, before!.id);
      assert.equal(after!.remoteData?.value, 'USD');
      for (const choice of ['keep_local', 'use_remote'] as const) {
        await assert.rejects(engine.resolveConflict(before!, choice), ConflictChangedError);
        assert.equal(await current(), 'GEL');
        assert.ok(await getDirty(db, 'settings', 'last_currency'));
      }
      await engine.resolveConflict(after!, 'use_remote');
      assert.equal(await current(), 'USD');
      assert.equal(await getDirty(db, 'settings', 'last_currency'), null);
    } finally { await db.closeAsync(); }
  });

  it('clears an exact match automatically, preserving an unrelated unsent expense', async () => {
    const { db, edit, pull, engine, current } = await fixture();
    try {
      await insertCategory(db, 'cat_1');
      await insertTransaction(db, 'expense');
      const expense = () => db.getFirstAsync("SELECT * FROM transactions WHERE id='expense'", []);
      const original = await expense();
      assert.ok(original);
      const pending = await getDirty(db, 'transactions', 'expense');
      assert.ok(pending);
      await edit('EUR');
      await pull('1', 'EUR');
      assert.deepEqual(await engine.getConflicts(), []);
      assert.equal((await engine.getStatus()).conflictCount, 0);
      assert.equal(await current(), 'EUR');
      assert.equal(await getDirty(db, 'settings', 'last_currency'), null);
      assert.deepEqual(await expense(), original);
      assert.deepEqual(await getDirty(db, 'transactions', 'expense'), pending);
    } finally { await db.closeAsync(); }
  });
});
