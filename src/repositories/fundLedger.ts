import type { FundEntryRow } from '../db/types';
import { fundJournalId, MAJOR_SPHERE_ID, personalShare } from '../lib/fund';
import type { SyncDatabase } from '../sync/db';
import type { TransactionFilter, TransactionWithCategory } from './transactionsRepo';

type FundLine = FundEntryRow & { name: string; currency: string; is_archived: number; sphere_name: string | null; home: string };
export type FundOperation = 'purchase' | 'deposit' | 'return';

// The journal and spending reports project the original fund row. No second
// transaction to sync, edit, recreate on restore, or accidentally double count.
export async function readFundLedger(db: SyncDatabase, filter: TransactionFilter = {}) {
  const rows: TransactionWithCategory[] = [];
  const unresolved: FundEntryRow[] = [];
  if (filter.tripId || filter.withTrip || filter.type === 'income' ||
      (filter.sphereId && filter.sphereId !== MAJOR_SPHERE_ID)) return { rows, unresolved };
  const transfers = filter.journal && !filter.type && !filter.sphereId && !filter.categoryId;
  const lines = await db.getAllAsync<FundLine>(
    `SELECT e.*, f.name, f.currency, f.is_archived, s.name AS sphere_name,
            coalesce((SELECT value FROM settings WHERE key='base_currency'), 'RUB') AS home
     FROM fund_entries e JOIN funds f ON f.id=e.fund_id AND f.user_id=e.user_id
     LEFT JOIN spheres s ON s.id=? AND s.user_id=e.user_id
     WHERE e.spent_at BETWEEN ? AND ?
       AND ((e.type='expense' AND e.is_return=0) OR (?=1 AND e.source='me'))`,
    [MAJOR_SPHERE_ID, filter.from ?? Number.MIN_SAFE_INTEGER, filter.to ?? Number.MAX_SAFE_INTEGER, transfers ? 1 : 0]
  );
  for (const e of lines) {
    // A derived category keeps its identity on rename and never overwrites a
    // regular category of the same name or pollutes the ordinary entry form.
    const categoryId = 'fund:' + e.fund_id;
    if (filter.categoryId && filter.categoryId !== categoryId) continue;
    const operation = e.type === 'deposit' ? 'deposit' : e.is_return ? 'return' : 'purchase';
    const purchase = operation === 'purchase';
    const own = personalShare(e);
    if (purchase && own == null) unresolved.push(e);
    if (!filter.journal && (own == null || own <= 0)) continue;
    const rate = e.currency === e.home ? 1 : e.home_currency === e.home ? e.rate_home ?? null : null;
    const amount = filter.journal ? e.amount : own!;
    rows.push({
      id: fundJournalId(e.id), user_id: e.user_id, fund_id: e.fund_id, fund_entry_id: e.id,
      fund_operation: operation, fund_total: e.amount, fund_share: own,
      fund_archived: e.is_archived === 1,
      type: 'expense', currency: e.currency, amount,
      amount_home: rate == null ? null : amount * rate, rate_home: rate,
      amount_base: null, rate_used: null, trip_id: null, one_time: 1,
      category_id: categoryId, category_name: e.name, category_is_default: 0,
      category_icon: purchase ? 'leaf-outline' : 'swap-horizontal-outline',
      sphere_id: purchase ? MAJOR_SPHERE_ID : null, sphere_name: purchase ? e.sphere_name : null,
      note: e.note, spent_at: e.spent_at, created_at: e.created_at,
    });
  }
  return { rows, unresolved };
}

/** Journal rows carry full amounts for display. Only personal spending enters totals. */
export function journalAmount(row: TransactionWithCategory, home: string): number | null {
  if (row.fund_operation) {
    if (row.fund_operation !== 'purchase' || !row.fund_share) return 0;
    if (row.currency === home) return row.fund_share;
    return row.rate_home == null ? null : row.fund_share * row.rate_home;
  }
  return row.amount_home ?? (row.currency === home ? row.amount : null);
}
