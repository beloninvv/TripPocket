import type { FundEntryRow, FundEntryType, FundSource } from '../db/types';
import type { TransactionWithCategory } from '../repositories/transactionsRepo';

export const MAJOR_SPHERE_ID = 'sphere_major';

export const fundJournalId = (id: string) => 'fund-entry:' + id;

export function personalShare(entry: FundEntryRow): number | null {
  if (entry.type !== 'expense' || entry.is_return) return null;
  if (entry.personal_amount != null) return entry.personal_amount;
  // Old Expo purchases did not store a numeric share. "Common" was the
  // default, so it cannot be assumed to mean either full payment or zero.
  if (entry.source === 'me') return entry.amount;
  if (entry.source === 'my_parents' || entry.source === 'partner_parents') return 0;
  return null;
}

/** Only older split or unclassified purchases need an explicit share. */
export function needsShareEditor(entry: FundEntryRow | null): boolean {
  return !!entry && entry.type === 'expense' && !entry.is_return && personalShare(entry) !== entry.amount;
}

/**
 * Both entry points record personal operations. Only editing the same kind
 * of historical operation can retain non-personal attribution.
 */
export function fundAttribution(
  draft: { type: FundEntryType; amount: number; isReturn?: boolean },
  original: FundEntryRow | null = null,
  legacyShare: number | null = null
): { source: FundSource | null; personalAmount: number | null } {
  if (draft.type === 'deposit') {
    return { source: original?.type === 'deposit' ? original.source : 'me', personalAmount: null };
  }
  if (draft.isReturn) return { source: 'me', personalAmount: null };
  const share = needsShareEditor(original) ? legacyShare : draft.amount;
  if (share == null || !Number.isFinite(share) || share < 0 || share > draft.amount) {
    throw new Error('Invalid personal share');
  }
  if (original && draft.amount === original.amount && share === personalShare(original)) {
    return { source: original.source, personalAmount: share };
  }
  const other = original?.source === 'my_parents' || original?.source === 'partner_parents';
  return {
    source: share === draft.amount ? 'me' : share === 0 && other ? original.source : null,
    personalAmount: share,
  };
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
