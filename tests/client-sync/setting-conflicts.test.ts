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
import { SETTINGS_KEYS, type SettingKey, type SyncConflictRecord } from '../../src/sync/types';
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
  it('names every synced preference and shows its two values in both languages', async () => {
    const values: Record<SettingKey, [string, string, string, string]> = {
      theme: ['light', 'dark', 'Светлая', 'Тёмная'],
      language: ['ru', 'en', 'Русский', 'English'],
      last_in_trip: ['1', '0', 'Добавлять в поездку', 'Без поездки'],
      base_currency: ['RUB', 'EUR', 'RUB', 'EUR'],
      last_currency: ['GEL', 'CNY', 'GEL', 'CNY'],
      last_category: ['one', 'two', 'Транспорт', 'Кофе'],
      last_sphere: ['three', 'four', 'Дом', 'Спорт'],
      active_trip_id: ['five', 'six', 'Май', 'Июнь'],
    };
    for (const key of SETTINGS_KEYS) {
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
        assert.equal(preview.identical, false);
        if (language === 'ru') assert.deepEqual([preview.local, preview.server], [local, server]);
      }
    }
  });

  it('keeps cleared selections distinct from missing and deleted rows', async () => {
    const remoteDelete = setting('active_trip_id', '', null);
    const current = await describeSettingConflict(remoteDelete, t, noName);
    assert.equal(current.local, 'Не выбрано');
    assert.equal(current.server, 'Настройка удалена');
    assert.equal(current.identical, false);
    const missing = await describeSettingConflict({
      ...remoteDelete, remoteVersion: '0', remoteDeleted: false, localData: null,
    }, t, noName);
    assert.equal(missing.local, 'Настройка не задана');
    assert.equal(missing.server, 'Настройки нет на сервере');
    assert.equal(missing.identical, false);
    const cleared = await describeSettingConflict(setting('last_category', '', ''), t, noName);
    assert.equal(cleared.identical, true);
    assert.equal(cleared.local, 'Не выбрано');
  });

  it('uses the original IDs even if labels coincide or references disappeared', async () => {
    const collision = setting('last_category', 'a', 'b');
    const names = await describeSettingConflict(collision, t, async () => 'Кафе');
    assert.equal(names.identical, false);
    assert.deepEqual([names.local, names.server], ['Кафе · a', 'Кафе · b']);
    const lost = await describeSettingConflict(collision, t, noName);
    assert.deepEqual([lost.local, lost.server], ['Нет в списке · a', 'Нет в списке · b']);
    const match = await describeSettingConflict(setting('theme', 'system', 'system'), t, noName);
    assert.equal(match.identical, true);
    assert.equal(match.local, 'Системная');
  });

  it('does not present a missing or malformed server snapshot as a valid choice', async () => {
    const conflict = setting('theme', 'dark', 'dark');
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
    "INSERT INTO settings (key, value) VALUES ('theme', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    [value]);
  const pull = (version: string, value: string) => applyPullPage(db, [{
    entity: 'settings', key: 'theme', version, cursor: version, data: { value }, kind: 'put',
  }], version, clock.now());
  const current = async () => (await db.getFirstAsync<{value: string}>(
    "SELECT value FROM settings WHERE key='theme'", []))?.value;
  return { db, engine, edit, pull, current };
}

describe('settings review in a real local database', () => {
  it('reads the committed value when opening review during a queued edit', async () => {
    const { db, edit, pull, engine } = await fixture();
    try {
      await edit('dark');
      await pull('1', 'light');
      const saving = serializedTransaction(db, async tx => {
        await tx.runAsync("UPDATE settings SET value='system' WHERE key='theme'", []);
      });
      const [, [shown]] = await Promise.all([saving, engine.getConflicts()]);
      assert.equal(shown!.localData?.value, 'system');
      assert.equal(shown!.remoteData?.value, 'light');
    } finally { await db.closeAsync(); }
  });

  it('prevents an old identical-value confirmation from overwriting a later local edit', async () => {
    const { db, edit, pull, engine, current } = await fixture();
    try {
      await edit('dark');
      await pull('1', 'dark');
      const [before] = await engine.getConflicts();
      assert.equal((await describeSettingConflict(before!, t, noName)).identical, true);
      assert.ok(await getDirty(db, 'settings', 'theme'));
      await edit('system');
      await assert.rejects(engine.resolveConflict(before!, 'use_remote'), ConflictChangedError);
      const [next] = await engine.getConflicts();
      assert.equal(next!.localData?.value, 'system');
      assert.equal(await current(), 'system');
      assert.ok(await getDirty(db, 'settings', 'theme'));
      await engine.resolveConflict(next!, 'keep_local');
      assert.equal(await current(), 'system');
      assert.ok(await getDirty(db, 'settings', 'theme'));
      assert.equal((await engine.getConflicts()).length, 0);
      assert.equal((await engine.getConflicts(false))[0]!.localData?.value, 'dark');
      await assert.rejects(engine.resolveConflict(next!, 'use_remote'), ConflictChangedError);
    } finally { await db.closeAsync(); }
  });

  it('rejects both stale choices when a pull updates the same conflict in place', async () => {
    const { db, edit, pull, engine, current } = await fixture();
    try {
      await edit('system');
      await pull('1', 'dark');
      const [before] = await engine.getConflicts();
      await pull('2', 'light');
      const [after] = await engine.getConflicts();
      assert.equal(after!.id, before!.id);
      assert.equal(after!.remoteData?.value, 'light');
      for (const choice of ['keep_local', 'use_remote'] as const) {
        await assert.rejects(engine.resolveConflict(before!, choice), ConflictChangedError);
        assert.equal(await current(), 'system');
        assert.ok(await getDirty(db, 'settings', 'theme'));
      }
      await engine.resolveConflict(after!, 'use_remote');
      assert.equal(await current(), 'light');
      assert.equal(await getDirty(db, 'settings', 'theme'), null);
    } finally { await db.closeAsync(); }
  });

  it('confirms exact equality only on request, preserving an unrelated unsent expense', async () => {
    const { db, edit, pull, engine, current } = await fixture();
    try {
      await insertCategory(db, 'cat_1');
      await insertTransaction(db, 'expense');
      const pending = await getDirty(db, 'transactions', 'expense');
      assert.ok(pending);
      await edit('dark');
      await pull('1', 'dark');
      const [shown] = await engine.getConflicts();
      assert.equal((await engine.getStatus()).conflictCount, 1);
      await engine.resolveConflict(shown!, 'use_remote');
      assert.equal((await engine.getStatus()).conflictCount, 0);
      assert.equal(await current(), 'dark');
      assert.equal(await getDirty(db, 'settings', 'theme'), null);
      assert.deepEqual(await getDirty(db, 'transactions', 'expense'), pending);
    } finally { await db.closeAsync(); }
  });
});
