import { comparePlainDecimals, isPlainDecimal } from './decimal';
import { SyncProtocolError } from './errors';
import { SETTINGS_KEYS, SYNC_ENTITIES, type JsonObject, type SettingKey, type SyncEntity } from './types';

/**
 * Strict, portable validation for data that is about to be written to the
 * local account database. It deliberately mirrors the server's entity schemas
 * without importing any server or Node module. A malformed pull page must fail
 * before a single business row, shadow row, conflict or cursor is written.
 */

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;
const RATE_KEY_PATTERN = /^([A-Z]{3}):([A-Z]{3})$/;

export const MAX_SAFE_TIMESTAMP = Number.MAX_SAFE_INTEGER;
const MIN_SORT_ORDER = -2_147_483_648;
const MAX_SORT_ORDER = 2_147_483_647;

function fail(message: string): never {
  throw new SyncProtocolError(message);
}

function assertEntity(entity: SyncEntity): void {
  if (!(SYNC_ENTITIES as readonly string[]).includes(entity)) {
    fail('Unknown sync entity');
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertExactKeys(
  data: Record<string, unknown>,
  keys: readonly string[],
  label: string,
  optional: readonly string[] = []
): void {
  const expected = new Set([...keys, ...optional]);
  for (const key of Object.keys(data)) {
    if (!expected.has(key)) fail(`${label} contains an unknown field: ${key}`);
  }
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(data, key)) {
      fail(`${label} is missing field: ${key}`);
    }
  }
}

function assertString(
  value: unknown,
  label: string,
  options: {
    min?: number;
    max: number;
    allowEmpty?: boolean;
    noNul?: boolean;
    /** Server notes/settings allow newlines and tabs, but never NUL. */
    allowControl?: boolean;
  }
): string {
  const min = options.min ?? 0;
  if (typeof value !== 'string') fail(`${label} must be a string`);
  if (value.length < min || value.length > options.max) {
    fail(`${label} has an invalid length`);
  }
  if (!options.allowEmpty && value.length === 0) fail(`${label} must not be empty`);
  if (!options.allowControl && CONTROL_CHARACTERS.test(value)) {
    fail(`${label} must not contain control characters`);
  }
  if (options.noNul && value.includes('\u0000')) fail(`${label} must not contain NUL`);
  return value;
}

function assertNullableString(
  value: unknown,
  label: string,
  options: { max: number; noNul?: boolean; allowControl?: boolean }
): string | null {
  if (value === null) return null;
  return assertString(value, label, { ...options, allowEmpty: true });
}

function assertName(value: unknown, label: string): string {
  return assertString(value, label, { min: 1, max: 200 });
}

function assertIcon(value: unknown, label: string): string | null {
  if (value === null) return null;
  return assertString(value, label, { max: 100, allowEmpty: true });
}

function assertId(value: unknown, label: string): string {
  if (typeof value !== 'string') fail(`${label} must be a string`);
  if (value.length === 0 || value.length > 255) fail(`${label} has an invalid length`);
  if (CONTROL_CHARACTERS.test(value)) fail(`${label} must not contain control characters`);
  return value;
}

function assertNullableId(value: unknown, label: string): string | null {
  if (value === null) return null;
  return assertId(value, label);
}

function assertCurrency(value: unknown, label: string, nullable = false): string | null {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || !CURRENCY_PATTERN.test(value)) {
    fail(`${label} must be an uppercase ISO 4217 code`);
  }
  return value;
}

function assertDecimal(value: unknown, label: string, nullable = false): string | null {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || !isPlainDecimal(value)) {
    fail(`${label} must be a bounded plain decimal string`);
  }
  return value;
}

function assertFlag(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') fail(`${label} must be a boolean`);
  return value;
}

function assertTimestamp(value: unknown, label: string, nullable = false): number | null {
  if (nullable && value === null) return null;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > MAX_SAFE_TIMESTAMP
  ) {
    fail(`${label} must be a safe non-negative epoch millisecond integer`);
  }
  return value;
}

function assertSortOrder(value: unknown, label: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < MIN_SORT_ORDER ||
    value > MAX_SORT_ORDER
  ) {
    fail(`${label} must be an int32`);
  }
  return value;
}

function assertEnum<T extends string>(value: unknown, label: string, values: readonly T[]): T {
  if (typeof value !== 'string' || !(values as readonly string[]).includes(value)) {
    fail(`${label} is not an allowed value`);
  }
  return value as T;
}

/** Parses a rates composite key, mirroring the server's exact shape. */
export function parseRateKey(key: string): { base: string; currency: string } {
  const match = RATE_KEY_PATTERN.exec(key);
  if (!match) fail('Rates key must be BASE:CURRENCY with ISO 4217 codes');
  return { base: match[1]!, currency: match[2]! };
}

