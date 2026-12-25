import { LOCAL_USER_ID } from '../db/migrations';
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
import { ENTITY_MAPPINGS, keyFromRow, rowToWireData } from '../sync/mapping';
import { SETTINGS_KEYS, type SyncEntity } from '../sync/types';
import { validateEntityData, validateEntityKey } from '../sync/validate';

/**
 * Формат бэкапа v2 (единый журнал). Этим же файлом пользуется внешний
 * скрипт аналитики: transactions + categories + spheres + trips достаточно,
 * чтобы воспроизвести любые отчёты. Все суммы: amount — в валюте операции,
 * amount_home — в домашней валюте (settings.base_currency), amount_base —
 * в базовой валюте поездки (если запись сделана в контексте поездки).
 */
export type BackupV2 = {
  version: 2;
  exportedAt: number;
  homeCurrency: string;
  trips: TripRow[];
  transactions: TransactionRow[];
  categories: CategoryRow[];
  spheres: SphereRow[];
  settings: SettingRow[];
  rates: RateRow[];
  // Копилки; в бэкапах до сборки 19 полей нет — тогда импорт копилки не трогает
  funds?: FundRow[];
  fundEntries?: FundEntryRow[];
  // Шаблоны появились в бэкапе позже; при отсутствии поля существующие
  // шаблоны и необходимые им категории/сферы сохраняются.
  templates?: TemplateRow[];
};

export type ImportResult = { trips: number; expenses: number };
export type ImportPhase = 'choosing' | 'reading' | 'restoring';
export type ImportOptions = {
  onPhase?: (phase: ImportPhase) => void;
  review?: (summary: import('./backupReview').BackupReview) => Promise<boolean>;
};

type BeforeReplace = (tx: SyncDatabase) => Promise<void>;

/** Старый бэкап v1 (до журнала): расходы поездок. */
export type BackupV1 = {
  version?: number;
  trips?: TripRow[];
  expenses?: {
    id: string;
    trip_id: string;
    user_id: string;
    amount: number;
    currency: string;
    amount_base: number | null;
    rate_used: number | null;
    category_id: string;
    note: string | null;
    spent_at: number;
    created_at: number;
    one_time?: number;
  }[];
  categories?: CategoryRow[];
  settings?: SettingRow[];
};

function invalid(): never {
  throw new Error('Invalid backup file');
}

/**
 * Reads a backup file without trusting its shape. Kept here (not in the
 * platform export module) so browser and native importers agree.
 */
export function parseBackup(content: string): BackupV1 | BackupV2 {
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    throw new Error('INVALID_BACKUP_JSON');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('INVALID_BACKUP_JSON');
  }
  const record = raw as Record<string, unknown>;
  if ((record.version === 2 || record.version === undefined) &&
      Array.isArray(record.transactions) && !('expenses' in record)) {
    return record as unknown as BackupV2;
  }
  if ((record.version === 1 || record.version === undefined) &&
      Array.isArray(record.expenses) && !('transactions' in record)) {
    return record as unknown as BackupV1;
  }
  throw new Error('INVALID_BACKUP_JSON');
}

function assertFinite(value: unknown, nullable = true): void {
  if (value == null && nullable) return;
  if (typeof value !== 'number' || !Number.isFinite(value)) invalid();
}

function assertTimestamp(value: unknown, nullable = false): void {
  if (value == null && nullable) return;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 ||
      !Number.isFinite(new Date(value).getTime())) invalid();
}

function assertId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 255) invalid();
}

function assertUniqueIds(rows: { id: string }[], label: string): void {
  const seen = new Set<string>();
  for (const row of rows) {
    assertId(row.id);
    if (seen.has(row.id)) throw new Error(`Invalid backup file: duplicate ${label} ${row.id}`);
    seen.add(row.id);
  }
}

