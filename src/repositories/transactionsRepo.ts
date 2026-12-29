import { readFundLedger, type FundOperation } from './fundLedger';
import { lastJournalDate } from './ledgerBounds';
import { getDb } from '../db';
import type { TransactionRow, TransactionType } from '../db/types';
import { uuid } from '../lib/id';
import { deleteTransactionRow, insertTransactionRow, updateTransactionRow, type NewTransaction } from './transactionWrites';
import { serializedTransaction } from '../sync/db';

/** Транзакция вместе с категорией и сферой (для лент/аналитики). */
export type TransactionWithCategory = TransactionRow & {
  category_name: string;
  category_icon: string | null;
  category_is_default: number;
  sphere_name: string | null;
  fund_id?: string;
  fund_entry_id?: string;
  fund_archived?: boolean;
  fund_operation?: FundOperation;
  fund_total?: number;
  fund_share?: number | null;
  trip_name?: string | null;
};

export type { NewTransaction } from './transactionWrites';

const SELECT_FULL = `
  SELECT tx.*,
         c.name AS category_name,
         c.icon AS category_icon,
         c.is_default AS category_is_default,
         s.name AS sphere_name, t.name AS trip_name
  FROM transactions tx
  JOIN categories c ON c.id = tx.category_id
  LEFT JOIN spheres s ON s.id = tx.sphere_id
  LEFT JOIN trips t ON t.id = tx.trip_id
`;

export type TransactionFilter = {
  journal?: boolean;
  type?: TransactionType;
  sphereId?: string;
  tripId?: string;
  withTrip?: boolean;
  categoryId?: string;
  from?: number;
  to?: number;
};

export async function loadTransactions(filter?: TransactionFilter, includeLastDate = false) {
  const where: string[] = ['1=1'];
  const params: (string | number)[] = [];
  if (filter?.type) { where.push('tx.type = ?'); params.push(filter.type); }
  if (filter?.sphereId) { where.push('tx.sphere_id = ?'); params.push(filter.sphereId); }
  if (filter?.tripId) { where.push('tx.trip_id = ?'); params.push(filter.tripId); }
  else if (filter?.withTrip) where.push('tx.trip_id IS NOT NULL');
  if (filter?.categoryId) { where.push('tx.category_id = ?'); params.push(filter.categoryId); }
  if (filter?.from != null) { where.push('tx.spent_at >= ?'); params.push(filter.from); }
  if (filter?.to != null) { where.push('tx.spent_at <= ?'); params.push(filter.to); }

  const db = getDb();
  const [transactions, { rows, unresolved }, lastDate] = await Promise.all([
    db.getAllAsync<TransactionWithCategory>(
      `${SELECT_FULL} WHERE ${where.join(' AND ')} ORDER BY tx.spent_at DESC`, params
    ),
    readFundLedger(db, filter),
    includeLastDate ? lastJournalDate(db) : null,
  ]);
  if (rows.length) {
    transactions.push(...rows);
    transactions.sort((a, b) => b.spent_at - a.spent_at || b.created_at - a.created_at);
  }
  return { transactions, unresolved, lastDate };
}

export async function listTransactions(filter?: TransactionFilter) {
  return (await loadTransactions(filter)).transactions;
}

export async function getTransaction(id: string): Promise<TransactionWithCategory | null> {
  const row = await getDb().getFirstAsync<TransactionWithCategory>(
    `${SELECT_FULL} WHERE tx.id = ?`,
    [id]
  );
  return row ?? null;
}

export async function addTransaction(data: NewTransaction): Promise<string> {
  const id = uuid();
  await insertTransactionRow(getDb(), id, data);
  return id;
}

export async function updateTransaction(id: string, data: Partial<NewTransaction>): Promise<void> {
  await updateTransactionRow(getDb(), id, data);
}

export async function deleteTransaction(id: string): Promise<void> {
  await deleteTransactionRow(getDb(), id);
}

export async function categoryHasTransactions(categoryId: string): Promise<boolean> {
  const row = await getDb().getFirstAsync<{ n: number }>(
    'SELECT COUNT(*) AS n FROM transactions WHERE category_id = ?',
    [categoryId]
  );
  return (row?.n ?? 0) > 0;
}

/**
 * Пересчитывает записи в `currency` по новому курсу `rate` (сколько base за 1 currency):
 * поездочный пересчёт — у поездок с базовой валютой `base`; домашний — если
 * `base` совпадает с домашней валютой. Возвращает число затронутых записей.
 */
export async function repriceTransactions(
  base: string,
  currency: string,
  rate: number,
  homeCurrency: string
): Promise<number> {
  const db = getDb();
  return serializedTransaction(db, async (tx) => {
    const db = tx;
    const res = await db.runAsync(
      `UPDATE transactions SET rate_used = ?, amount_base = amount * ?
       WHERE currency = ? AND trip_id IN (SELECT id FROM trips WHERE base_currency = ?)`,
      [rate, rate, currency, base]
    );
    let changed = res.changes;
    if (base === homeCurrency) {
      const home = await db.runAsync(
        `UPDATE transactions SET rate_home = ?, amount_home = amount * ?
         WHERE currency = ?`,
        [rate, rate, currency]
      );
      const funds = await db.runAsync(
        `UPDATE fund_entries SET rate_home = ?, home_currency = ?
         WHERE fund_id IN (SELECT id FROM funds WHERE currency = ?)`, [rate, base, currency]
      );
      changed = Math.max(changed, home.changes) + funds.changes;
    }
    return changed;
  });
}

/** Пересчитывает amount_base трат поездки в её (новую) базовую валюту. */
export async function listTripTransactions(tripId: string): Promise<TransactionRow[]> {
  return getDb().getAllAsync<TransactionRow>(
    'SELECT * FROM transactions WHERE trip_id = ?',
    [tripId]
  );
}
