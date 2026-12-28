import { LOCAL_USER_ID } from '../db/migrations';
import type { PaymentMethod, TransactionType } from '../db/types';
import { runSerialized, type SyncDatabase } from '../sync/db';
import { prepareUsage } from '../services/productActivity';
import { notifyLocalChange } from '../sync/localChanges';

export type NewTransaction = {
  type: TransactionType;
  paymentMethod?: PaymentMethod | null;
  amount: number;
  currency: string;
  categoryId: string;
  sphereId?: string | null;
  tripId?: string | null;
  amountHome?: number | null;
  rateHome?: number | null;
  amountBase?: number | null;
  rateUsed?: number | null;
  note?: string | null;
  spentAt?: number; // по умолчанию — сейчас
  oneTime?: boolean;
};

/** Ordinary transactions only; fund entries have their own ledger. */
export async function insertTransactionRow(db: SyncDatabase, id: string, data: NewTransaction): Promise<void> {
  const now = Date.now();
  const recordActivity = prepareUsage(db,
    data.type === 'income' ? 'income' : data.tripId ? 'trip_expense' : 'expense');
  await runSerialized(db,
    `INSERT INTO transactions
       (id, user_id, type, amount, currency, amount_home, rate_home, amount_base,
        rate_used, category_id, sphere_id, trip_id, note, one_time, spent_at, created_at, payment_method)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      LOCAL_USER_ID,
      data.type,
      data.amount,
      data.currency,
      data.amountHome ?? null,
      data.rateHome ?? null,
      data.amountBase ?? null,
      data.rateUsed ?? null,
      data.categoryId,
      data.sphereId ?? null,
      data.tripId ?? null,
      data.note ?? null,
      data.oneTime ? 1 : 0,
      data.spentAt ?? now,
      now,
      data.type === 'expense' ? data.paymentMethod ?? null : null,
    ]
  );
  notifyLocalChange(db);
  await recordActivity?.();
}

/** Omitted paymentMethod preserves the original value; explicit null clears it. */
export async function updateTransactionRow(db: SyncDatabase, id: string, data: Partial<NewTransaction>): Promise<void> {
  const fields: string[] = [];
  const values: (string | number | null)[] = [];
  const set = (field: string, value: string | number | null) => {
    fields.push(`${field} = ?`);
    values.push(value);
  };
  if (data.type !== undefined) set('type', data.type);
  if (data.type === 'income') set('payment_method', null);
  else if (data.paymentMethod !== undefined) set('payment_method', data.paymentMethod);
  if (data.amount !== undefined) set('amount', data.amount);
  if (data.currency !== undefined) set('currency', data.currency);
  if (data.amountHome !== undefined) set('amount_home', data.amountHome);
  if (data.rateHome !== undefined) set('rate_home', data.rateHome);
  if (data.amountBase !== undefined) set('amount_base', data.amountBase);
  if (data.rateUsed !== undefined) set('rate_used', data.rateUsed);
  if (data.categoryId !== undefined) set('category_id', data.categoryId);
  if (data.sphereId !== undefined) set('sphere_id', data.sphereId);
  if (data.tripId !== undefined) set('trip_id', data.tripId);
  if (data.note !== undefined) set('note', data.note);
  if (data.oneTime !== undefined) set('one_time', data.oneTime ? 1 : 0);
  if (data.spentAt !== undefined) set('spent_at', data.spentAt);
  if (fields.length === 0) return;
  values.push(id);
  const result = await runSerialized(db,
    `UPDATE transactions SET ${fields.join(', ')} WHERE id = ?`,
    values
  );
  if (result.changes) notifyLocalChange(db);
}

export async function deleteTransactionRow(db: SyncDatabase, id: string): Promise<void> {
  const result = await runSerialized(db, 'DELETE FROM transactions WHERE id = ?', [id]);
  if (result.changes) notifyLocalChange(db);
}
