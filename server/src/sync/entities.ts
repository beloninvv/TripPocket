import { z } from 'zod';

/**
 * Wire contract for the sync protocol.
 *
 * The operation key identifies the row:
 *   * id-keyed entities use the application id as `key`;
 *   * `rates` use the collision-free composite key `BASE:CURRENCY`, where both
 *     parts are exactly three uppercase letters;
 *   * `settings` use the setting key from the allowlist below.
 *
 * `data` never contains `id`, `owner_id`, `user_id` or any other ownership
 * field. Ownership always comes from the authenticated server session.
 */
export const SYNC_ENTITIES = [
  'spheres',
  'categories',
  'trips',
  'transactions',
  'templates',
  'rates',
  'funds',
  'fund_entries',
  'settings',
] as const;

export type SyncEntity = (typeof SYNC_ENTITIES)[number];

/**
 * Real account/UI settings that exist in settingsRepo. Authentication
 * credentials, sync cursors, queues and any internal state are deliberately
 * absent and therefore rejected by the strict schema.
 */
export const SETTINGS_KEYS = [
  'language',
  'base_currency',
  'active_trip_id',
  'last_currency',
  'last_sphere',
  'last_category',
  'last_in_trip',
  'theme',
] as const;

export type SettingKey = (typeof SETTINGS_KEYS)[number];

const MAX_INT64 = 9_223_372_036_854_775_807n;
const BIGINT_TEXT = /^(0|[1-9]\d{0,18})$/;
const DECIMAL_TEXT = /^-?(?:0|[1-9]\d{0,29})(?:\.\d{1,324})?$/;

const noControlChars = (value: string): boolean => !/[\u0000-\u001f\u007f]/.test(value);
const noNul = (value: string): boolean => !value.includes('\u0000');

const idString = z
  .string()
  .min(1)
  .max(255)
  .refine(noControlChars, 'must not contain control characters');
const nullableIdString = idString.nullable();
const nameString = z
  .string()
  .min(1)
  .max(200)
  .refine(noControlChars, 'must not contain control characters');
const iconString = z
  .string()
  .max(100)
  .refine(noControlChars, 'must not contain control characters')
  .nullable();
const noteString = z.string().max(4_000).refine(noNul, 'must not contain NUL').nullable();
const currencyString = z.string().regex(/^[A-Z]{3}$/, 'must be an uppercase ISO 4217 code');
const decimalString = z
  .string()
  .min(1)
  .max(360)
  .refine((value) => DECIMAL_TEXT.test(value), 'must be a bounded plain decimal string');
const bigintString = z
  .string()
  .min(1)
  .max(19)
  .refine((value) => BIGINT_TEXT.test(value) && BigInt(value) <= MAX_INT64, 'must be a non-negative int64 decimal string');
const flag = z
  .union([z.boolean(), z.literal(0), z.literal(1)])
  .transform((value) => value === true || value === 1);
const timestamp = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER)
  .refine(Number.isSafeInteger, 'must be a safe integer epoch timestamp');
const nullableTimestamp = timestamp.nullable();
const sortOrder = z.number().int().min(-2_147_483_648).max(2_147_483_647);

const spheresSchema = z
  .object({
    name: nameString,
    icon: iconString,
    monthly_limit: decimalString.nullable(),
    daily_limit: decimalString.nullable(),
    is_default: flag,
    sort_order: sortOrder,
  })
  .strict();

const categoriesSchema = z
  .object({
    name: nameString,
    icon: iconString,
    is_default: flag,
    sort_order: sortOrder,
    kind: z.enum(['expense', 'income']),
    sphere_id: nullableIdString,
  })
  .strict();

const tripsSchema = z
  .object({
    name: nameString,
    base_currency: currencyString,
    budget: decimalString.nullable(),
    start_date: nullableTimestamp,
    end_date: nullableTimestamp,
    created_at: timestamp,
  })
  .strict();

const transactionsSchema = z
  .object({
    type: z.enum(['expense', 'income']),
    payment_method: z.enum(['card', 'cash']).nullable().optional(),
    amount: decimalString,
    currency: currencyString,
    amount_home: decimalString.nullable(),
    rate_home: decimalString.nullable(),
    amount_base: decimalString.nullable(),
    rate_used: decimalString.nullable(),
    category_id: idString,
    sphere_id: nullableIdString,
    trip_id: nullableIdString,
    note: noteString,
    one_time: flag,
    spent_at: timestamp,
    created_at: timestamp,
  })
  .strict()
  .refine((data) => data.payment_method == null || data.type === 'expense', {
    message: 'Only expenses can have a payment method',
    path: ['payment_method'],
  });

const templatesSchema = z
  .object({
    name: nameString,
    amount: decimalString.nullable(),
    currency: currencyString.nullable(),
    category_id: idString,
    note: noteString,
    sort_order: sortOrder,
  })
  .strict();

const ratesSchema = z
  .object({
    rate: decimalString,
    updated_at: timestamp,
    manual: flag,
  })
  .strict();