export function isSettingKey(value: string): value is SettingKey {
  return (SETTINGS_KEYS as readonly string[]).includes(value);
}

function assertSettingValue(key: SettingKey, value: string): void {
  switch (key) {
    case 'language':
      assertEnum(value, 'language', ['ru', 'en'] as const);
      return;
    case 'theme':
      assertEnum(value, 'theme', ['system', 'light', 'dark'] as const);
      return;
    case 'base_currency':
    case 'last_currency':
      assertCurrency(value, key);
      return;
    case 'last_in_trip':
      assertEnum(value, 'last_in_trip', ['0', '1'] as const);
      return;
    case 'active_trip_id':
    case 'last_sphere':
    case 'last_category':
      // The app stores an empty string when the selection is cleared.
      if (value !== '') assertId(value, key);
      return;
  }
}

/**
 * Validates the record key before it is used to read or write a row. Settings
 * keys are an allowlist; rates use BASE:CURRENCY; every other entity uses an
 * application id.
 */
export function validateEntityKey(entity: SyncEntity, key: string): void {
  assertEntity(entity);
  if (typeof key !== 'string' || key.length === 0 || key.length > 255) {
    fail('Invalid sync key');
  }
  if (key.includes('\u0000')) fail('Sync key must not contain NUL');
  if (entity === 'rates') {
    parseRateKey(key);
    return;
  }
  if (entity === 'settings') {
    if (!isSettingKey(key)) fail('Setting key is not on the sync allowlist');
    return;
  }
  assertId(key, `${entity} key`);
}

/**
 * Validates one entity payload. Returns the same object on success; throws a
 * SyncProtocolError on any unknown field, missing field, wrong type, enum,
 * decimal, timestamp or setting value.
 */
