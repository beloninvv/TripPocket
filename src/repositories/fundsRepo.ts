import { prepareUsage } from '../services/productActivity';
import { getDb } from '../db';
import { LOCAL_USER_ID } from '../db/migrations';
import type { FundEntryRow, FundRow } from '../db/types';
import { uuid } from '../lib/id';
import { fundAttribution } from '../lib/fund';
import {
  deleteActiveFundEntry, deleteEmptyFundRow, FundUnavailableError, setFundArchiveState,
  writeFundEntry, type NewFundEntry,
} from './fundWrites';
export { FundUnavailableError, type NewFundEntry } from './fundWrites';
import { deleteFundRows } from './entityMutations';
import { runSerialized, serializedTransaction } from '../sync/db';

export type NewFund = {
  name: string;
  budget: number | null;
  goal: number | null;
  targetDate: number | null;
};

export async function listFunds(): Promise<FundRow[]> {
  return getDb().getAllAsync<FundRow>(
    'SELECT * FROM funds WHERE user_id = ? ORDER BY created_at DESC',
    [LOCAL_USER_ID]
  );
}

export async function getFund(id: string): Promise<FundRow | null> {
  const row = await getDb().getFirstAsync<FundRow>('SELECT * FROM funds WHERE id = ?', [id]);
  return row ?? null;
}

export async function createFund(data: NewFund): Promise<string> {
  const id = uuid();
  const db = getDb();
  const record = prepareUsage(db, 'create_fund');
  await serializedTransaction(db, async (tx) => {
    const db = tx;
    const row = await db.getFirstAsync<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'base_currency'",
      []
    );
    const currency = row?.value ?? 'RUB';
    await db.runAsync(
      `INSERT INTO funds (id, user_id, name, currency, budget, goal, target_date, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        LOCAL_USER_ID,
        data.name.trim(),
        currency,
        data.budget,
        data.goal,
        data.targetDate,
        Date.now(),
      ]
    );
  });
  await record?.();
  return id;
}

export async function updateFund(id: string, data: NewFund): Promise<void> {
  const result = await runSerialized(getDb(),
    `UPDATE funds SET name = ?, budget = ?, goal = ?, target_date = ?
     WHERE id = ? AND user_id = ? AND is_archived = 0`,
    [data.name.trim(), data.budget, data.goal, data.targetDate, id, LOCAL_USER_ID]
  );
  if (!result.changes) throw new FundUnavailableError();
}

export function setFundArchived(id: string, archived: boolean): Promise<void> {
  return setFundArchiveState(getDb(), id, archived);
}

export function deleteEmptyFund(id: string): Promise<void> {
  return deleteEmptyFundRow(getDb(), id);
}

/** Удаляет копилку вместе со всеми её записями. */
export async function deleteFund(id: string): Promise<void> {
  await deleteFundRows(getDb(), id);
}

/** Записи копилки (или всех копилок), новые сверху. */
export async function listFundEntries(fundId?: string): Promise<FundEntryRow[]> {
  return fundId
    ? getDb().getAllAsync<FundEntryRow>(
        'SELECT * FROM fund_entries WHERE fund_id = ? ORDER BY spent_at DESC',
        [fundId]
      )
    : getDb().getAllAsync<FundEntryRow>('SELECT * FROM fund_entries ORDER BY spent_at DESC');
}

export async function getFundEntry(id: string): Promise<FundEntryRow | null> {
  const row = await getDb().getFirstAsync<FundEntryRow>(
    'SELECT * FROM fund_entries WHERE id = ?',
    [id]
  );
  return row ?? null;
}

type FundDraft = Omit<NewFundEntry, 'source' | 'personalAmount'>;

export async function addFundEntry(data: FundDraft): Promise<string> {
  const id = uuid();
  await writeFundEntry(getDb(), id, { ...data, ...fundAttribution(data) }, false);
  return id;
}

export async function updateFundEntry(original: FundEntryRow, data: FundDraft, legacyShare: number | null): Promise<void> {
  if (original.fund_id !== data.fundId) throw new FundUnavailableError();
  return writeFundEntry(getDb(), original.id, { ...data, ...fundAttribution(data, original, legacyShare) }, true);
}

export async function deleteFundEntry(id: string): Promise<void> {
  await deleteActiveFundEntry(getDb(), id);
}

/**
 * Мои пополнения копилок — деньги, ушедшие из кошелька (строка «Отложено»
 * в обзоре). Копилка в другой валюте, чем домашняя, в обзор не попадает.
 */
export async function listOwnDeposits(
  home: string, range?: { from: number; to: number }
): Promise<Pick<FundEntryRow, 'amount' | 'spent_at'>[]> {
  return getDb().getAllAsync<Pick<FundEntryRow, 'amount' | 'spent_at'>>(
    `SELECT CASE WHEN e.is_return = 1 THEN -e.amount ELSE e.amount END AS amount, e.spent_at
     FROM fund_entries e
     JOIN funds f ON f.id = e.fund_id AND f.user_id = e.user_id
     WHERE (e.type = 'deposit' OR e.is_return = 1) AND e.source = 'me' AND f.currency = ?
     ${range ? 'AND e.spent_at BETWEEN ? AND ?' : ''}`,
    range ? [home, range.from, range.to] : [home]
  );
}
