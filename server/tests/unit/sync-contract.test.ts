import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { z } from 'zod';
import {
  canonicalJson,
  normalizeOperation,
  parseBigIntDecimal,
  parseRateKey,
  rawOperationSchema,
  SyncValidationError,
} from '../../src/sync/entities.js';
import { operationFingerprint } from '../../src/sync/fingerprint.js';

const sphereData = {
  name: 'Travel',
  icon: 'airplane-outline',
  monthly_limit: null,
  daily_limit: '2000',
  is_default: true,
  sort_order: 0,
};

function raw(overrides: Record<string, unknown>) {
  return rawOperationSchema.parse({
    operationId: 'op-1',
    entity: 'spheres',
    key: 'sphere_travel',
    kind: 'put',
    baseVersion: '0',
    data: sphereData,
    ...overrides,
  });
}

const transactionData = {
  type: 'expense',
  amount: '12345678901234567890.123456789',
  currency: 'RUB',
  amount_home: '1.2300',
  rate_home: null,
  amount_base: null,
  rate_used: null,
  category_id: 'default_food',
  sphere_id: null,
  trip_id: null,
  note: 'lunch',
  one_time: false,
  spent_at: 1_700_000_000_000,
  created_at: 1_700_000_000_000,
};

describe('sync wire contract', () => {
  it('accepts legacy funds and optional strict boolean archive flags', () => {
    const data = { name: 'F', currency: 'RUB', budget: null, goal: '1000', target_date: null, created_at: 1700000000000 };
    const normalizeFund = (patch: Record<string, unknown>) => normalizeOperation(raw({
      entity: 'funds', key: 'f', data: { ...data, ...patch },
    }));
    for (const patch of [{}, { is_archived: true }, { is_archived: false }]) {
      const op = normalizeFund(patch);
      assert.ok(op.kind === 'put' && op.entity === 'funds');
      assert.deepEqual(op.data, { ...data, ...patch });
    }
    for (const is_archived of [1, 0, 'true', null]) {
      assert.throws(() => normalizeFund({ is_archived }), z.ZodError);
    }
    assert.throws(() => normalizeFund({ archived: true }), z.ZodError);
  });

  it('rejects client ownership fields and unknown keys in strict entity data', () => {
    for (const forged of [
      { ...sphereData, owner_id: 'user_b' },
      { ...sphereData, user_id: 'user_b' },
      { ...sphereData, id: 'other_id' },
      { ...sphereData, unexpected: true },
    ]) {
      assert.throws(() => normalizeOperation(raw({ data: forged })), z.ZodError);
    }

    assert.throws(
      () => rawOperationSchema.parse({ ...raw({}), ownerId: 'user_b' }),
      z.ZodError
    );
  });

  it('allows only real account settings from the allowlist', () => {
    const valid = normalizeOperation(
      raw({
        entity: 'settings',
        key: 'language',
        data: { value: 'en' },
      })
    );
    assert.equal(valid.kind, 'put');
    if (valid.kind === 'put' && valid.entity === 'settings') {
      assert.equal(valid.data.value, 'en');
    }

    assert.throws(
      () => normalizeOperation(raw({ entity: 'settings', key: 'session_token', data: { value: 'x' } })),
      SyncValidationError
    );
    assert.throws(
      () => normalizeOperation(raw({ entity: 'settings', key: 'language', data: { value: 'fr' } })),
      z.ZodError
    );
    assert.throws(
      () => normalizeOperation(raw({ entity: 'settings', key: 'theme', data: { value: 'neon' } })),
      z.ZodError
    );

    // The app clears these selections by storing an empty string.
    for (const key of ['active_trip_id', 'last_sphere', 'last_category']) {
      const cleared = normalizeOperation(
        raw({ entity: 'settings', key, data: { value: '' } })
      );
      assert.equal(cleared.kind, 'put');
    }
  });

  it('uses a collision-safe composite key for rates', () => {
    assert.deepEqual(parseRateKey('USD:EUR'), { base: 'USD', currency: 'EUR' });
    for (const key of ['USD|EUR', 'US:EUR', 'USD:EUR:GBP', 'usd:EUR', 'USD:']) {
      assert.throws(() => parseRateKey(key), SyncValidationError, key);
    }
  });

  it('accepts bounded exact decimal strings and rejects float coercion', () => {
    const normalized = normalizeOperation(
      raw({
        entity: 'transactions',
        key: 'tx_1',
        data: transactionData,
      })
    );
    assert.equal(normalized.kind, 'put');
    if (normalized.kind === 'put' && normalized.entity === 'transactions') {
      assert.equal(normalized.data.amount, '12345678901234567890.123456789');
      assert.equal(normalized.data.amount_home, '1.2300');
    }

    // The server accepts arbitrarily precise plain decimals up to 30 integer
    // and 324 fractional digits, so a valid JS rate with >18 fraction digits
    // round-trips instead of being rejected.
    for (const amount of [
      '0.0000012345678901234567',
      '0.1234567890123456789012345678901234',
    ]) {
      const op = normalizeOperation(
        raw({ entity: 'transactions', key: 'tx_precise', data: { ...transactionData, amount } })
      );
      assert.equal(op.kind, 'put');
      if (op.kind === 'put' && op.entity === 'transactions') assert.equal(op.data.amount, amount);
    }

    const maxFraction = `0.${'1'.repeat(324)}`;
    const maxOp = normalizeOperation(
      raw({ entity: 'transactions', key: 'tx_max', data: { ...transactionData, amount: maxFraction } })
    );
    assert.equal(maxOp.kind, 'put');

    for (const amount of [
      1,
      '1e3',
      '01.00',
      '.5',
      '1.',
      `0.${'1'.repeat(325)}`,
      `1${'0'.repeat(30)}`,
      `${'1'.repeat(360)}`,
    ]) {
      assert.throws(
        () =>
          normalizeOperation(
            raw({
              entity: 'transactions',
              key: 'tx_1',
              data: { ...transactionData, amount },
            })
          ),
        z.ZodError,
        String(amount)
      );
    }
  });

  it('rejects unsafe or fractional epoch timestamps', () => {
    for (const spentAt of [Number.MAX_SAFE_INTEGER + 1, 1.5, -1, '1700000000000']) {
      assert.throws(
        () =>
          normalizeOperation(
            raw({
              entity: 'transactions',
              key: 'tx_1',
              data: { ...transactionData, spent_at: spentAt },
            })
          ),
        z.ZodError,
        String(spentAt)
      );
    }
  });

  it('normalizes legacy 0/1 flags to booleans', () => {
    const normalized = normalizeOperation(
      raw({
        entity: 'spheres',
        data: { ...sphereData, is_default: 1 },
      })
    );
    assert.equal(normalized.kind, 'put');
    if (normalized.kind === 'put' && normalized.entity === 'spheres') {
      assert.equal(normalized.data.is_default, true);
    }
  });

  it('parses int64 decimal strings without unsafe Number coercion', () => {
    assert.equal(parseBigIntDecimal('0'), 0n);
    assert.equal(parseBigIntDecimal('9223372036854775807'), 9_223_372_036_854_775_807n);
    for (const value of ['9223372036854775808', '-1', '01', '1.0', '1e3', '']) {
      assert.throws(() => parseBigIntDecimal(value), SyncValidationError, value);
    }
  });

  it('fingerprints the semantic payload independently of JSON key order', () => {
    assert.equal(
      canonicalJson({ b: 1, a: { d: 2, c: [3, 4] } }),
      '{"a":{"c":[3,4],"d":2},"b":1}'
    );

    const first = normalizeOperation(
      raw({ entity: 'transactions', key: 'tx_1', data: transactionData })
    );
    const reordered = normalizeOperation(
      raw({
        entity: 'transactions',
        key: 'tx_1',
        data: {
          created_at: transactionData.created_at,
          spent_at: transactionData.spent_at,
          one_time: transactionData.one_time,
          note: transactionData.note,
          trip_id: transactionData.trip_id,
          sphere_id: transactionData.sphere_id,
          category_id: transactionData.category_id,
          rate_used: transactionData.rate_used,
          amount_base: transactionData.amount_base,
          rate_home: transactionData.rate_home,
          amount_home: transactionData.amount_home,
          currency: transactionData.currency,
          amount: transactionData.amount,
          type: transactionData.type,
        },
      })
    );
    assert.equal(operationFingerprint(first), operationFingerprint(reordered));

    const changed = normalizeOperation(
      raw({
        entity: 'transactions',
        key: 'tx_1',
        data: { ...transactionData, amount: '2.00' },
      })
    );
    assert.notEqual(operationFingerprint(first), operationFingerprint(changed));
  });
});