const fundsSchema = z
  .object({
    name: nameString,
    currency: currencyString,
    budget: decimalString.nullable(),
    goal: decimalString.nullable(),
    target_date: nullableTimestamp,
    is_archived: z.boolean().optional(),
    created_at: timestamp,
  })
  .strict();

/** Exact comparison without losing fractional precision to SQLite/JS doubles. */
function comparePlainDecimals(a: string, b: string): number {
  const scale = Math.max(a.split('.')[1]?.length ?? 0, b.split('.')[1]?.length ?? 0);
  const scaled = (value: string): bigint => {
    const [integer, fraction = ''] = value.split('.');
    const negative = integer!.startsWith('-');
    const digits = integer!.replace('-', '') + fraction.padEnd(scale, '0');
    return BigInt((negative ? '-' : '') + digits);
  };
  const left = scaled(a);
  const right = scaled(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

const fundEntriesSchema = z
  .object({
    fund_id: idString,
    type: z.enum(['deposit', 'expense']),
    amount: decimalString,
    source: z.enum(['me', 'my_parents', 'partner_parents']).nullable(),
    personal_amount: decimalString.nullable().optional(),
    is_return: z.boolean().optional(),
    rate_home: decimalString.nullable().optional(),
    home_currency: currencyString.nullable().optional(),
    note: noteString,
    spent_at: timestamp,
    created_at: timestamp,
  })
  .strict()
  .superRefine((data, ctx) => {
    const invalid = (message: string) => ctx.addIssue({ code: 'custom', message });
    // String refinements can fail while object refinements still run.
    for (const value of [data.amount, data.personal_amount, data.rate_home]) {
      if (value != null && !decimalString.safeParse(value).success) return;
    }
    if (data.personal_amount != null && (data.type !== 'expense' ||
        comparePlainDecimals(data.personal_amount, '0') < 0 || comparePlainDecimals(data.personal_amount, data.amount) > 0)) invalid('Invalid fund personal amount');
    if (data.is_return === true && (data.type !== 'expense' || data.source !== 'me' || data.personal_amount != null)) invalid('Invalid fund return');
    if ((data.rate_home != null) !== (data.home_currency != null)) invalid('Incomplete fund home conversion');
    if (data.rate_home != null && comparePlainDecimals(data.rate_home, '0') <= 0) invalid('Invalid fund home rate');
  });

const settingsSchema = z
  .object({
    value: z.string().max(4_096).refine(noNul, 'must not contain NUL'),
  })
  .strict();

export type SpheresData = z.infer<typeof spheresSchema>;
export type CategoriesData = z.infer<typeof categoriesSchema>;
export type TripsData = z.infer<typeof tripsSchema>;
export type TransactionsData = z.infer<typeof transactionsSchema>;
export type TemplatesData = z.infer<typeof templatesSchema>;
export type RatesData = z.infer<typeof ratesSchema>;
export type FundsData = z.infer<typeof fundsSchema>;
export type FundEntriesData = z.infer<typeof fundEntriesSchema>;
export type SettingsData = z.infer<typeof settingsSchema>;

export type EntityDataMap = {
  spheres: SpheresData;
  categories: CategoriesData;
  trips: TripsData;
  transactions: TransactionsData;
  templates: TemplatesData;
  rates: RatesData;
  funds: FundsData;
  fund_entries: FundEntriesData;
  settings: SettingsData;
};

export const entityDataSchemas = {
  spheres: spheresSchema,
  categories: categoriesSchema,
  trips: tripsSchema,
  transactions: transactionsSchema,
  templates: templatesSchema,
  rates: ratesSchema,
  funds: fundsSchema,
  fund_entries: fundEntriesSchema,
  settings: settingsSchema,
} satisfies Record<SyncEntity, z.ZodTypeAny>;

export type RateKey = { base: string; currency: string };

export class SyncValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncValidationError';
  }
}

/** Parses a non-negative int64 encoded as a decimal string. */
export function parseBigIntDecimal(value: string): bigint {
  if (!BIGINT_TEXT.test(value)) {
    throw new SyncValidationError('Expected a non-negative int64 decimal string');
  }
  const parsed = BigInt(value);
  if (parsed > MAX_INT64) {
    throw new SyncValidationError('Expected a non-negative int64 decimal string');
  }
  return parsed;
}

/** Parses and validates the composite rates key. */
export function parseRateKey(key: string): RateKey {
  const parts = key.split(':');
  if (parts.length !== 2) throw new SyncValidationError('Rates key must be BASE:CURRENCY');
  const [base, currency] = parts;
  if (!base || !currency || !/^[A-Z]{3}$/.test(base) || !/^[A-Z]{3}$/.test(currency)) {
    throw new SyncValidationError('Rates key must be BASE:CURRENCY with ISO 4217 codes');
  }
  return { base, currency };
}

