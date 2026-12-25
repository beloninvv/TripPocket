import { LOCAL_USER_ID } from '../db/migrations';
import {
  assertPlainDecimal,
  decimalToNumber,
  numberToPlainDecimal,
  sameNumericValue,
} from './decimal';
import type { SyncDatabase, SqlValue } from './db';
import type { JsonObject, JsonValue, SyncEntity } from './types';

type FieldKind = 'string' | 'nullable-string' | 'decimal' | 'nullable-decimal' | 'flag' | 'timestamp' | 'nullable-timestamp' | 'integer';

type Field = {
  column: string;
  wire: string;
  kind: FieldKind;
  /** Currency-like fields are normalized to uppercase ISO codes. */
  currency?: boolean;
  optional?: boolean;
  /** Allows an empty string (settings may legitimately store `''`). */
  allowEmpty?: boolean;
};

type EntityMapping = {
  table: string;
  keyColumns: string[];
  fields: Field[];
  /** Columns written in addition to the wire data when applying a record. */
  extraColumns?: string[];
};

const name: Field = { column: 'name', wire: 'name', kind: 'string' };
const icon: Field = { column: 'icon', wire: 'icon', kind: 'nullable-string' };
const sortOrder: Field = { column: 'sort_order', wire: 'sort_order', kind: 'integer' };

