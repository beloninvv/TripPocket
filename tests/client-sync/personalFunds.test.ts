import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { FundEntryRow } from '../../src/db/types';
import { fundAttribution, needsShareEditor, personalShare } from '../../src/lib/fund';
import { journalAmount, readFundLedger } from '../../src/repositories/fundLedger';
import { writeFundEntry } from '../../src/repositories/fundWrites';
import { computeFundStats } from '../../src/services/analytics';
import { importBackupV2 } from '../../src/services/backupImport';
import { readWalletSnapshot } from '../../src/services/walletSnapshot';
import { SyncEngine } from '../../src/sync/engine';
import { FakeSyncServer, FakeTransport } from './helpers/fakeServer';
import { createLocalDb, insertFund, makeUuid } from './helpers/fixtures';

const day = 1700000000000;
const draft = { fundId: 'goal', type: 'expense' as const, amount: 125.5, note: null, spentAt: day };
const old: FundEntryRow = {
  id: 'legacy', fund_id: 'goal', user_id: 'local', type: 'expense', amount: 100,
  source: null, spent_at: day, created_at: day, note: null,
};

it('records personal purchases in full, even after changing amount or switching operation', () => {
  const full = { source: 'me', personalAmount: 125.5 };
  const transfer = { source: 'me', personalAmount: null };
  assert.deepEqual(fundAttribution(draft), full);
  assert.deepEqual(fundAttribution({ ...draft, type: 'deposit' }), transfer);
  assert.deepEqual(fundAttribution({ ...draft, isReturn: true }), transfer);
  assert.deepEqual(fundAttribution(draft, { ...old, type: 'deposit', source: 'my_parents' }), full);
  assert.deepEqual(fundAttribution(draft, { ...old, is_return: 1, source: 'me' }), full);
  assert.deepEqual(fundAttribution({ ...draft, type: 'deposit' }, old, 30), transfer);
  for (const personal_amount of [undefined, null, old.amount]) {
    const mine = { ...old, source: 'me' as const, personal_amount };
    assert.equal(needsShareEditor(mine), false);
    assert.deepEqual(fundAttribution(draft, mine, 30), full);
  }
});

it('keeps unresolved, partial and zero purchases editable without assuming full ownership', () => {
  for (const personal_amount of [undefined, null, 0, 40]) {
    const entry = { ...old, personal_amount };
    assert.ok(needsShareEditor(entry));
    for (const bad of [null, -1, NaN, 126]) assert.throws(() => fundAttribution(draft, entry, bad));
    assert.deepEqual(fundAttribution(draft, entry, 25), { source: null, personalAmount: 25 });
    assert.deepEqual(fundAttribution(draft, entry, draft.amount), { source: 'me', personalAmount: draft.amount });
  }
});

it('preserves old contributors and inferred shares across edits, sync and JSON alongside new purchases', async () => {
  const a = await createLocalDb(':memory:');
  const b = await createLocalDb(':memory:');
  try {
    const server = new FakeSyncServer();
    const first = new SyncEngine({ db: a, serverUserId: 'user_a', transport: new FakeTransport(server), uuid: makeUuid('a') });
    const second = new SyncEngine({ db: b, serverUserId: 'user_a', transport: new FakeTransport(server), uuid: makeUuid('b') });
    await insertFund(a, 'goal', { budget: 2000, goal: 1000 });
    const seed = await readWalletSnapshot(a);
    const legacy: FundEntryRow[] = [
      { ...old, id: 'extra', type: 'deposit', source: 'my_parents' },
      { ...old, id: 'other', type: 'deposit', source: 'partner_parents' },
      { ...old, id: 'unattributed', type: 'deposit' },
      { ...old, id: 'theirs', source: 'partner_parents' },
      { ...old, id: 'mine', source: 'me' },
      { ...old, id: 'split', personal_amount: 25 },
    ];
    await importBackupV2(a, { ...seed, fundEntries: legacy });
    for (const row of legacy) {
      const edit = { ...draft, type: row.type, amount: row.amount, note: 'Edited' };
      await writeFundEntry(a, row.id, { ...edit, ...fundAttribution(edit, row, personalShare(row)) }, true);
    }
    const deposit = { ...draft, type: 'deposit' as const, amount: 500 };
    await assert.rejects(writeFundEntry(a, 'invalid', { ...deposit, source: null }, false));
    await writeFundEntry(a, 'deposit', { ...deposit, ...fundAttribution(deposit) }, false);
    await writeFundEntry(a, 'purchase', { ...draft, ...fundAttribution(draft) }, false);
    const refund = { ...draft, amount: 50, isReturn: true };
    await writeFundEntry(a, 'return', { ...refund, ...fundAttribution(refund) }, false);
    assert.equal((await first.runOnce()).state, 'success');
    assert.equal((await second.runOnce()).state, 'success');
    const copy = await readWalletSnapshot(b);
    assert.equal(copy.funds![0].budget, 2000);
    assert.equal(copy.fundEntries!.length, 9);
    for (const initial of legacy) {
      const current = copy.fundEntries!.find(row => row.id === initial.id)!;
      assert.equal(current.note, 'Edited');
      assert.equal(current.source, initial.source);
      assert.equal(current.personal_amount, initial.personal_amount ?? null);
    }
    const stats = computeFundStats(copy.funds![0], copy.fundEntries!);
    assert.equal(stats.balance, 324.5);
    assert.equal(stats.own, 450);
    assert.equal(stats.personalSpent, 250.5);
    assert.equal(stats.unresolvedCount, 0);
    assert.equal(copy.transactions.length, 0);
    const journal = (await readFundLedger(b, { journal: true })).rows;
    assert.equal(journal.length, 6);
    assert.equal(journal.reduce((sum, line) => sum + journalAmount(line, 'RUB')!, 0), 250.5);
    assert.equal((await second.runOnce()).pushed, 0);
  } finally { await a.closeAsync(); await b.closeAsync(); }
});