function validateSettingValue(key: SettingKey, value: string): void {
  switch (key) {
    case 'language':
      z.enum(['ru', 'en']).parse(value);
      return;
    case 'theme':
      z.enum(['system', 'light', 'dark']).parse(value);
      return;
    case 'base_currency':
    case 'last_currency':
      currencyString.parse(value);
      return;
    case 'last_in_trip':
      z.enum(['0', '1']).parse(value);
      return;
    case 'active_trip_id':
    case 'last_sphere':
    case 'last_category':
      // The app stores an empty string when the selection is cleared.
      if (value !== '') idString.parse(value);
      return;
  }
}

export function validateEntityKey(entity: SyncEntity, key: string): void {
  if (!noNul(key)) throw new SyncValidationError('Key must not contain NUL');
  if (entity === 'rates') {
    parseRateKey(key);
    return;
  }
  if (entity === 'settings') {
    if (!(SETTINGS_KEYS as readonly string[]).includes(key)) {
      throw new SyncValidationError('Setting key is not on the sync allowlist');
    }
    return;
  }
  idString.parse(key);
}

export const rawOperationSchema = z
  .object({
    operationId: z
      .string()
      .min(1)
      .max(128)
      .refine(noControlChars, 'must not contain control characters'),
    entity: z.enum(SYNC_ENTITIES),
    key: z.string().min(1).max(255).refine(noNul, 'must not contain NUL'),
    kind: z.enum(['put', 'delete']),
    baseVersion: bigintString,
    data: z.unknown().optional(),
  })
  .strict();

export type RawOperation = z.infer<typeof rawOperationSchema>;

type PutOperation<E extends SyncEntity> = {
  operationId: string;
  entity: E;
  key: string;
  kind: 'put';
  baseVersion: bigint;
  data: EntityDataMap[E];
};

type DeleteOperation<E extends SyncEntity> = {
  operationId: string;
  entity: E;
  key: string;
  kind: 'delete';
  baseVersion: bigint;
  data: null;
};

export type NormalizedOperation = {
  [E in SyncEntity]: PutOperation<E> | DeleteOperation<E>;
}[SyncEntity];

function baseFields(raw: RawOperation) {
  return {
    operationId: raw.operationId,
    entity: raw.entity,
    key: raw.key,
    baseVersion: parseBigIntDecimal(raw.baseVersion),
  };
}

function putData<E extends SyncEntity>(entity: E, raw: RawOperation): EntityDataMap[E] {
  if (raw.kind !== 'put') throw new SyncValidationError('Only put operations carry data');
  if (raw.data === undefined) throw new SyncValidationError('Put operation requires data');
  return entityDataSchemas[entity].parse(raw.data) as EntityDataMap[E];
}

function normalizePut<E extends SyncEntity>(entity: E, raw: RawOperation): PutOperation<E> {
  const data = putData(entity, raw);
  if (entity === 'settings') {
    validateSettingValue(
      raw.key as SettingKey,
      (data as SettingsData).value
    );
  }
  return { ...baseFields(raw), entity, kind: 'put', data } as PutOperation<E>;
}

function normalizeDelete<E extends SyncEntity>(entity: E, raw: RawOperation): DeleteOperation<E> {
  if (raw.kind !== 'delete') throw new SyncValidationError('Expected a delete operation');
  if (raw.data !== undefined) throw new SyncValidationError('Delete operation must omit data');
  return { ...baseFields(raw), entity, kind: 'delete', data: null };
}

/**
 * Validates one raw operation against its entity schema and returns a
 * normalized operation with booleans, decimal strings and int64 versions
 * already checked. Throws SyncValidationError for a 400 response.
 */
export function normalizeOperation(raw: RawOperation): NormalizedOperation {
  validateEntityKey(raw.entity, raw.key);

  switch (raw.entity) {
    case 'spheres':
      return raw.kind === 'put' ? normalizePut('spheres', raw) : normalizeDelete('spheres', raw);
    case 'categories':
      return raw.kind === 'put'
        ? normalizePut('categories', raw)
        : normalizeDelete('categories', raw);
    case 'trips':
      return raw.kind === 'put' ? normalizePut('trips', raw) : normalizeDelete('trips', raw);
    case 'transactions':
      return raw.kind === 'put'
        ? normalizePut('transactions', raw)
        : normalizeDelete('transactions', raw);
    case 'templates':
      return raw.kind === 'put'
        ? normalizePut('templates', raw)
        : normalizeDelete('templates', raw);
    case 'rates':
      return raw.kind === 'put' ? normalizePut('rates', raw) : normalizeDelete('rates', raw);
    case 'funds':
      return raw.kind === 'put' ? normalizePut('funds', raw) : normalizeDelete('funds', raw);
    case 'fund_entries':
      return raw.kind === 'put'
        ? normalizePut('fund_entries', raw)
        : normalizeDelete('fund_entries', raw);
    case 'settings':
      return raw.kind === 'put'
        ? normalizePut('settings', raw)
        : normalizeDelete('settings', raw);
  }
}

/** Deterministic canonical JSON used only for idempotency fingerprints. */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new SyncValidationError('Non-finite number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(',')}}`;
  }
  throw new SyncValidationError('Unsupported value in fingerprint');
}
