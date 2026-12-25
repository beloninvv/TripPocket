import { listTransactions } from '../repositories/transactionsRepo';
import { transactionsToCsv } from './backupCsv';
import { getDb } from '../db';
import i18n from '../i18n';
import { categoryLabel } from '../lib/category';
import { serializedTransaction, type SyncDatabase } from '../sync/db';
import { readWalletSnapshot } from './walletSnapshot';

export async function buildCsv(): Promise<string> {
  const rows = await listTransactions({ journal: true });
  return transactionsToCsv(rows, (row) => categoryLabel(
    { name: row.category_name, is_default: row.category_is_default },
    i18n.t.bind(i18n) as never
  ));
}

/** Full consistent snapshot. Includes templates, manual rates and settings. */
export async function buildJson(): Promise<string> {
  const db = getDb() as unknown as SyncDatabase;
  return serializedTransaction(db, async tx => JSON.stringify(await readWalletSnapshot(tx), null, 2));
}
