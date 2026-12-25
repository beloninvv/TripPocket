import { personalShare } from '../lib/fund';
import { startOfMonth } from '../lib/date';
import { serializedTransaction, type SyncDatabase } from '../sync/db';
import {
  importBackupV1, importBackupV2, validateBackupV1, validateBackupV2,
  type BackupV1, type BackupV2, type ImportResult,
} from './backupImport';
import { readWalletSnapshot } from './walletSnapshot';

type Month = { month: number; expense: number; income: number; saved: number; missing: number };
type Counts = { entries: number; trips: number; funds: number | null; fundEntries: number | null; templates: number | null };
export type BackupReview = {
  current: Counts;
  incoming: Counts;
  currency: string;
  months: Month[];
  missingRates: number;
  unknownShares: number;
  pending: boolean;
};

function counts(data: BackupV1 | BackupV2): Counts {
  return {
    entries: 'transactions' in data ? data.transactions.length : data.expenses?.length ?? 0,
    trips: data.trips?.length ?? 0,
    funds: 'transactions' in data ? data.funds?.length ?? null : null,
    fundEntries: 'transactions' in data ? data.fundEntries?.length ?? null : null,
    templates: 'transactions' in data ? data.templates?.length ?? null : null,
  };
}

/** Summarize only the contents of this file. Kept funds are explicitly separate.
 * No contact with the server and no personal notes or identifiers in the review. */
export function summarizeBackup(data: BackupV1 | BackupV2) {
  const v2 = 'transactions' in data;
  if (v2) validateBackupV2(data);
  else validateBackupV1(data);
  const currency = data.settings?.find(row => row.key === 'base_currency')?.value ??
    (v2 ? data.homeCurrency : undefined) ?? 'RUB';
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Invalid currency');
  const months = new Map<number, Month>();
  let missingRates = 0;
  let unknownShares = 0;
  function monthOf(timestamp: number) {
    const month = startOfMonth(timestamp);
    if (!Number.isFinite(month)) throw new Error('Invalid date');
    const row = months.get(month) ?? { month, expense: 0, income: 0, saved: 0, missing: 0 };
    months.set(month, row);
    return row;
  }
  function record(timestamp: number, kind: 'expense' | 'income', amount: number | null) {
    const month = monthOf(timestamp);
    if (amount === null) {
      missingRates++;
      month.missing++;
    } else {
      month[kind] += amount;
    }
  }
  if (v2) {
    for (const tx of data.transactions) {
      record(tx.spent_at, tx.type, tx.amount_home ?? (tx.currency === currency ? tx.amount : null));
    }
    const funds = new Map(data.funds?.map(f => [f.id, f]));
    for (const entry of data.fundEntries ?? []) {
      const fund = funds.get(entry.fund_id)!;
      if (entry.type === 'deposit' || entry.is_return) {
        if (entry.source === 'me' && fund.currency === currency) {
          monthOf(entry.spent_at).saved += entry.is_return ? -entry.amount : entry.amount;
        }
        continue;
      }
      const share = personalShare(entry);
      if (share === null) {
        unknownShares++;
        monthOf(entry.spent_at).missing++;
      } else if (share > 0) {
        const rate = fund.currency === currency ? 1 : entry.home_currency === currency ? entry.rate_home : null;
        record(entry.spent_at, 'expense', rate == null ? null : share * rate);
      }
    }
  } else {
    for (const tx of data.expenses ?? []) record(tx.spent_at, 'expense', tx.currency === currency ? tx.amount : null);
  }
  return { incoming: counts(data), currency, months: [...months.values()].sort((a, b) => b.month - a.month),
    missingRates, unknownShares };
}

async function currentState(tx: SyncDatabase) {
  const snapshot = await readWalletSnapshot(tx, 0);
  const queued = await tx.getFirstAsync<{ pending: number }>(
    `SELECT EXISTS(SELECT 1 FROM sync_dirty) OR EXISTS(SELECT 1 FROM sync_outbox)
      OR EXISTS(SELECT 1 FROM sync_conflicts WHERE resolved_at IS NULL) AS pending`, []);
  return { current: counts(snapshot), pending: !!queued?.pending, fingerprint: JSON.stringify(snapshot) };
}

/** Compare the exact reviewed wallet again inside the replacement transaction.
 * Never hold a SQLite transaction or block sync while someone reviews a file. */
export async function reviewAndImport(
  db: SyncDatabase, data: BackupV1 | BackupV2, review: (summary: BackupReview) => Promise<boolean>,
  assertOwner: () => void, restoring: () => void,
): Promise<ImportResult | null> {
  const summary = summarizeBackup(data);
  assertOwner();
  const { current, pending, fingerprint } = await serializedTransaction(db, currentState);
  assertOwner();
  if (!await review({ ...summary, current, pending })) return null;
  if (pending) throw new Error('IMPORT_WALLET_CHANGED');
  assertOwner();
  restoring();
  const check = async (tx: SyncDatabase) => {
    const latest = await currentState(tx);
    assertOwner();
    if (latest.pending || fingerprint !== latest.fingerprint) throw new Error('IMPORT_WALLET_CHANGED');
  };
  return 'transactions' in data ? importBackupV2(db, data, check) : importBackupV1(db, data, check);
}
