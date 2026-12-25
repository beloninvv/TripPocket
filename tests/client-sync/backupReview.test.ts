import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { startOfMonth } from '../../src/lib/date';
import { parseBackup, type BackupV2 } from '../../src/services/backupImport';
import { reviewAndImport, summarizeBackup } from '../../src/services/backupReview';
import { readWalletSnapshot } from '../../src/services/walletSnapshot';
import { createLocalDb, insertFund, countRows } from './helpers/fixtures';

const spent = new Date(2026, 9, 10).getTime();
const common = { user_id: 'local', created_at: spent, spent_at: spent, note: 'SECRET NOTE', amount: 40 };
const tx = { ...common, id: 'item', type: 'expense' as const, currency: 'RUB', amount_home: 40,
  amount_base: null, rate_used: null, rate_home: null, category_id: 'cat', sphere_id: null,
  trip_id: null, one_time: 0 };
const fund = { id: 'f', user_id: 'local', name: 'SECRET NAME', currency: 'RUB',
  created_at: spent, target_date: null, budget: null, goal: null };
const purchase = { ...common, id: 'p', type: 'expense' as const, fund_id: fund.id, source: null };
function file(patch: Partial<BackupV2> = {}): BackupV2 {
  return { version: 2, exportedAt: spent, homeCurrency: 'RUB', transactions: [tx],
    categories: [{ id: 'cat', name: 'SECRET CATEGORY', icon: null, sphere_id: null, kind: 'expense',
      user_id: 'local', sort_order: 0, is_default: 0 }],
    settings: [], trips: [], rates: [], spheres: [], ...patch };
}
const noop = () => {};

describe('safe replacement of a local wallet', () => {
  it('only totals personal purchases, subtracts returns and excludes contacts and entry details', () => {
    const review = summarizeBackup(file({
      transactions: [tx, { ...tx, id: 'income', type: 'income', amount: 250, amount_home: 250 },
        { ...tx, id: 'unknown', currency: 'USD', amount_home: null }],
      funds: [fund, { ...fund, id: 'f2', currency: 'USD' }],
      fundEntries: [
        { ...purchase, id: 'a', type: 'deposit', source: 'me', amount: 500 },
        { ...purchase, id: 'b', type: 'deposit', source: 'partner_parents' },
        { ...purchase, id: 'c', source: 'me', is_return: 1 },
        { ...purchase, id: 'd', source: 'my_parents' },
        { ...purchase, id: 'e', source: 'me' },
        { ...purchase, id: 'f', personal_amount: 0 },
        { ...purchase, id: 'g', personal_amount: 12.25 },
        { ...purchase, id: 'h', fund_id: 'f2', personal_amount: 2, rate_home: 100, home_currency: 'RUB' },
        { ...purchase, id: 'i', fund_id: 'f2', personal_amount: 5 },
        purchase,
      ],
    }));
    assert.deepEqual(review.months, [{ month: startOfMonth(spent), expense: 292.25, income: 250, saved: 460, missing: 3 }]);
    assert.equal(review.unknownShares, 1);
    assert.equal(review.missingRates, 2);
    assert.equal(review.incoming.templates, null);
    assert.equal(review.incoming.fundEntries, 10);
    assert.ok(!JSON.stringify(review).includes('SECRET'));
  });

  it('rejects mismatched versions, duplicate keys, partial fund histories and out-of-range dates', () => {
    for (const patch of [{ version: 3 }, { version: 1 }, { expenses: [] }]) {
      assert.throws(() => parseBackup(JSON.stringify({ ...file(), ...patch })));
    }
    for (const data of [
      file({ transactions: [tx, tx] }), file({ transactions: [{ ...tx, spent_at: 1e17 }] }),
      file({ funds: [fund] }), file({ fundEntries: [] }), file({ funds: [], fundEntries: [purchase] }),
      file({ settings: [{ key: 'base_currency', value: 'USD' }] }),
      file({ settings: [{ key: 'language', value: 'en' }, { key: 'language', value: 'ru' }] }),
    ]) assert.throws(() => summarizeBackup(data));
  });

  it('cancel, including a legacy file, leaves the entire wallet and queue unchanged', async () => {
    const db = await createLocalDb(':memory:');
    try {
      const current = await readWalletSnapshot(db, 0);
      for (const source of [file(), { version: 1, trips: [], expenses: [] }]) {
        assert.equal(await reviewAndImport(db, source, async summary => {
          assert.equal(summary.pending, false);
          assert.equal(summary.incoming.funds, null);
          assert.equal(summary.incoming.templates, null);
          return false;
        }, noop, () => assert.fail('restore started')), null);
        assert.deepEqual(await readWalletSnapshot(db, 0), current);
        assert.equal(await countRows(db, 'sync_dirty'), 0);
      }
    } finally { await db.closeAsync(); }
  });

  it('blocks pending changes and checks the content again even if counts are identical', async () => {
    const db = await createLocalDb(':memory:');
    try {
      await insertFund(db, 'mine');
      await assert.rejects(() => reviewAndImport(db, file(), async summary => {
        assert.equal(summary.pending, true);
        return true;
      }, noop, noop), /IMPORT_WALLET_CHANGED/);
      await db.execAsync('DELETE FROM sync_dirty;');
      await assert.rejects(() => reviewAndImport(db, file(), async () => {
        // Simulate a remote change arriving during the review. No write lock is held.
        await db.execAsync("UPDATE funds SET name='changed'; DELETE FROM sync_dirty;");
        return true;
      }, noop, noop), /IMPORT_WALLET_CHANGED/);
      assert.equal((await readWalletSnapshot(db)).funds?.[0]?.name, 'changed');
      assert.equal(await countRows(db, 'transactions'), 0);
    } finally { await db.closeAsync(); }
  });

  it('aborts on account change and only restores a reviewed file into the same wallet', async () => {
    const db = await createLocalDb(':memory:');
    try {
      let active = true;
      await assert.rejects(() => reviewAndImport(db, file(), async () => {
        active = false;
        return true;
      }, () => { if (!active) throw new Error('ACCOUNT_CHANGED'); }, noop), /ACCOUNT_CHANGED/);
      assert.equal(await countRows(db, 'transactions'), 0);
      const result = await reviewAndImport(db, file({ homeCurrency: 'USD' }), async () => true, noop, noop);
      assert.deepEqual(result, { trips: 0, expenses: 1 });
      assert.equal((await readWalletSnapshot(db)).homeCurrency, 'USD');
      assert.ok(await countRows(db, 'sync_dirty') > 0);
    } finally { await db.closeAsync(); }
  });
});