export const ENTITY_MAPPINGS: Record<SyncEntity, EntityMapping> = {
  spheres: {
    table: 'spheres',
    keyColumns: ['id'],
    extraColumns: ['user_id'],
    fields: [
      name,
      icon,
      { column: 'monthly_limit', wire: 'monthly_limit', kind: 'nullable-decimal' },
      { column: 'daily_limit', wire: 'daily_limit', kind: 'nullable-decimal' },
      { column: 'is_default', wire: 'is_default', kind: 'flag' },
      sortOrder,
    ],
  },
  categories: {
    table: 'categories',
    keyColumns: ['id'],
    extraColumns: ['user_id'],
    fields: [
      name,
      icon,
      { column: 'is_default', wire: 'is_default', kind: 'flag' },
      sortOrder,
      { column: 'kind', wire: 'kind', kind: 'string' },
      { column: 'sphere_id', wire: 'sphere_id', kind: 'nullable-string' },
    ],
  },
  trips: {
    table: 'trips',
    keyColumns: ['id'],
    extraColumns: ['user_id'],
    fields: [
      name,
      { column: 'base_currency', wire: 'base_currency', kind: 'string', currency: true },
      { column: 'budget', wire: 'budget', kind: 'nullable-decimal' },
      { column: 'start_date', wire: 'start_date', kind: 'nullable-timestamp' },
      { column: 'end_date', wire: 'end_date', kind: 'nullable-timestamp' },
      { column: 'created_at', wire: 'created_at', kind: 'timestamp' },
    ],
  },
  transactions: {
    table: 'transactions',
    keyColumns: ['id'],
    extraColumns: ['user_id'],
    fields: [
      { column: 'type', wire: 'type', kind: 'string' },
      { column: 'payment_method', wire: 'payment_method', kind: 'nullable-string', optional: true },
      { column: 'amount', wire: 'amount', kind: 'decimal' },
      { column: 'currency', wire: 'currency', kind: 'string', currency: true },
      { column: 'amount_home', wire: 'amount_home', kind: 'nullable-decimal' },
      { column: 'rate_home', wire: 'rate_home', kind: 'nullable-decimal' },
      { column: 'amount_base', wire: 'amount_base', kind: 'nullable-decimal' },
      { column: 'rate_used', wire: 'rate_used', kind: 'nullable-decimal' },
      { column: 'category_id', wire: 'category_id', kind: 'string' },
      { column: 'sphere_id', wire: 'sphere_id', kind: 'nullable-string' },
      { column: 'trip_id', wire: 'trip_id', kind: 'nullable-string' },
      { column: 'note', wire: 'note', kind: 'nullable-string' },
      { column: 'one_time', wire: 'one_time', kind: 'flag' },
      { column: 'spent_at', wire: 'spent_at', kind: 'timestamp' },
      { column: 'created_at', wire: 'created_at', kind: 'timestamp' },
    ],
  },
  templates: {
    table: 'templates',
    keyColumns: ['id'],
    extraColumns: ['user_id'],
    fields: [
      name,
      { column: 'amount', wire: 'amount', kind: 'nullable-decimal' },
      { column: 'currency', wire: 'currency', kind: 'nullable-string', currency: true },
      { column: 'category_id', wire: 'category_id', kind: 'string' },
      { column: 'note', wire: 'note', kind: 'nullable-string' },
      sortOrder,
    ],
  },
  rates: {
    table: 'rates',
    keyColumns: ['base', 'currency'],
    fields: [
      { column: 'rate', wire: 'rate', kind: 'decimal' },
      { column: 'updated_at', wire: 'updated_at', kind: 'timestamp' },
      { column: 'manual', wire: 'manual', kind: 'flag' },
    ],
  },
  funds: {
    table: 'funds',
    keyColumns: ['id'],
    extraColumns: ['user_id'],
    fields: [
      name,
      { column: 'currency', wire: 'currency', kind: 'string', currency: true },
      { column: 'budget', wire: 'budget', kind: 'nullable-decimal' },
      { column: 'goal', wire: 'goal', kind: 'nullable-decimal' },
      { column: 'target_date', wire: 'target_date', kind: 'nullable-timestamp' },
      { column: 'is_archived', wire: 'is_archived', kind: 'flag', optional: true },
      { column: 'created_at', wire: 'created_at', kind: 'timestamp' },
    ],
  },
  fund_entries: {
    table: 'fund_entries',
    keyColumns: ['id'],
    extraColumns: ['user_id'],
    fields: [
      { column: 'fund_id', wire: 'fund_id', kind: 'string' },
      { column: 'type', wire: 'type', kind: 'string' },
      { column: 'amount', wire: 'amount', kind: 'decimal' },
      { column: 'source', wire: 'source', kind: 'nullable-string' },
      { column: 'personal_amount', wire: 'personal_amount', kind: 'nullable-decimal', optional: true },
      { column: 'is_return', wire: 'is_return', kind: 'flag', optional: true },
      { column: 'rate_home', wire: 'rate_home', kind: 'nullable-decimal', optional: true },
      { column: 'home_currency', wire: 'home_currency', kind: 'nullable-string', currency: true, optional: true },
      { column: 'note', wire: 'note', kind: 'nullable-string' },
      { column: 'spent_at', wire: 'spent_at', kind: 'timestamp' },
      { column: 'created_at', wire: 'created_at', kind: 'timestamp' },
    ],
  },
  settings: {
    table: 'settings',
    keyColumns: ['key'],
    fields: [{ column: 'value', wire: 'value', kind: 'string', allowEmpty: true }],
  },
};

const ID_ENTITIES: SyncEntity[] = [
  'spheres',
  'categories',
  'trips',
  'transactions',
  'templates',
  'funds',
  'fund_entries',
];

export function isIdEntity(entity: SyncEntity): boolean {
  return ID_ENTITIES.includes(entity);
}

export function keyParts(entity: SyncEntity, key: string): string[] {
  if (entity === 'rates') {
    const parts = key.split(':');
    if (parts.length !== 2) throw new Error(`Invalid rates key: ${key}`);
    const [base, currency] = parts as [string, string];
    if (!/^[A-Z]{3}$/.test(base) || !/^[A-Z]{3}$/.test(currency)) {
      throw new Error(`Invalid rates key: ${key}`);
    }
    return [base, currency];
  }
  if (key.length === 0 || key.length > 255 || key.includes('\0')) {
    throw new Error(`Invalid key for ${entity}`);
  }
  return [key];
}

