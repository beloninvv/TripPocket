import assert from 'node:assert/strict';
import { it } from 'node:test';
import { runMigrations } from '../../src/db/migrations';
import { entryRoute } from '../../src/lib/fund';
import { journalAmount, readFundLedger } from '../../src/repositories/fundLedger';
import {
  deleteActiveFundEntry, deleteEmptyFundRow, FundUnavailableError, setFundArchiveState,
  writeFundEntry, type NewFundEntry,
} from '../../src/repositories/fundWrites';
import { computeFundStats } from '../../src/services/analytics';
import { importBackupV2, validateBackupV2, type BackupV2 } from '../../src/services/backupImport';
import { readWalletSnapshot } from '../../src/services/walletSnapshot';
import { SyncEngine } from '../../src/sync/engine';
import { readEntityRow } from '../../src/sync/mapping';
import { validateEntityData } from '../../src/sync/validate';
import { FakeSyncServer, FakeTransport } from './helpers/fakeServer';
import { createLocalDb, insertFund, insertFundEntry, makeUuid } from './helpers/fixtures';
import { NodeSyncDatabase } from './helpers/nodeDatabase';

const day = 1700000000000;
const wire = { name: 'F', currency: 'RUB', budget: null, goal: '1000', target_date: null, created_at: day };
const purchase: NewFundEntry = {
  fundId: 'f', type: 'expense', amount: 120, source: null, personalAmount: 40, note: null, spentAt: day,
};

it('upgrades populated SQLite v10 funds to active and enforces the archive flag', async () => {
  const db = new NodeSyncDatabase(':memory:');
  try {
    await db.execAsync(`CREATE TABLE funds (id TEXT PRIMARY KEY, goal REAL);
      INSERT INTO funds VALUES ('f', 1000); PRAGMA user_version = 10;`);
    await runMigrations(db as unknown as Parameters<typeof runMigrations>[0]);
    const row = await readEntityRow(db, 'funds', 'f');
    assert.equal(row?.is_archived, 0);
    assert.equal(row?.goal, 1000);
    await assert.rejects(db.runAsync('UPDATE funds SET is_archived = 2'));
    await assert.rejects(db.runAsync('UPDATE funds SET is_archived = NULL'));
  } finally { await db.closeAsync(); }
});

it('accepts only optional strict boolean archive flags over sync', () => {
  validateEntityData('funds', 'f', wire);
  for (const is_archived of [true, false]) validateEntityData('funds', 'f', { ...wire, is_archived });
  for (const is_archived of [0, 1, 'true', null]) {
    assert.throws(() => validateEntityData('funds', 'f', { ...wire, is_archived }));
  }
  assert.throws(() => validateEntityData('funds', 'f', { ...wire, archived: true }));
});

it('syncs archive and restore without losing entries, totals or share and rejects stale writes after pull', async () => {
  const a = await createLocalDb(':memory:');
  const b = await createLocalDb(':memory:');
  try {
    const server = new FakeSyncServer();
    const engine = (db: NodeSyncDatabase, prefix: string) => new SyncEngine({
      db, serverUserId: 'user_a', transport: new FakeTransport(server), uuid: makeUuid(prefix),
    });
    const first = engine(a, 'a');
    const second = engine(b, 'b');
    await insertFund(a, 'f', { name: 'F', goal: 1000 });
    await insertFundEntry(a, 'deposit', 'f', { amount: 500 });
    await writeFundEntry(a, 'expense', purchase, false);
    await assert.rejects(deleteEmptyFundRow(a, 'f'), FundUnavailableError);
    assert.equal((await first.runOnce()).state, 'success');
    assert.equal((await second.runOnce()).state, 'success');
    const before = await readWalletSnapshot(b);
    assert.equal(before.funds?.[0]?.is_archived, 0);
    await setFundArchiveState(a, 'f', true);
    assert.equal((await first.runOnce()).pushed, 1);
    assert.deepEqual(server.record('funds', 'f')?.data, { ...wire, is_archived: true });
    assert.equal((await second.runOnce()).state, 'success');
    const archived = await readWalletSnapshot(b);
    assert.equal(archived.funds?.[0]?.is_archived, 1);
    assert.deepEqual(archived.fundEntries, before.fundEntries);
    const stats = computeFundStats(archived.funds![0]!, archived.fundEntries!);
    assert.equal(stats.balance, 380);
    assert.equal(stats.goalLeft, 500);
    const journal = (await readFundLedger(b, { journal: true })).rows;
    assert.equal(journal.length, 2);
    assert.equal(journal.reduce((sum, row) => sum + journalAmount(row, 'RUB')!, 0), 40);
    assert.deepEqual(entryRoute(journal[0]!), { pathname: '/fund/[id]', params: { id: 'f' } });
    assert.equal((await readFundLedger(b)).rows[0]?.amount_home, 40);
    await assert.rejects(writeFundEntry(b, 'new', purchase, false), FundUnavailableError);
    await assert.rejects(writeFundEntry(b, 'expense', purchase, true), FundUnavailableError);
    await assert.rejects(deleteActiveFundEntry(b, 'expense'), FundUnavailableError);
    assert.equal((await second.runOnce()).pushed, 0);
    await setFundArchiveState(b, 'f', false);
    assert.equal((await second.runOnce()).pushed, 1);
    assert.deepEqual(server.record('funds', 'f')?.data, wire);
    assert.equal((await first.runOnce()).state, 'success');
    assert.equal((await readEntityRow(a, 'funds', 'f'))?.is_archived, 0);
    await writeFundEntry(a, 'new', purchase, false);
    await deleteActiveFundEntry(a, 'new');
    assert.deepEqual((await readWalletSnapshot(a)).fundEntries, before.fundEntries);
  } finally { await a.closeAsync(); await b.closeAsync(); }
});

it('preserves archived funds in JSON and accepts older backups with missing flags or no funds section', async () => {
  const db = await createLocalDb(':memory:');
  try {
    await insertFund(db, 'f', { goal: 1000 });
    await insertFundEntry(db, 'deposit', 'f');
    await setFundArchiveState(db, 'f', true);
    const backup = JSON.parse(JSON.stringify(await readWalletSnapshot(db))) as BackupV2;
    const fund = backup.funds![0]!;
    assert.equal(fund.is_archived, 1);
    await importBackupV2(db, backup);
    const { funds, fundEntries, ...withoutFunds } = backup;
    await importBackupV2(db, withoutFunds);
    assert.equal((await readEntityRow(db, 'funds', 'f'))?.is_archived, 1);
    assert.equal((await readEntityRow(db, 'fund_entries', 'deposit'))?.amount, 100);
    for (const is_archived of [null, true, '1', 2, -1]) {
      assert.throws(() => validateBackupV2({ ...backup, funds: [{ ...fund, is_archived }] } as BackupV2));
    }
    const { is_archived, ...legacy } = fund;
    await importBackupV2(db, { ...backup, funds: [legacy] });
    assert.equal((await readEntityRow(db, 'funds', 'f'))?.is_archived, 0);
    await insertFund(db, 'empty');
    await setFundArchiveState(db, 'empty', true);
    await assert.rejects(deleteEmptyFundRow(db, 'empty'), FundUnavailableError);
    await setFundArchiveState(db, 'empty', false);
    await deleteEmptyFundRow(db, 'empty');
    assert.equal(await readEntityRow(db, 'funds', 'empty'), null);
  } finally { await db.closeAsync(); }
});
