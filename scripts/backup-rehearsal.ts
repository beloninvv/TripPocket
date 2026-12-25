import { createHash } from 'node:crypto';
import type { FundEntryRow, TransactionRow } from '../src/db/types';
import { startOfDay } from '../src/lib/date';
import { personalShare } from '../src/lib/fund';
import { journalAmount, readFundLedger } from '../src/repositories/fundLedger';
import type { TransactionWithCategory } from '../src/repositories/transactionsRepo';
import { computeFundStats, computeMonthlyHistory, computeTripStats, savedByMonth } from '../src/services/analytics';
import { importBackupV1, importBackupV2, parseBackup, type BackupV2 } from '../src/services/backupImport';
import { summarizeBackup } from '../src/services/backupReview';
import { readWalletSnapshot } from '../src/services/walletSnapshot';
import { createLocalDb } from '../tests/client-sync/helpers/fixtures';

type Match = Pick<FundEntryRow, 'id' | 'fund_id' | 'spent_at' | 'type' | 'source' | 'amount'>;
type Decision = { match: Match; currency: string; noteSha256: string; personal: 'full' };

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function equalMoney(a: number, b: number) {
  check(Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 0.00001, 'Totals differ');
}

/** Applies only explicit one-entry decisions in the operator's private input.
 * A later edit to any matched field makes the decision stale. Never batch-map
 * all unlabelled purchases to the owner, and never modify the source file. */
export function applyDecisions(data: BackupV2, decisions: unknown) {
  check(decisions && typeof decisions === 'object' && 'entries' in decisions &&
    Array.isArray(decisions.entries) && decisions.entries.length > 0, 'Invalid decisions');
  const resolved = new Set<string>();
  const entries = (data.fundEntries ?? []).map(row => ({ ...row }));
  const keys: (keyof Match)[] = ['id', 'fund_id', 'spent_at', 'type', 'source', 'amount'];
  for (const decision of decisions.entries as Decision[]) {
    check(decision?.personal === 'full' && decision.match && Object.keys(decision.match).length === keys.length &&
      keys.every(key => Object.hasOwn(decision.match, key)), 'Invalid decision');
    const matches = entries.filter(row => keys.every(key => row[key] === decision.match[key]));
    const entry = matches[0];
    check(matches.length === 1 && entry && !resolved.has(entry.id) && entry.type === 'expense' &&
      !entry.is_return && entry.source === null && entry.personal_amount == null &&
      data.funds?.some(f => f.id === entry.fund_id && f.currency === decision.currency) &&
      createHash('sha256').update(entry.note ?? '', 'utf8').digest('hex') === decision.noteSha256,
      'Decision does not match exactly one unresolved purchase');
    entry.personal_amount = entry.amount;
    resolved.add(entry.id);
  }
  return { ...data, fundEntries: entries };
}

function withCategory(row: TransactionRow, snapshot: BackupV2): TransactionWithCategory {
  const cat = snapshot.categories.find(c => c.id === row.category_id);
  check(cat, 'Missing category');
  return { ...row, category_name: cat.name, category_icon: cat.icon,
    category_is_default: cat.is_default, sphere_name: null };
}

function checkSourceRows(source: BackupV2, restored: BackupV2) {
  // Compare persisted input fields, allowing columns introduced later to
  // receive their migration defaults and rebinding the local account ID.
  for (const table of ['transactions', 'funds', 'fundEntries', 'trips', 'categories', 'spheres', 'templates'] as const) {
    const incoming = source[table] ?? [];
    const saved = new Map((restored[table] ?? []).map(row => [row.id, row as Record<string, unknown>]));
    check(incoming.length === saved.size, 'Wrong row count');
    for (const row of incoming) {
      const after = saved.get(row.id);
      check(after, 'Missing row');
      for (const [key, value] of Object.entries(row)) {
        if (key !== 'user_id') check(after[key] === value, 'Saved field differs from input');
      }
    }
  }
  for (const setting of source.settings ?? []) {
    check(restored.settings.some(s => s.key === setting.key && s.value === setting.value), 'Setting changed');
  }
  for (const rate of source.rates ?? []) {
    check(restored.rates.some(r => r.base === rate.base && r.currency === rate.currency &&
      r.rate === rate.rate && r.updated_at === rate.updated_at), 'Rate changed');
  }
}

