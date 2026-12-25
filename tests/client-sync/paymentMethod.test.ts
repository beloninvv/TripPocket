import assert from 'node:assert/strict';
import { it } from 'node:test';
import { runMigrations } from '../../src/db/migrations';
import type { TransactionRow } from '../../src/db/types';
import { insertTransactionRow, updateTransactionRow, type NewTransaction } from '../../src/repositories/transactionWrites';
import type { TransactionWithCategory } from '../../src/repositories/transactionsRepo';
import { transactionsToCsv } from '../../src/services/backupCsv';
import { importBackupV2, validateBackupV2, type BackupV2 } from '../../src/services/backupImport';
import { SyncEngine } from '../../src/sync/engine';
import { applyEntityPut, readEntityRow, rowToWireData } from '../../src/sync/mapping';
import { validateEntityData } from '../../src/sync/validate';
import type { JsonObject } from '../../src/sync/types';
import { FakeSyncServer, FakeTransport } from './helpers/fakeServer';
import { createLocalDb, insertCategory, makeUuid } from './helpers/fixtures';
import { NodeSyncDatabase } from './helpers/nodeDatabase';

const legacy: JsonObject = {
  type: 'expense', amount: '100', currency: 'RUB', amount_home: '100', rate_home: '1',
  amount_base: null, rate_used: null, category_id: 'cat', sphere_id: null, trip_id: null,
  note: null, one_time: false, spent_at: 1700000000000, created_at: 1700000000000,
};
const expense: NewTransaction = {
  type: 'expense', amount: 100, currency: 'RUB', amountHome: 100, rateHome: 1,
  categoryId: 'cat', spentAt: 1700000000000,
};

it('upgrades populated SQLite v9 transactions without inventing a payment method', async () => {
  const db = new NodeSyncDatabase(':memory:');
  try {
    await db.execAsync(`CREATE TABLE transactions (id TEXT PRIMARY KEY, type TEXT NOT NULL);
      CREATE TABLE funds (id TEXT PRIMARY KEY);
      INSERT INTO transactions VALUES ('old', 'expense'); PRAGMA user_version = 9;`);
    await runMigrations(db as unknown as Parameters<typeof runMigrations>[0]);
    assert.equal((await readEntityRow(db, 'transactions', 'old'))!.payment_method, null);
    await db.runAsync("UPDATE transactions SET payment_method = 'cash' WHERE id = 'old'", []);
    await assert.rejects(db.runAsync("UPDATE transactions SET payment_method = 'other' WHERE id = 'old'", []));
    await assert.rejects(db.runAsync("UPDATE transactions SET type = 'income' WHERE id = 'old'", []));
    await db.runAsync("UPDATE transactions SET type = 'income', payment_method = NULL WHERE id = 'old'", []);
  } finally { await db.closeAsync(); }
});

it('persists ordinary expense methods, preserves omitted edits, and clears methods for income', async () => {
  const db = await createLocalDb(':memory:');
  try {
    await insertCategory(db, 'cat');
    const method = async (id = 'tx') => (await readEntityRow(db, 'transactions', id))!.payment_method;
    await insertTransactionRow(db, 'tx', expense);
    assert.equal(await method(), null);
    await updateTransactionRow(db, 'tx', { paymentMethod: 'card' });
    await updateTransactionRow(db, 'tx', { note: 'Edited', amount: 101 });
    assert.equal(await method(), 'card');
    await updateTransactionRow(db, 'tx', { paymentMethod: 'cash' });
    assert.equal(await method(), 'cash');
    await updateTransactionRow(db, 'tx', { paymentMethod: null });
    assert.equal(await method(), null);
    await updateTransactionRow(db, 'tx', { paymentMethod: 'card' });
    await updateTransactionRow(db, 'tx', { type: 'income' });
    assert.equal(await method(), null);
    await insertTransactionRow(db, 'income', { ...expense, type: 'income', paymentMethod: 'cash' });
    assert.equal(await method('income'), null);
    await assert.rejects(updateTransactionRow(db, 'income', { paymentMethod: 'card' }));
    await insertTransactionRow(db, 'cash', { ...expense, paymentMethod: 'cash' });
    assert.equal(await method('cash'), 'cash');
    assert.equal((await db.getAllAsync('SELECT * FROM fund_entries', [])).length, 0);
  } finally { await db.closeAsync(); }
});

it('accepts legacy, null and valid wire methods, rejects invalid/income values, and replaces missing methods with unknown', async () => {
  for (const payment_method of [undefined, null, 'card', 'cash']) {
    const data = payment_method === undefined ? legacy : { ...legacy, payment_method };
    validateEntityData('transactions', 'tx', data);
  }
  for (const patch of [{ payment_method: '' }, { payment_method: 'Card' }, { payment_method: 'wire' },
    { payment_method: 1 }, { payment_method: false }, { type: 'income', payment_method: 'cash' }]) {
    assert.throws(() => validateEntityData('transactions', 'tx', { ...legacy, ...patch }));
  }
  const db = await createLocalDb(':memory:');
  try {
    await insertCategory(db, 'cat');
    for (const payment_method of ['card', 'cash']) {
      const data = { ...legacy, payment_method };
      await applyEntityPut(db, 'transactions', 'tx', data);
      assert.deepEqual(rowToWireData('transactions', (await readEntityRow(db, 'transactions', 'tx'))!, null), data);
    }
    await applyEntityPut(db, 'transactions', 'tx', legacy);
    const row = (await readEntityRow(db, 'transactions', 'tx'))!;
    assert.equal(row.payment_method, null);
    assert.deepEqual(rowToWireData('transactions', row, null), legacy);
  } finally { await db.closeAsync(); }
});

