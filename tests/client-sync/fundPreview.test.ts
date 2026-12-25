import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { FundEntryRow, FundRow } from '../../src/db/types';
import { previewFundPayments } from '../../src/services/fundPreview';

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
  assert.deepEqual(p.periods, [[new Date(2026, 1, 1).getTime(), { count: 1, purchases: 5000, returned: 0 }]]);
  assert.equal(p.purchases, 5000);
  assert.equal(p.balance, 15000);
  assert.equal(p.personalProgress, 20000);
  assert.equal(p.walletChange, -20000);
  assert.deepEqual(entries, before);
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
