import assert from 'node:assert/strict';
import { it } from 'node:test';
import { entryRoute, parsePersonalShare } from '../../src/lib/fund';
import { readFundLedger, journalAmount } from '../../src/repositories/fundLedger';
import { writeFundEntry, type NewFundEntry } from '../../src/repositories/fundWrites';
import { computeMonthlyOverview } from '../../src/services/analytics';
import { createLocalDb, insertFund, insertFundEntry } from './helpers/fixtures';

const day = new Date(2026, 10, 1).getTime();
const payment: NewFundEntry = {
  fundId: 'wedding', type: 'expense', amount: 5000, source: null,
  personalAmount: 2000, note: 'Example', spentAt: day,
};

it('projects purchases once, journal transfers never enter personal spending, edits and deletes stay linked', async () => {
  const db = await createLocalDb(':memory:');
  try {
    await insertFund(db, 'wedding', { name: 'Wedding' });
    await insertFundEntry(db, 'mine', 'wedding', { amount: 20000, spent_at: day });
    await insertFundEntry(db, 'theirs', 'wedding', { source: 'my_parents', amount: 50000, spent_at: day });
    await writeFundEntry(db, 'shared', payment, false);
    await writeFundEntry(db, 'other', { ...payment, personalAmount: 0 }, false);
    const refund = { ...payment, source: 'me' as const, isReturn: true, personalAmount: null };
    await assert.rejects(writeFundEntry(db, 'invalid', { ...refund, amount: 30000 }, false), /RETURN_LIMIT/);
    await writeFundEntry(db, 'return', refund, false);
    const journal = (await readFundLedger(db, { journal: true })).rows;
    assert.equal(journal.length, 4);
    assert.equal(journal.reduce((sum, r) => sum + journalAmount(r, 'RUB')!, 0), 2000);
    assert.equal(journal.find(r => r.fund_entry_id === 'shared')?.amount, 5000);
    const { rows } = await readFundLedger(db);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].category_name, 'Wedding');
    assert.equal(rows[0].sphere_id, 'sphere_major');
    assert.equal(rows[0].amount, 2000);
    assert.equal(computeMonthlyOverview(day, rows, [], 'RUB').expense, 2000);
    assert.deepEqual(entryRoute(rows[0]), { pathname: '/fund/entry', params: { fundId: 'wedding', entryId: 'shared' } });
    assert.equal((await readFundLedger(db, { journal: true, sphereId: 'sphere_major' })).rows.length, 2);
    for (const filter of [{ type: 'income' as const }, { tripId: 'trip' }, { withTrip: true },
      { sphereId: 'sphere_daily' }, { to: day - 1 }, { from: day + 1 }]) {
      assert.equal((await readFundLedger(db, filter)).rows.length, 0);
    }
    await writeFundEntry(db, 'shared', { ...payment, personalAmount: 2500 }, true);
    assert.equal((await readFundLedger(db)).rows[0].amount, 2500);
    await db.runAsync('DELETE FROM fund_entries WHERE id=?', ['shared']);
    assert.equal((await readFundLedger(db)).rows.length, 0);
    assert.equal((await db.getAllAsync('SELECT * FROM transactions', [])).length, 0);
  } finally { await db.closeAsync(); }
});

it('requires an explicit share for common legacy purchases, accepts personal and parental sources', async () => {
  const db = await createLocalDb(':memory:');
  try {
    await insertFund(db, 'wedding');
    for (const source of ['me', 'my_parents', 'partner_parents', null]) {
      await db.runAsync(`INSERT INTO fund_entries (id,user_id,fund_id,type,amount,source,spent_at,created_at)
        VALUES (?, 'local','wedding','expense',500,?,?,?)`, [source ?? 'common', source, day, day]);
    }
    const ledger = await readFundLedger(db);
    assert.deepEqual(ledger.unresolved.map(r => r.id), ['common']);
    assert.deepEqual(ledger.rows.map(r => r.amount), [500]);
    assert.equal((await readFundLedger(db, { journal: true })).rows.length, 4);
    for (const input of ['', '-1', '40.01', '0,001', '1e1']) assert.equal(parsePersonalShare(input, 40), null);
    assert.equal(parsePersonalShare('0', 40), 0);
    assert.equal(parsePersonalShare('30,25', 40), 30.25);
    for (const personalAmount of [null, 5001, -1, NaN]) {
      await assert.rejects(writeFundEntry(db, 'bad', { ...payment, personalAmount }, false));
    }
  } finally { await db.closeAsync(); }
});

it('keeps the original rate for personal shares on edit, reports missing conversions explicitly', async () => {
  const db = await createLocalDb(':memory:');
  try {
    await insertFund(db, 'wedding', { currency: 'USD' });
    await writeFundEntry(db, 'without', payment, false);
    assert.equal((await readFundLedger(db)).rows[0].amount_home, null);
    await db.execAsync("INSERT INTO rates(base,currency,rate,updated_at,manual) VALUES ('RUB','USD',80,1,1)");
    await writeFundEntry(db, 'with', payment, false);
    await db.execAsync('UPDATE rates SET rate=90');
    await writeFundEntry(db, 'with', { ...payment, personalAmount: 100 }, true);
    const journal = (await readFundLedger(db, { journal: true })).rows.find(r => r.fund_entry_id === 'with')!;
    assert.equal(journal.amount_home, 400000);
    assert.equal(journalAmount(journal, 'RUB'), 8000);
    assert.equal((await readFundLedger(db)).rows.find(r => r.fund_entry_id === 'with')!.amount_home, 8000);
  } finally { await db.closeAsync(); }
});
