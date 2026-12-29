import { LOCAL_USER_ID } from '../db/migrations';
import type { FundEntryRow, FundEntryType, FundSource } from '../db/types';
import { personalShare } from '../lib/fund';
import { runSerialized, serializedTransaction, type SyncDatabase } from '../sync/db';
import { prepareUsage } from '../services/productActivity';
import { notifyLocalChange } from '../sync/localChanges';

export class FundUnavailableError extends Error {
  constructor() {
    super('Fund unavailable');
  }
}

// Check the state inside the serialized mutation. A pull can archive a fund
// after its form, payment chooser or delete confirmation has already opened.
export async function setFundArchiveState(db: SyncDatabase, id: string, archived: boolean) {
  const result = await runSerialized(db,
    'UPDATE funds SET is_archived = ? WHERE id = ? AND user_id = ? AND is_archived = ?',
    [archived ? 1 : 0, id, LOCAL_USER_ID, archived ? 0 : 1]);
  if (!result.changes) throw new FundUnavailableError();
}

export async function deleteEmptyFundRow(db: SyncDatabase, id: string) {
  const result = await runSerialized(db,
    `DELETE FROM funds WHERE id = ? AND user_id = ? AND is_archived = 0
     AND NOT EXISTS (SELECT 1 FROM fund_entries WHERE fund_id = funds.id)`,
    [id, LOCAL_USER_ID]);
  if (!result.changes) throw new FundUnavailableError();
}

export async function deleteActiveFundEntry(db: SyncDatabase, id: string) {
  const result = await runSerialized(db,
    `DELETE FROM fund_entries WHERE id = ? AND user_id = ? AND EXISTS (
       SELECT 1 FROM funds WHERE id = fund_entries.fund_id AND user_id = fund_entries.user_id AND is_archived = 0
     )`, [id, LOCAL_USER_ID]);
  if (!result.changes) throw new FundUnavailableError();
  notifyLocalChange(db);
}

export type NewFundEntry = {
  fundId: string;
  type: FundEntryType;
  amount: number;
  source: FundSource | null;
  personalAmount?: number | null;
  isReturn?: boolean;
  note: string | null;
  spentAt: number;
};

export async function writeFundEntry(db: SyncDatabase, id: string, data: NewFundEntry, edit: boolean) {
  const purchase = data.type === 'expense' && !data.isReturn;
  const share = data.personalAmount ?? null;
  const recordActivity = edit ? undefined : prepareUsage(db,
    data.isReturn ? 'fund_return' : !purchase ? 'fund_deposit'
      : share != null && share > 0 ? 'fund_expense' : 'fund_other');
  if (!Number.isFinite(data.amount) || data.amount <= 0 ||
      (purchase ? share == null || !Number.isFinite(share) || share < 0 || share > data.amount : share != null) ||
      (data.isReturn && (data.type !== 'expense' || data.source !== 'me'))) throw new Error('Invalid fund entry');

  await serializedTransaction(db, async tx => {
    const fund = await tx.getFirstAsync<{ currency: string; home: string }>(
      `SELECT currency, coalesce((SELECT value FROM settings WHERE key='base_currency'), 'RUB') AS home
       FROM funds WHERE id=? AND user_id=? AND is_archived=0`, [data.fundId, LOCAL_USER_ID]);
    if (!fund) throw new FundUnavailableError();
    const old = edit ? await tx.getFirstAsync<FundEntryRow>(
      'SELECT * FROM fund_entries WHERE id=? AND fund_id=? AND user_id=?',
      [id, data.fundId, LOCAL_USER_ID]) : null;
    if (edit && !old) throw new Error('Entry not found');
    // Historical imports may contain an unattributed deposit. Allow its
    // owner to edit the note without turning it into personal savings.
    if (data.type === 'deposit' && !data.source && !(old?.type === 'deposit' && old.source === null)) {
      throw new Error('Invalid fund entry');
    }
    if (data.isReturn) {
      const totals = await tx.getFirstAsync<{ own: number; balance: number }>(
        `SELECT sum(CASE WHEN type='deposit' AND source='me' THEN amount WHEN is_return=1 THEN -amount ELSE 0 END) AS own,
                sum(CASE WHEN type='deposit' THEN amount ELSE -amount END) AS balance
         FROM fund_entries WHERE fund_id=? AND user_id=? AND id<>?`, [data.fundId, LOCAL_USER_ID, id]);
      const maximum = Math.min(totals?.own ?? 0, totals?.balance ?? 0);
      if (Math.round(data.amount * 100) > Math.round(maximum * 100)) throw new Error('RETURN_LIMIT');
    }
    const { currency, home } = fund;
    // Keep the original conversion on edits. Newly recorded operations use
    // the same local rate cache as ordinary purchases, including offline.
    const rate = currency === home ? 1 : (old?.home_currency === home ? old.rate_home : null) ??
      (await tx.getFirstAsync<{ rate: number }>('SELECT rate FROM rates WHERE base=? AND currency=?', [home, currency]))?.rate ?? null;
    // Expo inferred some shares from the source. Keep that representation
    // when an edit leaves the purchase and its attribution unchanged.
    const storedShare = purchase && old && old.personal_amount == null && old.source === data.source &&
      old.amount === data.amount && personalShare(old) === share ? null : share;
    const values = [data.type, data.amount, data.source, data.note, data.spentAt,
      storedShare, data.isReturn ? 1 : 0, rate, rate == null ? null : home];
    if (edit) {
      await tx.runAsync(
        `UPDATE fund_entries SET type=?, amount=?, source=?, note=?, spent_at=?, personal_amount=?,
           is_return=?, rate_home=?, home_currency=? WHERE id=? AND fund_id=? AND user_id=?`,
        [...values, id, data.fundId, LOCAL_USER_ID]);
    } else {
      await tx.runAsync(
        `INSERT INTO fund_entries
           (type, amount, source, note, spent_at, personal_amount, is_return, rate_home, home_currency,
            id, user_id, fund_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [...values, id, LOCAL_USER_ID, data.fundId, Date.now()]);
    }
  });
  notifyLocalChange(db);
  await recordActivity?.();
}