export function keyFromRow(entity: SyncEntity, row: Record<string, unknown>): string {
  if (entity === 'rates') return `${String(row.base)}:${String(row.currency)}`;
  if (entity === 'settings') return String(row.key);
  return String(row.id);
}

function rowKeyWhere(entity: SyncEntity): string {
  return ENTITY_MAPPINGS[entity].keyColumns.map((column) => `${column} = ?`).join(' AND ');
}

export async function readEntityRow(
  db: SyncDatabase,
  entity: SyncEntity,
  key: string
): Promise<Record<string, unknown> | null> {
  const mapping = ENTITY_MAPPINGS[entity];
  return db.getFirstAsync<Record<string, unknown>>(
    `SELECT * FROM ${mapping.table} WHERE ${rowKeyWhere(entity)}`,
    keyParts(entity, key)
  );
}

function assertSafeTimestamp(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
    throw new Error(`${label} must be a safe non-negative epoch millisecond integer`);
  }
  return value;
}

function assertCurrency(value: string): string {
  const normalized = value.toUpperCase();
  if (!/^[A-Z]{3}$/.test(normalized)) throw new Error('Currency must be an ISO 4217 code');
  return normalized;
}

function shadowValue(shadow: JsonObject | null, field: Field): JsonValue | undefined {
  if (!shadow) return undefined;
  return shadow[field.wire];
}

/**
 * Builds the put payload from the current local row. For decimal fields whose
 * local REAL value is numerically identical to the last confirmed server
 * string, the original string is reused so a note-only edit never rounds a
 * high-precision server amount. Changed numeric fields are serialized from the
 * local double.
 */
export function rowToWireData(
  entity: SyncEntity,
  row: Record<string, unknown>,
  shadow: JsonObject | null
): JsonObject {
  const mapping = ENTITY_MAPPINGS[entity];
  const data: JsonObject = {};
  for (const field of mapping.fields) {
    const local = row[field.column];
    if (field.optional && field.kind === 'flag' && local != null && local !== 0 && local !== 1) {
      throw new Error(`${entity}.${field.wire} must be 0 or 1`);
    }
    if (field.optional && (local == null || (field.kind === 'flag' && local === 0))) continue;
    switch (field.kind) {
      case 'string': {
        if (local === null || local === undefined) throw new Error(`${entity}.${field.wire} is required`);
        const value = String(local);
        data[field.wire] = field.currency ? assertCurrency(value) : value;
        break;
      }
      case 'nullable-string': {
        if (local === null || local === undefined) {
          data[field.wire] = null;
        } else {
          const value = String(local);
          data[field.wire] = field.currency ? assertCurrency(value) : value;
        }
        break;
      }
      case 'decimal': {
        if (local === null || local === undefined) throw new Error(`${entity}.${field.wire} is required`);
        const previous = shadowValue(shadow, field);
        if (typeof previous === 'string' && typeof local === 'number' && sameNumericValue(local, previous)) {
          data[field.wire] = previous;
        } else if (typeof local === 'number') {
          data[field.wire] = numberToPlainDecimal(local);
        } else {
          throw new Error(`${entity}.${field.wire} must be numeric`);
        }
        break;
      }
      case 'nullable-decimal': {
        if (local === null || local === undefined) {
          data[field.wire] = null;
        } else {
          const previous = shadowValue(shadow, field);
          if (typeof previous === 'string' && typeof local === 'number' && sameNumericValue(local, previous)) {
            data[field.wire] = previous;
          } else if (typeof local === 'number') {
            data[field.wire] = numberToPlainDecimal(local);
          } else {
            throw new Error(`${entity}.${field.wire} must be numeric or null`);
          }
        }
        break;
      }
      case 'flag':
        data[field.wire] = Number(local) === 1;
        break;
      case 'integer': {
        const value = Number(local);
        if (!Number.isInteger(value)) throw new Error(`${entity}.${field.wire} must be an integer`);
        data[field.wire] = value;
        break;
      }
      case 'timestamp':
        data[field.wire] = assertSafeTimestamp(Number(local), `${entity}.${field.wire}`);
        break;
      case 'nullable-timestamp':
        data[field.wire] =
          local === null || local === undefined
            ? null
            : assertSafeTimestamp(Number(local), `${entity}.${field.wire}`);
        break;
    }
  }
  return data;
}

