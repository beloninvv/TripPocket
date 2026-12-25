import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { applyDecisions, rehearseBackup } from '../../scripts/backup-rehearsal';
import type { BackupV2 } from '../../src/services/backupImport';

const when = Date.UTC(2026, 2, 1, 10);
const match = { id: 'one', fund_id: 'f', type: 'expense' as const, amount: 25.75, source: null, spent_at: when };
const purchase = { ...match, user_id: 'local', note: 'test purchase', created_at: when };
const wallet: BackupV2 = {
  version: 2, exportedAt: when, homeCurrency: 'RUB', trips: [], transactions: [], categories: [],
  spheres: [], settings: [], rates: [], templates: [],
  funds: [{ id: 'f', user_id: 'local', name: 'test fund', currency: 'RUB',
    created_at: when, target_date: null, budget: null, goal: null }],
  fundEntries: [
    { ...purchase, id: 'saved', type: 'deposit', amount: 400, source: 'me' },
    purchase,
    { ...purchase, id: 'other' },
  ],
};
const decision = { personal: 'full', match, currency: 'RUB',
  noteSha256: createHash('sha256').update(purchase.note).digest('hex') };

describe('offline import rehearsal', () => {
  it('only resolves a specifically confirmed purchase and preserves the source and other shares', async () => {
    const raw = JSON.stringify(wallet);
    const decisions = { entries: [decision] };
    const result = applyDecisions(wallet, decisions);
    assert.equal(result.fundEntries[1].personal_amount, purchase.amount);
    assert.equal(result.fundEntries[2].personal_amount, undefined);
    assert.equal(JSON.stringify(wallet), raw);
    const { stats } = await rehearseBackup(raw, decisions);
    assert.equal(stats.confirmed, 1);
    assert.equal(stats.unknownShares, 1);
    assert.equal(stats.fundEntries, 3);
    assert.ok(!JSON.stringify(stats).includes(purchase.note));
  });

  it('refuses stale, partial, duplicated, already assigned and return decisions', () => {
    const entries = [decision];
    for (const change of [{ id: 'changed' }, { amount: 25.76 }, { spent_at: when + 1 },
      { fund_id: 'another' }, { source: 'me' as const }, { note: 'edited' },
      { personal_amount: 0 }, { is_return: 1 }]) {
      assert.throws(() => applyDecisions({ ...wallet, fundEntries: [{ ...purchase, ...change }] }, { entries }));
    }
    assert.throws(() => applyDecisions({ ...wallet, fundEntries: [purchase, purchase] }, { entries }));
    assert.throws(() => applyDecisions(wallet, { entries: [decision, decision] }));
    assert.throws(() => applyDecisions(wallet, { entries: [{ ...decision, currency: 'USD' }] }));
    assert.throws(() => applyDecisions(wallet, { entries: [{ ...decision, match: { id: 'one' } }] }));
  });

  it('round-trips an older backup and refuses to apply a fund decision to v1', async () => {
    const raw = JSON.stringify({ version: 1, trips: [], expenses: [] });
    const { stats } = await rehearseBackup(raw);
    assert.equal(stats.entries, 0);
    assert.equal(stats.confirmed, 0);
    await assert.rejects(rehearseBackup(raw, { entries: [decision] }), /require v2/);
  });
});