/** Validates structure and all business relations before any row is deleted. */
export function validateBackupV2(data: BackupV2): void {
  if (
    !Array.isArray(data.transactions) ||
    !Array.isArray(data.categories) ||
    !Array.isArray(data.trips ?? []) ||
    !Array.isArray(data.spheres ?? []) ||
    !Array.isArray(data.settings ?? []) ||
    !Array.isArray(data.rates ?? []) ||
    ((data.funds !== undefined || data.fundEntries !== undefined) &&
      (!Array.isArray(data.funds) || !Array.isArray(data.fundEntries))) ||
    (data.templates !== undefined && !Array.isArray(data.templates))
  ) {
    invalid();
  }

  assertUniqueIds(data.transactions, 'transaction');
  assertUniqueIds(data.categories, 'category');
  assertUniqueIds(data.trips ?? [], 'trip');
  assertUniqueIds(data.spheres ?? [], 'sphere');
  assertUniqueIds(data.funds ?? [], 'fund');
  assertUniqueIds(data.fundEntries ?? [], 'fund entry');
  assertUniqueIds(data.templates ?? [], 'template');

  const settings = data.settings ?? [];
  if (new Set(settings.map(s => s.key)).size !== settings.length) invalid();
  const home = settings.find(s => s.key === 'base_currency')?.value;
  if (data.homeCurrency != null && (!/^[A-Z]{3}$/.test(data.homeCurrency) || (home && home !== data.homeCurrency))) invalid();
  const rates = data.rates ?? [];
  if (new Set(rates.map(r => JSON.stringify([r.base, r.currency]))).size !== rates.length) invalid();
  const categories = new Map(data.categories.map((row) => [row.id, row]));
  const trips = new Set((data.trips ?? []).map((row) => row.id));
  const spheres = new Set((data.spheres ?? []).map((row) => row.id));
  const funds = new Set((data.funds ?? []).map((row) => row.id));

  for (const sphere of data.spheres ?? []) {
    if (typeof sphere.name !== 'string' || sphere.name.length === 0) invalid();
    assertFinite(sphere.monthly_limit);
    assertFinite(sphere.daily_limit);
  }
  for (const category of data.categories) {
    if (typeof category.name !== 'string' || typeof category.icon !== 'string') {
      if (category.icon !== null || typeof category.name !== 'string') invalid();
    }
    if (category.sphere_id != null && !spheres.has(category.sphere_id)) invalid();
    if (category.kind != null && category.kind !== 'expense' && category.kind !== 'income') {
      invalid();
    }
  }
  for (const trip of data.trips ?? []) {
    if (typeof trip.name !== 'string' || typeof trip.base_currency !== 'string') invalid();
    assertFinite(trip.budget);
    assertTimestamp(trip.start_date, true);
    assertTimestamp(trip.end_date, true);
    assertTimestamp(trip.created_at);
  }
  for (const tx of data.transactions) {
    assertId(tx.id);
    if (!categories.has(tx.category_id)) {
      throw new Error(`Invalid backup file: transaction ${tx.id} has an unknown category`);
    }
    if (tx.sphere_id != null && !spheres.has(tx.sphere_id)) invalid();
    if (tx.trip_id != null && !trips.has(tx.trip_id)) invalid();
    if (tx.type !== 'expense' && tx.type !== 'income') invalid();
    if (tx.payment_method != null &&
        (tx.type !== 'expense' || !['card', 'cash'].includes(tx.payment_method))) invalid();
    assertFinite(tx.amount, false);
    assertFinite(tx.amount_home);
    assertFinite(tx.amount_base);
    assertFinite(tx.rate_home);
    assertFinite(tx.rate_used);
    assertTimestamp(tx.spent_at);
    assertTimestamp(tx.created_at);
    if (typeof tx.currency !== 'string' || tx.currency.length === 0) invalid();
  }
  for (const fund of data.funds ?? []) {
    if (typeof fund.name !== 'string' || typeof fund.currency !== 'string') invalid();
    assertFinite(fund.budget);
    assertFinite(fund.goal);
    if (fund.is_archived !== undefined && fund.is_archived !== 0 && fund.is_archived !== 1) invalid();
    assertTimestamp(fund.target_date, true);
    assertTimestamp(fund.created_at);
  }
  for (const entry of data.fundEntries ?? []) {
    if (!funds.has(entry.fund_id)) invalid();
    if (entry.type !== 'deposit' && entry.type !== 'expense') invalid();
    assertFinite(entry.amount, false);
    assertFinite(entry.personal_amount);
    assertFinite(entry.rate_home);
    if (entry.source != null && !['me', 'my_parents', 'partner_parents'].includes(entry.source)) invalid();
    if (entry.personal_amount != null && (entry.type !== 'expense' || entry.personal_amount < 0 || entry.personal_amount > entry.amount)) invalid();
    if (entry.is_return !== undefined && entry.is_return !== 0 && entry.is_return !== 1) invalid();
    if (entry.is_return === 1 && (entry.type !== 'expense' || entry.source !== 'me' || entry.personal_amount != null)) invalid();
    if ((entry.rate_home != null) !== (entry.home_currency != null)) invalid();
    if (entry.rate_home != null && (entry.rate_home <= 0 || typeof entry.home_currency !== 'string' || !/^[A-Z]{3}$/.test(entry.home_currency))) invalid();
    assertTimestamp(entry.spent_at);
    assertTimestamp(entry.created_at);
  }
  for (const rate of data.rates ?? []) {
    if (typeof rate.base !== 'string' || typeof rate.currency !== 'string') invalid();
    assertFinite(rate.rate, false);
    if ((rate.rate as number) <= 0) invalid();
    assertTimestamp(rate.updated_at);
  }
  for (const setting of data.settings ?? []) {
    if (typeof setting.key !== 'string' || typeof setting.value !== 'string') invalid();
  }
  for (const template of data.templates ?? []) {
    if (typeof template.name !== 'string' || template.name.length === 0) invalid();
    if (!categories.has(template.category_id)) {
      throw new Error(`Invalid backup file: template ${template.id} has an unknown category`);
    }
    assertFinite(template.amount);
    assertFinite(template.sort_order, false);
  }
}