function wireFieldValue(field: Field, data: JsonObject): SqlValue {
  const value = data[field.wire];
  if (field.optional && value === undefined) return field.kind === 'flag' ? 0 : null;
  switch (field.kind) {
    case 'string':
      if (typeof value !== 'string' || (value.length === 0 && !field.allowEmpty)) {
        throw new Error(`Invalid ${field.wire}`);
      }
      return field.currency ? assertCurrency(value) : value;
    case 'nullable-string':
      if (value === null) return null;
      if (typeof value !== 'string') throw new Error(`Invalid ${field.wire}`);
      return field.currency ? assertCurrency(value) : value;
    case 'decimal':
      if (typeof value !== 'string') throw new Error(`Invalid ${field.wire}`);
      return decimalToNumber(assertPlainDecimal(value, field.wire));
    case 'nullable-decimal':
      if (value === null) return null;
      if (typeof value !== 'string') throw new Error(`Invalid ${field.wire}`);
      return decimalToNumber(assertPlainDecimal(value, field.wire));
    case 'flag':
      if (value === true || value === 1) return 1;
      if (value === false || value === 0) return 0;
      throw new Error(`Invalid ${field.wire}`);
    case 'integer':
      if (typeof value !== 'number' || !Number.isInteger(value)) throw new Error(`Invalid ${field.wire}`);
      return value;
    case 'timestamp':
      if (typeof value !== 'number') throw new Error(`Invalid ${field.wire}`);
      return assertSafeTimestamp(value, field.wire);
    case 'nullable-timestamp':
      if (value === null) return null;
      if (typeof value !== 'number') throw new Error(`Invalid ${field.wire}`);
      return assertSafeTimestamp(value, field.wire);
  }
}

/**
 * Upserts a remote record into the local business table. The caller must hold
 * the serialized write lock and have the capture guard installed.
 */
export async function applyEntityPut(
  db: SyncDatabase,
  entity: SyncEntity,
  key: string,
  data: JsonObject
): Promise<void> {
  const mapping = ENTITY_MAPPINGS[entity];
  const keyValues = keyParts(entity, key);
  const columns = [...mapping.keyColumns, ...(mapping.extraColumns ?? []), ...mapping.fields.map((f) => f.column)];
  const values: SqlValue[] = [...keyValues];
  if (mapping.extraColumns?.includes('user_id')) values.push(LOCAL_USER_ID);
  for (const field of mapping.fields) values.push(wireFieldValue(field, data));

  const placeholders = columns.map(() => '?').join(', ');
  const updateColumns = mapping.fields.map((f) => f.column);
  const conflictTarget = mapping.keyColumns.join(', ');
  const updates = updateColumns.map((column) => `${column} = excluded.${column}`).join(', ');
  await db.runAsync(
    `INSERT INTO ${mapping.table} (${columns.join(', ')})
     VALUES (${placeholders})
     ON CONFLICT(${conflictTarget}) DO UPDATE SET ${updates}`,
    values
  );
}

export async function applyEntityDelete(
  db: SyncDatabase,
  entity: SyncEntity,
  key: string
): Promise<void> {
  const mapping = ENTITY_MAPPINGS[entity];
  await db.runAsync(
    `DELETE FROM ${mapping.table} WHERE ${rowKeyWhere(entity)}`,
    keyParts(entity, key)
  );
}
