import assert from 'node:assert/strict';
import { it } from 'node:test';
import { lastJournalDate } from '../../src/repositories/ledgerBounds';
import { createLocalDb, insertCategory, insertFund, insertFundEntry, insertTransaction } from './helpers/fixtures';

const december = new Date(2026, 11, 29, 15, 33).getTime();
const january = new Date(2027, 0, 1, 0, 1).getTime();
const march = new Date(2027, 2, 1).getTime();

it('uses the accounting date and moves the upper bound back after an edit or deletion', async () => {
  const db = await createLocalDb(':memory:');
  try {
    assert.equal(await lastJournalDate(db), null);
    await insertCategory(db, 'food');
    await insertCategory(db, 'salary', { kind: 'income' });
    await insertTransaction(db, 'purchase', { spent_at: december, category_id: 'food', created_at: march });
    await insertTransaction(db, 'early', {
      type: 'income', spent_at: january, category_id: 'salary', created_at: december,
    });
    assert.equal(await lastJournalDate(db), january);
    await db.runAsync('UPDATE transactions SET spent_at=? WHERE id=?', [march, 'purchase']);
    assert.equal(await lastJournalDate(db), march);
    await db.runAsync('DELETE FROM transactions WHERE id=?', ['purchase']);
    assert.equal(await lastJournalDate(db), january);
    await db.runAsync('DELETE FROM transactions WHERE id=?', ['early']);
    assert.equal(await lastJournalDate(db), null);
  } finally { await db.closeAsync(); }
});

it('includes journalled fund activity but excludes goals, other contributors’ deposits and other wallets', async () => {
  const db = await createLocalDb(':memory:');
  const separate = await createLocalDb(':memory:', { owner: 'user_b' });
  try {
    await insertFund(db, 'trip', { target_date: march });
    await insertFundEntry(db, 'other', 'trip', { spent_at: march, source: 'my_parents' });
    assert.equal(await lastJournalDate(db), null);
    await insertFundEntry(db, 'mine', 'trip', { spent_at: december });
    assert.equal(await lastJournalDate(db), december);
    await insertFundEntry(db, 'ticket', 'trip', { type: 'expense', source: 'my_parents', spent_at: january });
    await db.runAsync('UPDATE funds SET is_archived=1 WHERE id=?', ['trip']);
    assert.equal(await lastJournalDate(db), january);
    await insertFundEntry(db, 'refund', 'trip', { type: 'expense', source: 'me', spent_at: march });
    await db.runAsync('UPDATE fund_entries SET is_return=1 WHERE id=?', ['refund']);
    assert.equal(await lastJournalDate(db), march);
    assert.equal(await lastJournalDate(separate), null);
  } finally { await db.closeAsync(); await separate.closeAsync(); }
});