export function validateEntityData(
  entity: SyncEntity,
  key: string,
  value: unknown
): JsonObject {
  assertEntity(entity);
  if (!isObject(value)) fail('Sync data must be an object');
  const data = value;
  switch (entity) {
    case 'spheres':
      assertExactKeys(
        data,
        ['name', 'icon', 'monthly_limit', 'daily_limit', 'is_default', 'sort_order'],
        'spheres'
      );
      assertName(data.name, 'spheres.name');
      assertIcon(data.icon, 'spheres.icon');
      assertDecimal(data.monthly_limit, 'spheres.monthly_limit', true);
      assertDecimal(data.daily_limit, 'spheres.daily_limit', true);
      assertFlag(data.is_default, 'spheres.is_default');
      assertSortOrder(data.sort_order, 'spheres.sort_order');
      break;
    case 'categories':
      assertExactKeys(
        data,
        ['name', 'icon', 'is_default', 'sort_order', 'kind', 'sphere_id'],
        'categories'
      );
      assertName(data.name, 'categories.name');
      assertIcon(data.icon, 'categories.icon');
      assertFlag(data.is_default, 'categories.is_default');
      assertSortOrder(data.sort_order, 'categories.sort_order');
      assertEnum(data.kind, 'categories.kind', ['expense', 'income'] as const);
      assertNullableId(data.sphere_id, 'categories.sphere_id');
      break;
    case 'trips':
      assertExactKeys(
        data,
        ['name', 'base_currency', 'budget', 'start_date', 'end_date', 'created_at'],
        'trips'
      );
      assertName(data.name, 'trips.name');
      assertCurrency(data.base_currency, 'trips.base_currency');
      assertDecimal(data.budget, 'trips.budget', true);
      assertTimestamp(data.start_date, 'trips.start_date', true);
      assertTimestamp(data.end_date, 'trips.end_date', true);
      assertTimestamp(data.created_at, 'trips.created_at');
      break;
    case 'transactions':
      assertExactKeys(
        data,
        [
          'type',
          'amount',
          'currency',
          'amount_home',
          'rate_home',
          'amount_base',
          'rate_used',
          'category_id',
          'sphere_id',
          'trip_id',
          'note',
          'one_time',
          'spent_at',
          'created_at',
        ],
        'transactions',
        ['payment_method']
      );
      assertEnum(data.type, 'transactions.type', ['expense', 'income'] as const);
      if (data.payment_method !== undefined && data.payment_method !== null) {
        assertEnum(data.payment_method, 'transactions.payment_method', ['card', 'cash'] as const);
        if (data.type !== 'expense') fail('Only expenses can have a payment method');
      }
      assertDecimal(data.amount, 'transactions.amount');
      assertCurrency(data.currency, 'transactions.currency');
      assertDecimal(data.amount_home, 'transactions.amount_home', true);
      assertDecimal(data.rate_home, 'transactions.rate_home', true);
      assertDecimal(data.amount_base, 'transactions.amount_base', true);
      assertDecimal(data.rate_used, 'transactions.rate_used', true);
      assertId(data.category_id, 'transactions.category_id');
      assertNullableId(data.sphere_id, 'transactions.sphere_id');
      assertNullableId(data.trip_id, 'transactions.trip_id');
      assertNullableString(data.note, 'transactions.note', {
        max: 4_000,
        noNul: true,
        allowControl: true,
      });
      assertFlag(data.one_time, 'transactions.one_time');
      assertTimestamp(data.spent_at, 'transactions.spent_at');
      assertTimestamp(data.created_at, 'transactions.created_at');
      break;
    case 'templates':
      assertExactKeys(
        data,
        ['name', 'amount', 'currency', 'category_id', 'note', 'sort_order'],
        'templates'
      );
      assertName(data.name, 'templates.name');
      assertDecimal(data.amount, 'templates.amount', true);
      assertCurrency(data.currency, 'templates.currency', true);
      assertId(data.category_id, 'templates.category_id');
      assertNullableString(data.note, 'templates.note', {
        max: 4_000,
        noNul: true,
        allowControl: true,
      });
      assertSortOrder(data.sort_order, 'templates.sort_order');
      break;
    case 'rates':
      assertExactKeys(data, ['rate', 'updated_at', 'manual'], 'rates');
      parseRateKey(key);
      assertDecimal(data.rate, 'rates.rate');
      assertTimestamp(data.updated_at, 'rates.updated_at');
      assertFlag(data.manual, 'rates.manual');
      break;
    case 'funds':
      assertExactKeys(
        data,
        ['name', 'currency', 'budget', 'goal', 'target_date', 'created_at'],
        'funds',
        ['is_archived']
      );
      assertName(data.name, 'funds.name');
      assertCurrency(data.currency, 'funds.currency');
      assertDecimal(data.budget, 'funds.budget', true);
      assertDecimal(data.goal, 'funds.goal', true);
      assertTimestamp(data.target_date, 'funds.target_date', true);
      assertTimestamp(data.created_at, 'funds.created_at');
      if (data.is_archived !== undefined) assertFlag(data.is_archived, 'funds.is_archived');
      break;
    case 'fund_entries':
      assertExactKeys(
        data,
        ['fund_id', 'type', 'amount', 'source', 'note', 'spent_at', 'created_at'],
        'fund_entries',
        ['personal_amount', 'is_return', 'rate_home', 'home_currency']
      );
      assertId(data.fund_id, 'fund_entries.fund_id');
      assertEnum(data.type, 'fund_entries.type', ['deposit', 'expense'] as const);
      assertDecimal(data.amount, 'fund_entries.amount');
      if (data.source !== null) {
        assertEnum(data.source, 'fund_entries.source', [
          'me',
          'my_parents',
          'partner_parents',
        ] as const);
      }
      assertNullableString(data.note, 'fund_entries.note', {
        max: 4_000,
        noNul: true,
        allowControl: true,
      });
      assertTimestamp(data.spent_at, 'fund_entries.spent_at');
      assertTimestamp(data.created_at, 'fund_entries.created_at');
      if (data.personal_amount != null) {
        assertDecimal(data.personal_amount, 'fund_entries.personal_amount');
        if (data.type !== 'expense' || comparePlainDecimals(data.personal_amount as string, '0') < 0 ||
            comparePlainDecimals(data.personal_amount as string, data.amount as string) > 0) fail('Invalid fund personal amount');
      }
      if (data.is_return !== undefined) assertFlag(data.is_return, 'fund_entries.is_return');
      if (data.is_return === true && (data.type !== 'expense' || data.source !== 'me' || data.personal_amount != null)) {
        fail('Invalid fund return');
      }
      if ((data.rate_home != null) !== (data.home_currency != null)) fail('Incomplete fund home conversion');
      if (data.rate_home != null) {
        assertDecimal(data.rate_home, 'fund_entries.rate_home');
        if (comparePlainDecimals(data.rate_home as string, '0') <= 0) fail('Invalid fund home rate');
        assertCurrency(data.home_currency, 'fund_entries.home_currency');
      }

      break;
    case 'settings': {
      assertExactKeys(data, ['value'], 'settings');
      if (!isSettingKey(key)) fail('Setting key is not on the sync allowlist');
      const setting = assertString(data.value, 'settings.value', {
        max: 4_096,
        allowEmpty: true,
        noNul: true,
        allowControl: true,
      });
      assertSettingValue(key, setting);
      break;
    }
  }
  return data as JsonObject;
}