/**
 * Restores a v2 backup into an already-open database.
 *
 * Kept free of Expo imports so it can be exercised with real SQLite in tests.
 * `funds` is optional: an older backup without that field must leave the
 * existing funds and fund entries untouched. `templates` follows the same
 * rule. Preserve dependencies absent from older snapshots rather than silently
 * assigning a saved template to a different category.
 */
export async function importBackupV2(db: SyncDatabase, data: BackupV2, beforeReplace?: BeforeReplace): Promise<ImportResult> {
  validateBackupV2(data);
  await serializedTransaction(db, async (tx) => {
    const db = tx;
    await beforeReplace?.(db);
    const hasTemplates = Array.isArray(data.templates);
    let categories = data.categories;
    let spheres = data.spheres ?? [];
    if (!hasTemplates) {
      const preserved = await preserveTemplateDependencies(db, categories, spheres);
      categories = preserved.categories;
      spheres = preserved.spheres;
    }

    await db.execAsync(
      `DELETE FROM transactions; DELETE FROM trips; DELETE FROM categories;
       DELETE FROM spheres; DELETE FROM settings;
       DELETE FROM rates WHERE manual = 1;${hasTemplates ? ' DELETE FROM templates;' : ''}`
    );
    for (const s of spheres) {
      await db.runAsync(
        `INSERT INTO spheres (id, user_id, name, icon, monthly_limit, daily_limit, is_default, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          s.id,
          LOCAL_USER_ID,
          s.name,
          s.icon,
          s.monthly_limit,
          s.daily_limit,
          s.is_default ?? 0,
          s.sort_order ?? 0,
        ]
      );
    }
    for (const c of categories) {
      await db.runAsync(
        `INSERT INTO categories (id, user_id, name, icon, is_default, sort_order, kind, sphere_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          c.id,
          LOCAL_USER_ID,
          c.name,
          c.icon,
          c.is_default ?? 0,
          c.sort_order ?? 0,
          c.kind ?? 'expense',
          c.sphere_id ?? null,
        ]
      );
    }
    if (hasTemplates) {
      for (const tpl of data.templates ?? []) {
        await db.runAsync(
          `INSERT INTO templates (id, user_id, name, amount, currency, category_id, note, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            tpl.id,
            LOCAL_USER_ID,
            tpl.name,
            tpl.amount ?? null,
            tpl.currency ?? null,
            tpl.category_id,
            tpl.note ?? null,
            tpl.sort_order ?? 0,
          ]
        );
      }
    }
    for (const tr of data.trips ?? []) {
      await db.runAsync(
        `INSERT INTO trips (id, user_id, name, base_currency, budget, start_date, end_date, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          tr.id,
          LOCAL_USER_ID,
          tr.name,
          tr.base_currency,
          tr.budget,
          tr.start_date,
          tr.end_date,
          tr.created_at,
        ]
      );
    }
    for (const tx of data.transactions) {
      await db.runAsync(
        `INSERT INTO transactions
           (id, user_id, type, amount, currency, amount_home, rate_home, amount_base,
            rate_used, category_id, sphere_id, trip_id, note, one_time, spent_at, created_at, payment_method)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          tx.id,
          LOCAL_USER_ID,
          tx.type ?? 'expense',
          tx.amount,
          tx.currency,
          tx.amount_home ?? null,
          tx.rate_home ?? null,
          tx.amount_base ?? null,
          tx.rate_used ?? null,
          tx.category_id,
          tx.sphere_id ?? null,
          tx.trip_id ?? null,
          tx.note ?? null,
          tx.one_time ?? 0,
          tx.spent_at,
          tx.created_at ?? tx.spent_at,
          tx.payment_method ?? null,
        ]
      );
    }
    if (data.homeCurrency && data.homeCurrency !== 'RUB' && !data.settings?.some(s => s.key === 'base_currency')) {
      await db.runAsync("INSERT INTO settings (key, value) VALUES ('base_currency', ?)", [data.homeCurrency]);
    }
    for (const s of data.settings ?? []) {
      await db.runAsync('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [
        s.key,
        s.value,
      ]);
    }
    for (const r of data.rates ?? []) {
      await db.runAsync(
        `INSERT INTO rates (base, currency, rate, updated_at, manual) VALUES (?, ?, ?, ?, 1)
         ON CONFLICT(base, currency) DO UPDATE SET rate = excluded.rate, updated_at = excluded.updated_at, manual = 1`,
        [r.base, r.currency, r.rate, r.updated_at ?? Date.now()]
      );
    }
    if (Array.isArray(data.funds)) {
      await db.execAsync('DELETE FROM fund_entries; DELETE FROM funds;');
      for (const f of data.funds) {
        await db.runAsync(
          `INSERT INTO funds (id, user_id, name, currency, budget, goal, target_date, created_at, is_archived)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            f.id,
            LOCAL_USER_ID,
            f.name,
            f.currency,
            f.budget,
            f.goal,
            f.target_date,
            f.created_at,
            f.is_archived ?? 0,
          ]
        );
      }
      for (const e of data.fundEntries ?? []) {
        await db.runAsync(
          `INSERT INTO fund_entries
             (id, user_id, fund_id, type, amount, source, note, spent_at, created_at, personal_amount, is_return, rate_home, home_currency)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            e.id,
            LOCAL_USER_ID,
            e.fund_id,
            e.type,
            e.amount,
            e.source,
            e.note,
            e.spent_at,
            e.created_at,
            e.personal_amount ?? null,
            e.is_return ?? 0,
            e.rate_home ?? null,
            e.home_currency ?? null,
          ]
        );
      }
    }
    await validateImportedRows(db);
  });
  return { trips: data.trips?.length ?? 0, expenses: data.transactions.length };
}

/** Use the actual persisted/defaulted rows and the sync contract. Any invalid
 * enum, currency, limit or timestamp rolls back the import and its outbox. */
async function validateImportedRows(db: SyncDatabase): Promise<void> {
  for (const [entity, mapping] of Object.entries(ENTITY_MAPPINGS) as [SyncEntity, { table: string }][]) {
    const rows = await db.getAllAsync<Record<string, unknown>>(
      `SELECT * FROM ${mapping.table}${entity === 'rates' ? ' WHERE manual = 1' : ''}`, []
    );
    for (const row of rows) {
      const key = keyFromRow(entity, row);
      if (entity === 'settings' && !(SETTINGS_KEYS as readonly string[]).includes(key)) continue;
      validateEntityKey(entity, key);
      validateEntityData(entity, key, rowToWireData(entity, row, null));
    }
  }
}

async function preserveTemplateDependencies(
  db: SyncDatabase,
  incomingCategories: CategoryRow[],
  incomingSpheres: SphereRow[]
): Promise<{ categories: CategoryRow[]; spheres: SphereRow[] }> {
  const categories = [...incomingCategories];
  const spheres = [...incomingSpheres];
  const categoryIds = new Set(categories.map((row) => row.id));
  const sphereIds = new Set(spheres.map((row) => row.id));
  const templates = await db.getAllAsync<TemplateRow>('SELECT * FROM templates', []);
  for (const template of templates) {
    if (categoryIds.has(template.category_id)) continue;
    const category = await db.getFirstAsync<CategoryRow>(
      'SELECT * FROM categories WHERE id = ?', [template.category_id]
    );
    if (!category) throw new Error('Cannot preserve a template with a missing category');
    if (category.sphere_id && !sphereIds.has(category.sphere_id)) {
      const sphere = await db.getFirstAsync<SphereRow>(
        'SELECT * FROM spheres WHERE id = ?', [category.sphere_id]
      );
      if (!sphere) throw new Error('Cannot preserve a template with a missing sphere');
      spheres.push(sphere);
      sphereIds.add(sphere.id);
    }
    categories.push(category);
    categoryIds.add(category.id);
  }
  return { categories, spheres };
}

export function validateBackupV1(data: BackupV1) {
  const trips = data.trips;
  const expenses = data.expenses;
  if (
    !Array.isArray(trips) ||
    !Array.isArray(expenses) ||
    !Array.isArray(data.categories ?? []) ||
    !Array.isArray(data.settings ?? [])
  ) {
    throw new Error('Invalid backup file');
  }
  const categories = data.categories ?? [];
  const settings = data.settings ?? [];
  if (new Set(settings.map(s => s.key)).size !== settings.length) invalid();
  assertUniqueIds(categories, 'category');
  assertUniqueIds(trips, 'trip');
  assertUniqueIds(expenses, 'expense');
  const categoryIds = new Set(categories.map((row) => row.id));
  const tripIds = new Set(trips.map((row) => row.id));
  for (const category of categories) {
    if (typeof category.name !== 'string') invalid();
  }
  for (const trip of trips) {
    if (typeof trip.name !== 'string' || typeof trip.base_currency !== 'string') invalid();
    assertFinite(trip.budget);
    assertTimestamp(trip.start_date, true);
    assertTimestamp(trip.end_date, true);
    assertTimestamp(trip.created_at);
  }
  for (const expense of expenses) {
    if (!categoryIds.has(expense.category_id)) invalid();
    if (!tripIds.has(expense.trip_id)) invalid();
    assertFinite(expense.amount, false);
    assertFinite(expense.amount_base);
    assertFinite(expense.rate_used);
    assertTimestamp(expense.spent_at);
    assertTimestamp(expense.created_at, true);
    if (typeof expense.currency !== 'string') invalid();
  }
  for (const setting of settings) {
    if (typeof setting.key !== 'string' || typeof setting.value !== 'string') invalid();
  }

  return { categories, expenses, trips, settings };
}

/** Restores a v1 (pre-journal) backup into an already-open database. */
export async function importBackupV1(db: SyncDatabase, data: BackupV1, beforeReplace?: BeforeReplace): Promise<ImportResult> {
  const { categories, expenses, trips, settings } = validateBackupV1(data);
  await serializedTransaction(db, async (tx) => {
    const db = tx;
    await beforeReplace?.(db);
    const existingSpheres = await db.getAllAsync<SphereRow>('SELECT * FROM spheres', []);
    const preserved = await preserveTemplateDependencies(db, categories.map((row) => ({
      ...row, kind: 'expense' as const, sphere_id: null,
    })), existingSpheres);
    await db.execAsync(
      'DELETE FROM transactions; DELETE FROM trips; DELETE FROM categories; DELETE FROM settings;'
    );
    for (const c of preserved.categories) {
      await db.runAsync(
        `INSERT INTO categories (id, user_id, name, icon, is_default, sort_order, kind, sphere_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          c.id,
          LOCAL_USER_ID,
          c.name,
          c.icon,
          c.is_default ?? 0,
          c.sort_order ?? 0,
          c.kind,
          c.sphere_id,
        ]
      );
    }
    for (const tr of trips) {
      await db.runAsync(
        `INSERT INTO trips (id, user_id, name, base_currency, budget, start_date, end_date, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          tr.id,
          LOCAL_USER_ID,
          tr.name,
          tr.base_currency,
          tr.budget,
          tr.start_date,
          tr.end_date,
          tr.created_at,
        ]
      );
    }
    for (const e of expenses) {
      await db.runAsync(
        `INSERT INTO transactions
           (id, user_id, type, amount, currency, amount_home, rate_home, amount_base,
            rate_used, category_id, sphere_id, trip_id, note, one_time, spent_at, created_at)
         VALUES (?, ?, 'expense', ?, ?, NULL, NULL, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
        [
          e.id,
          LOCAL_USER_ID,
          e.amount,
          e.currency,
          e.amount_base,
          e.rate_used,
          e.category_id,
          e.trip_id,
          e.note,
          e.one_time ?? 0,
          e.spent_at,
          e.created_at ?? e.spent_at,
        ]
      );
    }
    for (const s of settings) {
      await db.runAsync('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [
        s.key,
        s.value,
      ]);
    }
    await validateImportedRows(db);
  });
  return { trips: trips.length, expenses: expenses.length };
}