export async function rehearseBackup(raw: string, decisions?: unknown) {
  const original = parseBackup(raw);
  summarizeBackup(original);
  if (decisions !== undefined) check('transactions' in original, 'Decisions require v2');
  const data = decisions === undefined ? original : applyDecisions(original as BackupV2, decisions);
  const review = summarizeBackup(data);
  const db = await createLocalDb(':memory:');
  try {
    if ('transactions' in data) await importBackupV2(db, data);
    else await importBackupV1(db, data);
    const snapshot = await readWalletSnapshot(db);
    if ('transactions' in data) checkSourceRows(data, snapshot);
    check(snapshot.transactions.length === review.incoming.entries &&
      snapshot.trips.length === review.incoming.trips && snapshot.homeCurrency === review.currency,
      'Unexpected imported wallet');

    const tx = snapshot.transactions.map(row => withCategory(row, snapshot));
    let unconvertedInTrips = 0;
    for (const trip of snapshot.trips) {
      const stats = computeTripStats(trip, tx.filter(row => row.trip_id === trip.id));
      const originalRows = 'transactions' in data ? data.transactions.filter(row => row.type === 'expense') : data.expenses!;
      let total = 0;
      let count = 0;
      for (const row of originalRows.filter(t => t.trip_id === trip.id)) {
        const amount = row.amount_base ?? (row.currency === trip.base_currency ? row.amount : null);
        if (amount === null) unconvertedInTrips++;
        else { total += amount; count++; }
      }
      equalMoney(total, stats.total);
      check(stats.convertedCount === count, 'Trip count mismatch');
    }

    const ownSavings: { amount: number; spent_at: number }[] = [];
    let possibleDuplicates = 0;
    const entries = snapshot.fundEntries ?? [];
    for (const fund of snapshot.funds ?? []) {
      const rows = entries.filter(row => row.fund_id === fund.id);
      const stats = computeFundStats(fund, rows);
      let balance = 0;
      let own = 0;
      for (const row of rows) {
        const amount = row.type === 'deposit' ? row.amount : -row.amount;
        balance += amount;
        if (row.source === 'me' && (row.type === 'deposit' || row.is_return)) {
          own += amount;
          if (fund.currency === review.currency) ownSavings.push({ spent_at: row.spent_at, amount });
        }
        if (row.type === 'expense' && !row.is_return && tx.some(t =>
          t.type === 'expense' && t.currency === fund.currency && startOfDay(t.spent_at) === startOfDay(row.spent_at) &&
          (t.amount === row.amount || t.amount === personalShare(row)))) possibleDuplicates++;
      }
      equalMoney(balance, stats.balance);
      equalMoney(own, stats.own);
    }

    const personal = await readFundLedger(db);
    const journal = await readFundLedger(db, { journal: true });
    check(personal.unresolved.length === review.unknownShares, 'Unresolved share count changed');
    const sum = (rows: TransactionWithCategory[]) =>
      rows.reduce((total, row) => total + (journalAmount(row, review.currency) ?? 0), 0);
    equalMoney(sum(journal.rows), sum(personal.rows));
    const history = computeMonthlyHistory([...tx, ...personal.rows], review.currency, savedByMonth(ownSavings));
    const totals = new Map(history.map(row => [row.month, row]));
    for (const month of review.months) {
      const after = totals.get(month.month);
      for (const key of ['income', 'expense', 'saved'] as const) equalMoney(month[key], after?.[key] ?? 0);
      totals.delete(month.month);
    }
    check(!totals.size, 'Extra calendar month');

    // A second independent SQLite database must produce the same export.
    const copy = await createLocalDb(':memory:');
    try {
      await importBackupV2(copy, snapshot);
      const roundTrip = await readWalletSnapshot(copy, snapshot.exportedAt);
      checkSourceRows(snapshot, roundTrip);
      check(JSON.stringify(roundTrip) === JSON.stringify(snapshot), 'Roundtrip changed');
    } finally { await copy.closeAsync(); }

    return {
      data,
      stats: { ...review.incoming, months: review.months.length, missingRates: review.missingRates,
        unconvertedInTrips, unknownShares: review.unknownShares, possibleDuplicates,
        confirmed: decisions === undefined ? 0 : summarizeBackup(original).unknownShares - review.unknownShares },
    };
  } finally { await db.closeAsync(); }
}