describe('fund entry optional accounting fields', () => {
  const legacy = { fund_id: 'fund', type: 'expense', amount: '100', source: null,
    note: null, spent_at: 1700000000000, created_at: 1700000000000 };
  const operation = (data: unknown) => normalizeOperation(raw({ entity: 'fund_entries', data }));

  it('keeps legacy normalization and idempotency fingerprints unchanged', () => {
    const normalized = operation(legacy);
    assert.deepEqual(normalized.data, legacy);
    assert.equal(operationFingerprint(normalized), operationFingerprint({ ...normalized, data: legacy } as typeof normalized));
    assert.deepEqual(operation({ ...legacy, personal_amount: '0', rate_home: '1.25', home_currency: 'RUB' }).data,
      { ...legacy, personal_amount: '0', rate_home: '1.25', home_currency: 'RUB' });
    assert.equal(operation({ ...legacy, source: 'me', is_return: true }).kind, 'put');
  });

  it('strictly validates exact decimal bounds and malformed combinations', () => {
    for (const patch of [{ personal_amount: '-1' }, { personal_amount: '100.00000000000000001' },
      { type: 'deposit', personal_amount: '0' }, { is_return: true }, { is_return: 1 },
      { source: 'me', is_return: true, personal_amount: '0' }, { home_currency: 'RUB' },
      { rate_home: '2' }, { rate_home: '0', home_currency: 'RUB' },
      { rate_home: '1', home_currency: 'rub' }, { rate_home: 1, home_currency: 'RUB' },
      { personal_amount: 0 }, { is_return: null }, { personal_amount: 'bad' },
      { rate_home: 'bad', home_currency: 'RUB' }, { amount: 'bad', personal_amount: '1' }]) {
      assert.throws(() => operation({ ...legacy, ...patch }), z.ZodError);
    }
  });
});

