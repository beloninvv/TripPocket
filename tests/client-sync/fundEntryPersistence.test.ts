import assert from 'node:assert/strict';
import { it } from 'node:test';
import { runMigrations } from '../../src/db/migrations';
import { NodeSyncDatabase } from './helpers/nodeDatabase';
import { applyEntityPut, readEntityRow, rowToWireData } from '../../src/sync/mapping';
import { validateEntityData } from '../../src/sync/validate';
import { importBackupV2, validateBackupV2, type BackupV2 } from '../../src/services/backupImport';
import type { JsonObject } from '../../src/sync/types';
import { createLocalDb, dbPath, insertFund, tempDir } from './helpers/fixtures';

const legacy: JsonObject = { fund_id: 'f', type: 'expense', amount: '100', source: null,
  note: null, spent_at: 1700000000000, created_at: 1700000000000 };
const extended: JsonObject = { ...legacy, personal_amount: '40.25', rate_home: '2', home_currency: 'RUB' };

it('syncs own share and conversion, then clears fields when a legacy record replaces it', async () => {
  const db = await createLocalDb(dbPath(await tempDir()));
  try {
    await insertFund(db, 'f');
    validateEntityData('fund_entries', 'e', extended);
    await applyEntityPut(db, 'fund_entries', 'e', extended);
    assert.deepEqual(rowToWireData('fund_entries', (await readEntityRow(db, 'fund_entries', 'e'))!, null), extended);
    await applyEntityPut(db, 'fund_entries', 'e', legacy);
    const row = (await readEntityRow(db, 'fund_entries', 'e'))!;
    assert.equal(row.personal_amount, null);
    assert.equal(row.rate_home, null);
    assert.equal(row.home_currency, null);
    assert.equal(row.is_return, 0);
    assert.deepEqual(rowToWireData('fund_entries', row, null), legacy);
    await assert.rejects(() => db.runAsync("UPDATE fund_entries SET is_return = 1 WHERE id = 'e'"));
    await assert.rejects(() => db.runAsync("UPDATE fund_entries SET rate_home = 2 WHERE id = 'e'"));
  } finally { await db.closeAsync(); }
});

it('rejects invalid shares, return combinations, conversion pairs and malformed flags on the wire', () => {
  for (const patch of [
    { personal_amount: '-1' }, { personal_amount: '100.00000000000000000001' },
    { type: 'deposit', personal_amount: '0' }, { is_return: true },
    { source: 'me', is_return: true, personal_amount: '1' }, { is_return: 1 },
    { rate_home: '0', home_currency: 'RUB' }, { rate_home: '-2', home_currency: 'RUB' },
    { rate_home: '2' }, { home_currency: 'RUB' }, { rate_home: '2', home_currency: 'rub' },
  ]) assert.throws(() => validateEntityData('fund_entries', 'e', { ...legacy, ...patch }));
  validateEntityData('fund_entries', 'e', { ...legacy, source: 'me', is_return: true });
});

it('preserves new fields through JSON backup import and accepts legacy backup entries', async () => {
  const db = await createLocalDb(dbPath(await tempDir()));
  const entry = { id: 'e', user_id: 'local', fund_id: 'f', type: 'expense' as const,
    amount: 100, source: null, note: null, spent_at: 1700000000000, created_at: 1700000000000,
    personal_amount: 40.25, is_return: 0, rate_home: 2, home_currency: 'RUB' };
  const backup: BackupV2 = { version: 2, exportedAt: 1700000000000, homeCurrency: 'RUB',
    trips: [], transactions: [], categories: [], spheres: [], settings: [], rates: [],
    funds: [{ id: 'f', user_id: 'local', name: 'F', currency: 'USD', budget: null,
      goal: null, target_date: null, created_at: 1700000000000 }], fundEntries: [entry] };
  try {
    await importBackupV2(db, JSON.parse(JSON.stringify(backup)) as BackupV2);
    const row = (await readEntityRow(db, 'fund_entries', 'e'))!;
    assert.equal(row.personal_amount, 40.25);
    assert.equal(row.rate_home, 2);
    assert.equal(row.home_currency, 'RUB');
    for (const patch of [{ personal_amount: 101 }, { type: 'deposit' }, { is_return: 1 },
      { rate_home: 0 }, { home_currency: null }, { is_return: null }]) {
      assert.throws(() => validateBackupV2({ ...backup, fundEntries: [{ ...entry, ...patch }] } as BackupV2));
    }
    const { personal_amount, is_return, rate_home, home_currency, ...old } = entry;
    await importBackupV2(db, { ...backup, fundEntries: [old] });
    assert.equal((await readEntityRow(db, 'fund_entries', 'e'))!.personal_amount, null);
  } finally { await db.closeAsync(); }
});

it('upgrades a populated v8 SQLite fund table without inventing personal shares', async () => {
  const db = new NodeSyncDatabase(dbPath(await tempDir()));
  try {
    await db.execAsync(`CREATE TABLE fund_entries (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, fund_id TEXT NOT NULL,
      type TEXT NOT NULL, amount REAL NOT NULL, source TEXT, note TEXT,
      spent_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
      INSERT INTO fund_entries VALUES ('old','local','f','expense',100,'me',NULL,1,1);
      CREATE TABLE transactions (id TEXT PRIMARY KEY, type TEXT NOT NULL);
      CREATE TABLE funds (id TEXT PRIMARY KEY);
      PRAGMA user_version = 8;`);
    await runMigrations(db as unknown as Parameters<typeof runMigrations>[0]);
    const row = (await readEntityRow(db, 'fund_entries', 'old'))!;
    assert.equal(row.amount, 100);
    assert.equal(row.source, 'me');
    assert.equal(row.personal_amount, null);
    assert.equal(row.is_return, 0);
    assert.equal(row.rate_home, null);
    assert.equal(row.home_currency, null);
  } finally { await db.closeAsync(); }
});