it('captures offline payment changes and restores them on another device', async () => {
  const a = await createLocalDb(':memory:');
  const b = await createLocalDb(':memory:');
  try {
    const server = new FakeSyncServer();
    const engine = (db: NodeSyncDatabase, prefix: string) => new SyncEngine({
      db, serverUserId: 'user_a', transport: new FakeTransport(server), uuid: makeUuid(prefix),
    });
    const first = engine(a, 'a');
    const second = engine(b, 'b');
    await insertCategory(a, 'cat');
    await insertTransactionRow(a, 'tx', { ...expense, paymentMethod: 'cash' });
    assert.equal((await first.runOnce()).state, 'success');
    assert.equal(server.record('transactions', 'tx')?.data?.payment_method, 'cash');
    assert.equal((await second.runOnce()).state, 'success');
    assert.equal((await readEntityRow(b, 'transactions', 'tx'))!.payment_method, 'cash');
    await updateTransactionRow(b, 'tx', { note: 'Note-only edit' });
    assert.equal((await second.runOnce()).state, 'success');
    assert.equal(server.record('transactions', 'tx')?.data?.payment_method, 'cash');
    await updateTransactionRow(b, 'tx', { paymentMethod: null });
    assert.equal((await second.runOnce()).state, 'success');
    assert.equal((await first.runOnce()).state, 'success');
    assert.equal((await readEntityRow(a, 'transactions', 'tx'))!.payment_method, null);
  } finally { await a.closeAsync(); await b.closeAsync(); }
});

it('roundtrips optional payment methods in JSON backups and keeps older backups unknown', async () => {
  const db = await createLocalDb(':memory:');
  try {
    await insertCategory(db, 'cat');
    await insertTransactionRow(db, 'tx', { ...expense, paymentMethod: 'card' });
    const row = await db.getFirstAsync<TransactionRow>('SELECT * FROM transactions WHERE id = ?', ['tx']);
    const backup: BackupV2 = { version: 2, exportedAt: 1700000000000, homeCurrency: 'RUB',
      trips: [], categories: await db.getAllAsync('SELECT * FROM categories', []),
      spheres: await db.getAllAsync('SELECT * FROM spheres', []), transactions: [row!], settings: [], rates: [] };
    await importBackupV2(db, JSON.parse(JSON.stringify(backup)) as BackupV2);
    assert.equal((await readEntityRow(db, 'transactions', 'tx'))!.payment_method, 'card');
    for (const patch of [{ payment_method: 'wire' }, { payment_method: 0 }, { type: 'income' }]) {
      assert.throws(() => validateBackupV2({ ...backup, transactions: [{ ...row, ...patch }] } as BackupV2));
    }
    const { payment_method, ...old } = row!;
    await importBackupV2(db, { ...backup, transactions: [old] });
    assert.equal((await readEntityRow(db, 'transactions', 'tx'))!.payment_method, null);
  } finally { await db.closeAsync(); }
});

it('appends a CSV method column while leaving legacy and fund methods empty', () => {
  const row: TransactionWithCategory = { id: 'tx', user_id: 'local', type: 'expense', amount: 100,
    currency: 'RUB', amount_home: 100, rate_home: 1, amount_base: null, rate_used: null,
    category_id: 'cat', category_name: 'Food', category_icon: null, category_is_default: 0,
    sphere_id: null, sphere_name: null, trip_id: null, note: 'A,B', one_time: 0,
    spent_at: 1700000000000, created_at: 1700000000000 };
  const csv = transactionsToCsv([row, { ...row, payment_method: 'card' }, { ...row, payment_method: 'cash' },
    { ...row, fund_id: 'fund', fund_operation: 'purchase', payment_method: 'card' }], r => r.category_name);
  const lines = csv.split('\n');
  assert.equal(lines[0], 'date,type,sphere,trip,category,amount,currency,amount_home,note,one_time,fund,fund_operation,personal_amount,personal_amount_home,payment_method');
  assert.ok(lines[1]!.includes('"A,B"'));
  assert.ok(lines[1]!.endsWith(','));
  assert.ok(lines[2]!.endsWith(',card'));
  assert.ok(lines[3]!.endsWith(',cash'));
  assert.ok(lines[4]!.endsWith(','));
});

it('keeps spreadsheet-like labels as text and preserves numbers and JSON source values', () => {
  const row: TransactionWithCategory = { id: 'tx', user_id: 'local', type: 'expense', amount: 125.75,
    currency: 'RUB', amount_home: 125.75, rate_home: 1, amount_base: null, rate_used: null,
    category_id: 'cat', category_name: ' =1+1', category_icon: null, category_is_default: 0,
    sphere_id: null, sphere_name: '+group', trip_id: null, trip_name: '@trip',
    note: 'line\r"cell"', one_time: 0, spent_at: 1700000000000, created_at: 1700000000000 };
  const csv = transactionsToCsv([row, { ...row, note: '\t-1' }], item => item.category_name);
  assert.ok(csv.includes(",'+group,'@trip,' =1+1,125.75,RUB,125.75,"));
  assert.ok(csv.includes('"line\r""cell"""'));
  assert.ok(csv.includes('"\'\t-1"'));
  assert.equal(row.category_name, ' =1+1');
});
