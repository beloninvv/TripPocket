import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { FundEntryRow, FundRow } from '../../src/db/types';
import { parsePersonalShare, previewFundPayments } from '../../src/services/fundPreview';

const fund: FundRow = { id: 'one', name: 'Example', user_id: 'a', budget: null,
  currency: 'RUB', goal: 30000, target_date: null, created_at: 1 };
const deposit: FundEntryRow = { id: 'in', user_id: 'a', fund_id: fund.id,
  type: 'deposit', amount: 20000, source: 'me', note: null, spent_at: new Date(2026, 0, 2).getTime(), created_at: 1 };
const payment: FundEntryRow = { ...deposit, id: 'out', type: 'expense', amount: 5000,
  spent_at: new Date(2026, 1, 7).getTime(), source: null };

it('previews purchases once, without changing the original entries or debiting the wallet twice', () => {
  const entries = [deposit, payment, { ...payment, id: 'other', fund_id: 'two' }, { ...payment, user_id: 'b' }];
  const before = structuredClone(entries);
  const p = previewFundPayments(fund, entries);
  assert.deepEqual(p.periods, [[new Date(2026, 1, 1).getTime(),
    { count: 1, purchases: 5000, returned: 0, pending: 1, own: 0 }]]);
  assert.equal(p.personalSpending, null);
  assert.equal(p.purchases, 5000);
  assert.equal(p.balance, 15000);
  assert.equal(p.personalProgress, 20000);
  assert.equal(p.walletChange, -20000);
  assert.deepEqual(entries, before);
});

it('uses the purchase source, never the contribution ratio, and waits for ambiguous shares', () => {
  const entries: FundEntryRow[] = [deposit,
    { ...deposit, id: 'outside', source: 'my_parents', amount: 80000 },
    { ...payment, id: 'a', source: 'me' },
    { ...payment, id: 'b', source: 'my_parents' },
    { ...payment, id: 'c', source: 'partner_parents' },
    { ...payment, spent_at: new Date(2026, 2, 1).getTime() }];
  const pending = previewFundPayments(fund, entries);
  assert.equal(pending.pending, 1);
  assert.equal(pending.personalSpending, null);
  assert.equal(pending.periods[1][1].own, 5000);
  for (const share of [0, 1000.25, 5000]) {
    const p = previewFundPayments(fund, entries, undefined, new Map([[payment.id, share]]));
    assert.equal(p.pending, 0);
    assert.equal(p.personalSpending, 5000 + share);
    assert.equal(p.periods[0][1].own, share);
    assert.equal(p.purchases, 20000);
    assert.equal(p.balance, 80000);
    assert.equal(p.walletChange, -20000);
    assert.equal(p.personalProgress, 20000);
  }
});

it('distinguishes an explicit zero from missing or invalid personal amounts', () => {
  assert.equal(parsePersonalShare('0', 40), 0);
  assert.equal(parsePersonalShare('40,00', 40), 40);
  assert.equal(parsePersonalShare('12.3', 40), 12.3);
  for (const invalid of ['', ' ', '-1', 'e', '40.01', '0,001', '1e1']) {
    assert.equal(parsePersonalShare(invalid, 40), null);
  }
  for (const share of [null, -1, 5001, Infinity, NaN]) {
    const p = previewFundPayments(fund, [{ ...payment, source: 'me' }], undefined, new Map([[payment.id, share]]));
    assert.equal(p.personalSpending, null);
  }
});

it('counts outside contributions only toward the balance and refunds toward personal progress and cash', () => {
  const p = previewFundPayments(fund, [deposit, payment,
    { ...deposit, id: 'parents', source: 'my_parents', amount: 6000 },
    { ...payment, id: 'refund', amount: 1000 }], new Set(['refund']));
  assert.equal(p.purchases, 5000);
  assert.equal(p.count, 1);
  assert.equal(p.returned, 1000);
  assert.equal(p.external, 6000);
  assert.equal(p.balance, 20000);
  assert.equal(p.personalProgress, 19000);
  assert.equal(p.walletChange, -19000);
});
