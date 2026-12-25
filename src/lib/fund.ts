import type { FundEntryRow, FundSource } from '../db/types';
import type { TransactionWithCategory } from '../repositories/transactionsRepo';

/** Варианты «чьи деньги» — порядок кнопок и строк на экранах копилки. */
export const FUND_SOURCES: FundSource[] = ['me', 'my_parents', 'partner_parents'];
export const MAJOR_SPHERE_ID = 'sphere_major';

export function personalShare(entry: FundEntryRow): number | null {
  if (entry.type !== 'expense' || entry.is_return) return null;
  if (entry.personal_amount != null) return entry.personal_amount;
  // Old Expo purchases did not store a numeric share. "Common" was the
  // default, so it cannot be assumed to mean either full payment or zero.
  if (entry.source === 'me') return entry.amount;
  if (entry.source === 'my_parents' || entry.source === 'partner_parents') return 0;
  return null;
}

export function parsePersonalShare(input: string, total: number): number | null {
  const text = input.trim().replace(',', '.');
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) && value <= total ? value : null;
}

export function entryRoute(row: TransactionWithCategory) {
  if (row.fund_id && row.fund_archived) {
    return { pathname: '/fund/[id]' as const, params: { id: row.fund_id } };
  }
  return row.fund_id && row.fund_entry_id
    ? { pathname: '/fund/entry' as const, params: { fundId: row.fund_id, entryId: row.fund_entry_id } }
    : { pathname: '/transaction/[id]' as const, params: { id: row.id } };
}
