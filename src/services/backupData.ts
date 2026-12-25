import { listTransactions } from '../repositories/transactionsRepo';
import { getDb } from '../db';
import i18n from '../i18n';
import { categoryLabel } from '../lib/category';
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
import { serializedTransaction, type SyncDatabase } from '../sync/db';
import type { BackupV2 } from './backupImport';

/** CSV escaping. */
function csvCell(value: string | number | null): string {
  if (value == null) return '';
  const s = String(value);
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function buildCsv(): Promise<string> {
  const rows = await listTransactions({ journal: true });
  const header = [
    'date', 'type', 'sphere', 'trip', 'category', 'amount', 'currency',
    'amount_home', 'note', 'one_time', 'fund', 'fund_operation', 'personal_amount', 'personal_amount_home',
  ].join(',');

  const lines = rows.map((r) => {
    const category = categoryLabel(
      { name: r.category_name, is_default: r.category_is_default },
      i18n.t.bind(i18n) as never
    );
    return [
      csvCell(new Date(r.spent_at).toISOString()),
      csvCell(r.fund_operation && r.fund_operation !== 'purchase' ? 'transfer' : r.type),
      csvCell(r.sphere_name),
      csvCell(r.trip_name ?? null),
      csvCell(category),
      csvCell(r.amount),
      csvCell(r.currency),
      csvCell(r.amount_home),
      csvCell(r.note),
      csvCell(r.one_time),
      csvCell(r.fund_id ? category : null),
      csvCell(r.fund_operation ?? null),
      csvCell(r.fund_operation ? r.fund_share ?? null : r.amount),
      csvCell(!r.fund_operation ? r.amount_home : r.fund_share != null && r.rate_home != null
        ? r.fund_share * r.rate_home : null),
    ].join(',');
  });

  return [header, ...lines].join('\n');
}

/** Full consistent snapshot. Includes templates, manual rates and settings. */
export async function buildJson(): Promise<string> {
  const db = getDb() as unknown as SyncDatabase;
  return serializedTransaction(db, async (tx) => {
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
    const backup: BackupV2 = {
      version: 2,
      exportedAt: Date.now(),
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
    return JSON.stringify(backup, null, 2);
  });
}