describe('transaction optional payment method', () => {
  const operation = (data: unknown) => normalizeOperation(raw({ entity: 'transactions', data }));

  it('preserves legacy payloads and fingerprints, and accepts only card/cash/null for expenses', () => {
    const normalized = operation(transactionData);
    assert.deepEqual(normalized.data, transactionData);
    assert.equal(operationFingerprint(normalized), operationFingerprint({ ...normalized, data: transactionData } as typeof normalized));
    for (const payment_method of [null, 'card', 'cash']) {
      const data = { ...transactionData, payment_method };
      assert.deepEqual(operation(data).data, data);
    }
    assert.deepEqual(operation({ ...transactionData, type: 'income' }).data, { ...transactionData, type: 'income' });
    assert.equal(operation({ ...transactionData, type: 'income', payment_method: null }).kind, 'put');
  });

  it('rejects unknown methods and income methods through the strict schema', () => {
    for (const patch of [{ payment_method: 'Card' }, { payment_method: '' }, { payment_method: 'wire' },
      { payment_method: true }, { payment_method: 0 }, { type: 'income', payment_method: 'cash' }]) {
      assert.throws(() => operation({ ...transactionData, ...patch }), z.ZodError);
    }
    assert.notEqual(operationFingerprint(operation(transactionData)),
      operationFingerprint(operation({ ...transactionData, payment_method: 'card' })));
  });
});
