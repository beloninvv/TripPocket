import type {
  CategoryRow,
  FundEntryRow,
  FundRow,
  RateRow,
  SettingRow,
  SphereRow,
  TemplateRow,
  TransactionRow,
  TripRow,
} from '../db/types';
import type { SyncDatabase } from '../sync/db';
import type { BackupV2 } from './backupImport';

/** Called inside one serialized transaction for export or to verify a pending import. */
export async function readWalletSnapshot(tx: SyncDatabase, exportedAt = Date.now()): Promise<BackupV2> {
  const [trips, transactions, categories, spheres, settings, rates, funds, fundEntries, templates] =
    await Promise.all([
      tx.getAllAsync<TripRow>('SELECT * FROM trips', []),
      tx.getAllAsync<TransactionRow>('SELECT * FROM transactions', []),
      tx.getAllAsync<CategoryRow>('SELECT * FROM categories', []),
      tx.getAllAsync<SphereRow>('SELECT * FROM spheres', []),
      tx.getAllAsync<SettingRow>('SELECT * FROM settings', []),
      tx.getAllAsync<RateRow>('SELECT * FROM rates WHERE manual = 1', []),
      tx.getAllAsync<FundRow>('SELECT * FROM funds', []),
      tx.getAllAsync<FundEntryRow>('SELECT * FROM fund_entries', []),
      tx.getAllAsync<TemplateRow>('SELECT * FROM templates', []),
    ]);
  const home = settings.find((s) => s.key === 'base_currency')?.value ?? 'RUB';
  return {
    version: 2,
    exportedAt,
    homeCurrency: home,
    trips,
    transactions,
    categories,
    spheres,
    settings,
    rates,
    funds,
    fundEntries,
    templates,
  };
}
