import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eraseUsage } from '../../src/metrics/service.js';
import { verifyStorage } from '../../src/sync/verify.js';
import { convertStorage } from '../../src/sync/convert.js';
import { assertStorageMode, StorageProtectionError } from '../../src/sync/protection.js';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { Pool, QueryResultRow } from 'pg';
import { buildApp } from '../../src/app.js';
import type { Mailer, OtpMessage } from '../../src/auth/mailer.js';
import { parseEnv } from '../../src/config/env.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createPool } from '../../src/db/pool.js';
import { withTenant } from '../../src/db/tenant.js';
import { assertDisposableTestDatabase } from '../helpers/test-database.js';

const migrationUrl = process.env.TEST_MIGRATION_DATABASE_URL;
const runtimeUrl = process.env.TEST_DATABASE_URL;

const skip =
  migrationUrl?.trim() || runtimeUrl?.trim()
    ? false
    : 'Set TEST_MIGRATION_DATABASE_URL and TEST_DATABASE_URL to run database integration tests';

class FakeMailer implements Mailer {
  messages: OtpMessage[] = [];

  async sendOtp(message: OtpMessage): Promise<void> {
    this.messages.push(message);
  }
}

type PushResult = {
  results: Array<{
    operationId: string;
    entity: string;
    key: string;
    kind: 'put' | 'delete';
    version: string;
    replayed: boolean;
  }>;
  cursor: string;
};

type PullResult = {
  changes: Array<{
    cursor: string;
    entity: string;
    key: string;
    kind: 'put' | 'delete';
    version: string;
    data: Record<string, unknown> | null;
  }>;
  nextCursor: string;
  hasMore: boolean;
};

type Operation = Record<string, unknown>;

function cookiesFrom(headers: Record<string, unknown>): string {
  const raw = headers['set-cookie'];
  const values = Array.isArray(raw) ? raw : raw !== undefined ? [raw] : [];
  return values.map((value) => String(value).split(';')[0]).join('; ');
}

function put(
  operationId: string,
  entity: string,
  key: string,
  baseVersion: string,
  data: Record<string, unknown>
): Operation {
  return { operationId, entity, key, kind: 'put', baseVersion, data };
}

function del(
  operationId: string,
  entity: string,
  key: string,
  baseVersion: string
): Operation {
  return { operationId, entity, key, kind: 'delete', baseVersion };
}

const sphere = (name: string, overrides: Record<string, unknown> = {}) => ({
  name,
  icon: null,
  monthly_limit: null,
  daily_limit: null,
  is_default: false,
  sort_order: 0,
  ...overrides,
});

const category = (name: string, overrides: Record<string, unknown> = {}) => ({
  name,
  icon: null,
  is_default: false,
  sort_order: 0,
  kind: 'expense',
  sphere_id: null,
  ...overrides,
});

const transaction = (categoryId: string, overrides: Record<string, unknown> = {}) => ({
  type: 'expense',
  amount: '10.00',
  currency: 'RUB',
  amount_home: '10.00',
  rate_home: '1.0',
  amount_base: null,
  rate_used: null,
  category_id: categoryId,
  sphere_id: null,
  trip_id: null,
  note: null,
  one_time: false,
  spent_at: 1_700_000_000_000,
  created_at: 1_700_000_000_000,
  ...overrides,
});

const TABLES = [
  'sync_protection',
  'sync_operations',
  'sync_journal',
  'sync_records',
  'sync_state',
  'otp_send_events',
  'otp_verify_events',
  'allowed_emails',
  '"session"',
  'account',
  'verification',
  '"rateLimit"',
  '"user"',
  'spheres',
  'categories',
  'trips',
  'transactions',
  'templates',
  'rates',
  'funds',
  'fund_entries',
  'settings',
].join(', ');

const fundData = {
  name: 'Japan', currency: 'RUB', budget: '500000', goal: '300000',
  target_date: null, created_at: 1_700_000_000_000,
};

describe('sync protocol integration', { skip }, () => {
  let admin: Pool;
  let runtime: Pool;
  let app: FastifyInstance;
  const mailer = new FakeMailer();
  let env: ReturnType<typeof parseEnv>;
  let ownerSequence = 0;
  // The sync routes require the client account assertion header. Tests map a
  // session cookie back to the owner the client file is bound to.
  const ownerByCookie = new Map<string, string>();

  before(async () => {
    const targets = assertDisposableTestDatabase(runtimeUrl, migrationUrl);

    await runMigrations({
      connectionString: targets.migrationUrl,
      sslMode: 'disable',
      sslCaPath: null,
    });

    admin = createPool({
      connectionString: targets.migrationUrl,
      sslMode: 'disable',
      sslCaPath: null,
      max: 4,
      connectionTimeoutMs: 5_000,
      statementTimeoutMs: 10_000,
      applicationName: 'trippocket-sync-integration-admin',
    });
    runtime = createPool({
      connectionString: targets.runtimeUrl,
      sslMode: 'disable',
      sslCaPath: null,
      max: 16,
      connectionTimeoutMs: 5_000,
      statementTimeoutMs: 15_000,
      applicationName: 'trippocket-sync-integration-runtime',
    });

    await admin.query(`TRUNCATE TABLE ${TABLES} RESTART IDENTITY CASCADE`);

    env = parseEnv({
      NODE_ENV: 'test',
      AUTH_TEST_MODE: 'true',
      PUBLIC_ORIGIN: 'http://localhost:8787',
      DATABASE_URL: runtimeUrl,
      BETTER_AUTH_SECRET: 'sync-integration-secret-with-enough-entropy-1234567890',
      OTP_MIN_RESPONSE_MS: '0',
      OTP_COOLDOWN_SECONDS: '0',
      // All fixture owners request and verify codes through the same loopback IP.
      OTP_HTTP_IP_LIMIT: '100',
      SYNC_HTTP_OWNER_LIMIT: '100000',
      SYNC_HTTP_GLOBAL_LIMIT: '100000',
      SYNC_HTTP_MAX_INFLIGHT_PER_OWNER: '32',
      SYNC_HTTP_MAX_INFLIGHT: '128',
      SYNC_HTTP_MAX_TRACKED_OWNERS: '1024',
    });

    const built = await buildApp({ env, pool: runtime, mailer, turnstile: null });
    app = built.app;
    await app.ready();
  });

  after(async () => {
    if (app) await app.close();
    if (admin) await admin.end();
    if (runtime) await runtime.end();
  });

  async function waitForMessage(email: string, fromIndex: number): Promise<OtpMessage> {
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      const message = mailer.messages.slice(fromIndex).find((item) => item.email === email);
      if (message) return message;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`No OTP message for ${email}`);
  }

  async function newOwner(label: string, overrideEmail?: string): Promise<{ ownerId: string; cookie: string; email: string }> {
    ownerSequence += 1;
    const email = overrideEmail ?? `sync-${label}-${ownerSequence}@example.com`;
    await admin.query(
      'INSERT INTO allowed_emails (email) VALUES ($1) ON CONFLICT (email) DO NOTHING',
      [email]
    );

    const beforeMessages = mailer.messages.length;
    const request = await app.inject({
      method: 'POST',
      url: '/api/otp/request',
      headers: { origin: env.publicOrigin },
      payload: { email },
    });
    assert.equal(request.statusCode, 202);

    const message = await waitForMessage(email, beforeMessages);
    const verify = await app.inject({
      method: 'POST',
      url: '/api/otp/verify',
      headers: { origin: env.publicOrigin },
      payload: { email, otp: message.otp },
    });
    assert.equal(verify.statusCode, 200);
    const cookie = cookiesFrom(verify.headers);
    assert.ok(cookie.includes('session_token'));

    const me = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { cookie },
    });
    assert.equal(me.statusCode, 200);
    const ownerId = me.json().user.id as string;
    ownerByCookie.set(cookie, ownerId);
    return { ownerId, cookie, email };
  }

  function ownerHeader(cookie: string): string {
    const ownerId = ownerByCookie.get(cookie);
    assert.ok(ownerId, 'test session has no bound owner');
    return ownerId;
  }

  async function push(cookie: string, operations: Operation[]) {
    return app.inject({
      method: 'POST',
      url: '/api/sync/push',
      headers: {
        cookie,
        origin: env.publicOrigin,
        'x-trippocket-owner': ownerHeader(cookie),
      },
      payload: { operations },
    });
  }

  async function pull(cookie: string, cursor = '0', limit = 100) {
    return app.inject({
      method: 'GET',
      url: `/api/sync/pull?cursor=${encodeURIComponent(cursor)}&limit=${limit}`,
      headers: { cookie, 'x-trippocket-owner': ownerHeader(cookie) },
    });
  }

  async function tenantQuery<T extends QueryResultRow>(
    ownerId: string,
    sql: string,
    params: unknown[] = []
  ) {
    return withTenant(runtime, ownerId, (client) => client.query<T>(sql, params));
  }

  function pushBody(response: { json: () => unknown }): PushResult {
    return response.json() as PushResult;
  }

  function pullBody(response: { json: () => unknown }): PullResult {
    return response.json() as PullResult;
  }

  function fixture() {
    return [
      put('rt-sphere', 'spheres', 'sphere_travel', '0', sphere('Travel', {
        icon: 'airplane-outline',
        daily_limit: '2000',
        is_default: true,
      })),
      put('rt-category', 'categories', 'default_food', '0', category('food', {
        icon: 'restaurant-outline',
        is_default: true,
        sphere_id: 'sphere_travel',
      })),
      put('rt-trip', 'trips', 'trip_1', '0', {
        name: 'Trip',
        base_currency: 'RUB',
        budget: '100000.00',
        start_date: 1_700_000_000_000,
        end_date: 1_700_086_400_000,
        created_at: 1_700_000_000_000,
      }),
      put('rt-tx', 'transactions', 'tx_1', '0', transaction('default_food', {
        amount: '12345678901234567890.123456789',
        amount_home: '1.2300',
        rate_home: '0.000000000123456789',
        amount_base: '0',
        rate_used: null,
        sphere_id: 'sphere_travel',
        trip_id: 'trip_1',
        note: 'lunch',
        spent_at: 9_007_199_254_740_991,
      })),
      put('rt-template', 'templates', 'tpl_1', '0', {
        name: 'Coffee',
        amount: '350.50',
        currency: 'RUB',
        category_id: 'default_food',
        note: null,
        sort_order: 1,
      }),
      put('rt-rate', 'rates', 'USD:EUR', '0', {
        rate: '0.92',
        updated_at: 1_700_000_000_000,
        manual: true,
      }),
      put('rt-fund', 'funds', 'fund_1', '0', fundData),
      put('rt-entry', 'fund_entries', 'fe_1', '0', {
        fund_id: 'fund_1',
        type: 'deposit',
        amount: '10000',
        source: 'me',
        note: null,
        spent_at: 1_700_000_000_000,
        created_at: 1_700_000_000_000,
      }),
      put('rt-setting', 'settings', 'language', '0', { value: 'en' }),
    ];
  }

  it('roundtrips all nine entities and preserves decimals and timestamps', async () => {
    const { ownerId, cookie } = await newOwner('roundtrip');
    const operations = fixture();

    const pushed = await push(cookie, operations);
    assert.equal(pushed.statusCode, 200);
    const pushedBody = pushBody(pushed);
    assert.equal(pushedBody.results.length, 9);
    assert.ok(pushedBody.results.every((result) => result.version === '1'));
    assert.equal(pushedBody.cursor, '9');

    const pulled = await pull(cookie, '0', 100);
    assert.equal(pulled.statusCode, 200);
    const pulledBody = pullBody(pulled);
    assert.equal(pulledBody.changes.length, 9);
    assert.equal(pulledBody.nextCursor, '9');
    assert.equal(pulledBody.hasMore, false);

    const byKey = new Map(pulledBody.changes.map((change) => [`${change.entity}:${change.key}`, change]));
    assert.deepEqual(byKey.get('transactions:tx_1')?.data, transaction('default_food', {
      amount: '12345678901234567890.123456789',
      amount_home: '1.2300',
      rate_home: '0.000000000123456789',
      amount_base: '0',
      rate_used: null,
      sphere_id: 'sphere_travel',
      trip_id: 'trip_1',
      note: 'lunch',
      spent_at: 9_007_199_254_740_991,
    }));
    assert.deepEqual(byKey.get('rates:USD:EUR')?.data, {
      rate: '0.92',
      updated_at: 1_700_000_000_000,
      manual: true,
    });
    assert.deepEqual(byKey.get('settings:language')?.data, { value: 'en' });

    const stored = await tenantQuery<{
      amount: string;
      amount_home: string;
      rate_home: string;
      amount_base: string;
      rate_used: string | null;
      spent_at: string;
      one_time: number;
    }>(
      ownerId,
      `SELECT amount::text AS amount, amount_home::text AS amount_home,
              rate_home::text AS rate_home, amount_base::text AS amount_base,
              rate_used::text AS rate_used, spent_at::text AS spent_at, one_time
         FROM transactions WHERE owner_id = $1 AND id = 'tx_1'`,
      [ownerId]
    );
    assert.equal(stored.rows[0]?.amount, '12345678901234567890.123456789');
    assert.equal(stored.rows[0]?.amount_home, '1.2300');
    assert.equal(stored.rows[0]?.rate_home, '0.000000000123456789');
    // Zero is preserved as zero and null is not coerced to zero.
    assert.equal(stored.rows[0]?.amount_base, '0');
    assert.equal(stored.rows[0]?.rate_used, null);
    assert.equal(stored.rows[0]?.spent_at, '9007199254740991');
    assert.equal(stored.rows[0]?.one_time, 0);

    const defaultFlag = await tenantQuery<{ is_default: number }>(
      ownerId,
      'SELECT is_default FROM spheres WHERE owner_id = $1 AND id = $2',
      [ownerId, 'sphere_travel']
    );
    assert.equal(defaultFlag.rows[0]?.is_default, 1);

    // A later update is appended after the initial page cursor.
    const updated = await push(cookie, [
      put('rt-tx-update', 'transactions', 'tx_1', '1', transaction('default_food', {
        amount: '12345678901234567890.123456789',
        amount_home: '1.2300',
        rate_home: '0.000000000123456789',
        amount_base: '0',
        rate_used: null,
        sphere_id: 'sphere_travel',
        trip_id: 'trip_1',
        note: 'dinner',
        spent_at: 9_007_199_254_740_991,
      })),
    ]);
    assert.equal(updated.statusCode, 200);
    assert.equal(pushBody(updated).results[0]?.version, '2');
    assert.equal(pushBody(updated).cursor, '10');

    const nextPage = pullBody(await pull(cookie, '9', 100));
    assert.equal(nextPage.changes.length, 1);
    assert.equal(nextPage.changes[0]?.kind, 'put');
    assert.equal(nextPage.changes[0]?.version, '2');
    assert.equal(nextPage.changes[0]?.data?.note, 'dinner');

    const deleted = await push(cookie, [del('rt-template-delete', 'templates', 'tpl_1', '1')]);
    assert.equal(deleted.statusCode, 200);
    assert.equal(pushBody(deleted).results[0]?.version, '2');
    const afterDelete = pullBody(await pull(cookie, '10', 100));
    assert.equal(afterDelete.changes.length, 1);
    assert.equal(afterDelete.changes[0]?.kind, 'delete');
    assert.equal(afterDelete.changes[0]?.data, null);
    const templateRows = await tenantQuery<{ count: string }>(
      ownerId,
      'SELECT count(*)::text AS count FROM templates WHERE owner_id = $1',
      [ownerId]
    );
    assert.equal(templateRows.rows[0]?.count, '0');
  });

  it('isolates owners with identical default ids and rejects forged ownership and foreign links', async () => {
    const a = await newOwner('owner-a');
    const b = await newOwner('owner-b');

    const aPush = await push(a.cookie, [
      put('a-sphere', 'spheres', 'sphere_travel', '0', sphere('Travel')),
      put('a-category', 'categories', 'default_food', '0', category('food', {
        sphere_id: 'sphere_travel',
      })),
    ]);
    assert.equal(aPush.statusCode, 200);

    const bPush = await push(b.cookie, [
      put('b-sphere', 'spheres', 'sphere_travel', '0', sphere('B Travel')),
      put('b-category', 'categories', 'default_food', '0', category('b food', {
        sphere_id: 'sphere_travel',
      })),
    ]);
    assert.equal(bPush.statusCode, 200);

    const aPull = pullBody(await pull(a.cookie));
    const bPull = pullBody(await pull(b.cookie));
    assert.equal(aPull.changes.length, 2);
    assert.equal(bPull.changes.length, 2);
    assert.equal(
      aPull.changes.find((change) => change.entity === 'spheres')?.data?.name,
      'Travel'
    );
    assert.equal(
      bPull.changes.find((change) => change.entity === 'spheres')?.data?.name,
      'B Travel'
    );

    // The same composite rates key and settings key must stay owner-scoped.
    const aRate = await push(a.cookie, [
      put('a-rate', 'rates', 'USD:EUR', '0', {
        rate: '0.90',
        updated_at: 1_700_000_000_000,
        manual: true,
      }),
      put('a-language', 'settings', 'language', '0', { value: 'en' }),
    ]);
    const bRate = await push(b.cookie, [
      put('b-rate', 'rates', 'USD:EUR', '0', {
        rate: '0.80',
        updated_at: 1_700_000_000_001,
        manual: false,
      }),
      put('b-language', 'settings', 'language', '0', { value: 'ru' }),
    ]);
    assert.equal(aRate.statusCode, 200);
    assert.equal(bRate.statusCode, 200);

    const aScoped = pullBody(await pull(a.cookie));
    const bScoped = pullBody(await pull(b.cookie));
    const aRateChange = aScoped.changes.find(
      (change) => change.entity === 'rates' && change.key === 'USD:EUR'
    );
    const bRateChange = bScoped.changes.find(
      (change) => change.entity === 'rates' && change.key === 'USD:EUR'
    );
    assert.equal(aRateChange?.data?.rate, '0.90');
    assert.equal(bRateChange?.data?.rate, '0.80');
    assert.equal(
      aScoped.changes.find((change) => change.entity === 'settings')?.data?.value,
      'en'
    );
    assert.equal(
      bScoped.changes.find((change) => change.entity === 'settings')?.data?.value,
      'ru'
    );

    const beforeForge = bScoped.changes.length;
    const forgedOwner = await push(b.cookie, [
      put('b-forged-owner', 'spheres', 'sphere_forged', '0', {
        ...sphere('Forged'),
        owner_id: a.ownerId,
      }),
    ]);
    assert.equal(forgedOwner.statusCode, 400);

    const forgedTopLevel = await app.inject({
      method: 'POST',
      url: '/api/sync/push',
      headers: {
        cookie: b.cookie,
        origin: env.publicOrigin,
        'x-trippocket-owner': ownerHeader(b.cookie),
      },
      payload: {
        operations: [
          {
            ...put('b-forged-top', 'spheres', 'sphere_forged_top', '0', sphere('Forged')),
            ownerId: a.ownerId,
          },
        ],
      },
    });
    assert.equal(forgedTopLevel.statusCode, 400);

    const foreignLink = await push(b.cookie, [
      put('b-foreign-link', 'transactions', 'tx_foreign', '0', transaction('a-category')),
    ]);
    assert.equal(foreignLink.statusCode, 409);
    assert.equal(foreignLink.json().error, 'DEPENDENCY_CONFLICT');

    const bAfterFailures = pullBody(await pull(b.cookie));
    assert.equal(bAfterFailures.changes.length, beforeForge);

    const ownCategory = await push(b.cookie, [
      put('b-own-category', 'categories', 'cat_b', '0', category('B category')),
      put('b-own-tx', 'transactions', 'tx_b', '0', transaction('cat_b')),
    ]);
    assert.equal(ownCategory.statusCode, 200);

    const aAfter = pullBody(await pull(a.cookie));
    assert.equal(aAfter.changes.length, 4);
    const aCategory = await tenantQuery<{ name: string }>(
      a.ownerId,
      'SELECT name FROM categories WHERE owner_id = $1 AND id = $2',
      [a.ownerId, 'default_food']
    );
    assert.equal(aCategory.rows[0]?.name, 'food');
  });

  it('makes retries durable and rejects a reused operation id with a different payload', async () => {
    const { ownerId, cookie } = await newOwner('idempotency');
    const operation = put('idem-create', 'spheres', 'sphere_idem', '0', sphere('Idem'));

    const first = await push(cookie, [operation]);
    assert.equal(first.statusCode, 200);
    const firstBody = pushBody(first);
    assert.equal(firstBody.results[0]?.version, '1');
    assert.equal(firstBody.results[0]?.replayed, false);
    assert.equal(firstBody.cursor, '1');

    const retry = await push(cookie, [operation]);
    assert.equal(retry.statusCode, 200);
    const retryBody = pushBody(retry);
    assert.equal(retryBody.results[0]?.version, '1');
    assert.equal(retryBody.results[0]?.replayed, true);
    assert.equal(retryBody.cursor, '1');

    const afterRetry = pullBody(await pull(cookie));
    assert.equal(afterRetry.changes.length, 1);

    const differentPayload = await push(cookie, [
      put('idem-create', 'spheres', 'sphere_idem', '0', sphere('Changed')),
    ]);
    assert.equal(differentPayload.statusCode, 409);
    assert.equal(differentPayload.json().error, 'IDEMPOTENCY_CONFLICT');
    const stored = await tenantQuery<{ name: string }>(
      ownerId,
      'SELECT name FROM spheres WHERE owner_id = $1 AND id = $2',
      [ownerId, 'sphere_idem']
    );
    assert.equal(stored.rows[0]?.name, 'Idem');
    assert.equal(pullBody(await pull(cookie)).changes.length, 1);

    const duplicateBatch = await push(cookie, [
      put('duplicate-op', 'spheres', 'sphere_dupe_a', '0', sphere('A')),
      put('duplicate-op', 'spheres', 'sphere_dupe_b', '0', sphere('B')),
    ]);
    assert.equal(duplicateBatch.statusCode, 400);
    assert.equal(duplicateBatch.json().error, 'DUPLICATE_OPERATION_ID');
    assert.equal(pullBody(await pull(cookie)).changes.length, 1);
  });

  it('rolls back every new operation when one operation in the batch conflicts', async () => {
    const { ownerId, cookie } = await newOwner('rollback');
    const batch = await push(cookie, [
      put('rb-create', 'spheres', 'sphere_rb', '0', sphere('Created')),
      put('rb-stale', 'spheres', 'sphere_rb', '0', sphere('Stale')),
    ]);
    assert.equal(batch.statusCode, 409);
    assert.equal(batch.json().error, 'SYNC_CONFLICT');
    assert.equal(batch.json().operationId, 'rb-stale');

    assert.equal(pullBody(await pull(cookie)).changes.length, 0);
    const rows = await tenantQuery<{ count: string }>(
      ownerId,
      'SELECT count(*)::text AS count FROM spheres WHERE owner_id = $1',
      [ownerId]
    );
    assert.equal(rows.rows[0]?.count, '0');

    // The rolled-back operation id was not recorded, so a clean retry works.
    const retry = await push(cookie, [put('rb-create', 'spheres', 'sphere_rb', '0', sphere('Created'))]);
    assert.equal(retry.statusCode, 200);
    assert.equal(pushBody(retry).results[0]?.version, '1');

    const missingCategory = await push(cookie, [
      put('rb-create-2', 'spheres', 'sphere_rb_2', '0', sphere('Second')),
      put('rb-bad-tx', 'transactions', 'tx_rb', '0', transaction('missing_category')),
    ]);
    assert.equal(missingCategory.statusCode, 409);
    assert.equal(missingCategory.json().error, 'DEPENDENCY_CONFLICT');
    const spheres = await tenantQuery<{ count: string }>(
      ownerId,
      'SELECT count(*)::text AS count FROM spheres WHERE owner_id = $1',
      [ownerId]
    );
    assert.equal(spheres.rows[0]?.count, '1');
  });

  it('enforces CAS versions, stale conflicts and explicit tombstone resurrection', async () => {
    const { ownerId, cookie } = await newOwner('cas');
    const created = await push(cookie, [put('cas-create', 'spheres', 'sphere_cas', '0', sphere('One'))]);
    assert.equal(created.statusCode, 200);

    const updated = await push(cookie, [put('cas-update', 'spheres', 'sphere_cas', '1', sphere('Two'))]);
    assert.equal(updated.statusCode, 200);
    assert.equal(pushBody(updated).results[0]?.version, '2');

    const stale = await push(cookie, [put('cas-stale', 'spheres', 'sphere_cas', '1', sphere('Stale'))]);
    assert.equal(stale.statusCode, 409);
    assert.deepEqual(stale.json(), {
      error: 'SYNC_CONFLICT',
      operationId: 'cas-stale',
      entity: 'spheres',
      key: 'sphere_cas',
      currentVersion: '2',
      deleted: false,
      data: sphere('Two'),
    });

    const deleted = await push(cookie, [del('cas-delete', 'spheres', 'sphere_cas', '2')]);
    assert.equal(deleted.statusCode, 200);
    assert.equal(pushBody(deleted).results[0]?.version, '3');

    const staleAfterDelete = await push(cookie, [
      put('cas-old-write', 'spheres', 'sphere_cas', '1', sphere('Old')),
    ]);
    assert.equal(staleAfterDelete.statusCode, 409);
    assert.deepEqual(staleAfterDelete.json(), {
      error: 'SYNC_CONFLICT',
      operationId: 'cas-old-write',
      entity: 'spheres',
      key: 'sphere_cas',
      currentVersion: '3',
      deleted: true,
      data: null,
    });

    const wrongRestore = await push(cookie, [
      put('cas-wrong-restore', 'spheres', 'sphere_cas', '2', sphere('Restored')),
    ]);
    assert.equal(wrongRestore.statusCode, 409);
    assert.equal(wrongRestore.json().currentVersion, '3');

    const restored = await push(cookie, [
      put('cas-restore', 'spheres', 'sphere_cas', '3', sphere('Restored')),
    ]);
    assert.equal(restored.statusCode, 200);
    assert.equal(pushBody(restored).results[0]?.version, '4');
    const rows = await tenantQuery<{ name: string }>(
      ownerId,
      'SELECT name FROM spheres WHERE owner_id = $1 AND id = $2',
      [ownerId, 'sphere_cas']
    );
    assert.equal(rows.rows[0]?.name, 'Restored');

    // baseVersion 0 is create-only: a blind delete must not invent a tombstone
    // for a record the owner has never seen.
    const missingDelete = await push(cookie, [
      del('cas-missing-delete', 'spheres', 'sphere_never', '0'),
    ]);
    assert.equal(missingDelete.statusCode, 409);
    assert.deepEqual(missingDelete.json(), {
      error: 'SYNC_CONFLICT',
      operationId: 'cas-missing-delete',
      entity: 'spheres',
      key: 'sphere_never',
      currentVersion: '0',
      deleted: false,
      data: null,
    });
    const neverRows = await tenantQuery<{ count: string }>(
      ownerId,
      'SELECT count(*)::text AS count FROM sync_records WHERE owner_id = $1 AND record_key = $2',
      [ownerId, 'sphere_never']
    );
    assert.equal(neverRows.rows[0]?.count, '0');

    const oldDelete = await push(cookie, [del('cas-old-delete', 'spheres', 'sphere_cas', '2')]);
    assert.equal(oldDelete.statusCode, 409);
    assert.equal(oldDelete.json().currentVersion, '4');
  });

  it('rejects parent deletes with dependencies and accepts child-first ordering', async () => {
    const { ownerId, cookie } = await newOwner('dependencies');
    const seed = await push(cookie, [
      put('dep-sphere', 'spheres', 'sphere_dep', '0', sphere('Deps')),
      put('dep-category', 'categories', 'cat_dep', '0', category('Dep category', {
        sphere_id: 'sphere_dep',
      })),
      put('dep-trip', 'trips', 'trip_dep', '0', {
        name: 'Dep trip',
        base_currency: 'RUB',
        budget: null,
        start_date: null,
        end_date: null,
        created_at: 1_700_000_000_000,
      }),
      put('dep-tx', 'transactions', 'tx_dep', '0', transaction('cat_dep', {
        sphere_id: 'sphere_dep',
        trip_id: 'trip_dep',
      })),
      put('dep-fund', 'funds', 'fund_dep', '0', {
        name: 'Dep fund',
        currency: 'RUB',
        budget: null,
        goal: null,
        target_date: null,
        created_at: 1_700_000_000_000,
      }),
      put('dep-entry', 'fund_entries', 'fe_dep', '0', {
        fund_id: 'fund_dep',
        type: 'deposit',
        amount: '100',
        source: 'me',
        note: null,
        spent_at: 1_700_000_000_000,
        created_at: 1_700_000_000_000,
      }),
    ]);
    assert.equal(seed.statusCode, 200);
    const initialCursor = pushBody(seed).cursor;

    const dependencyDeletes: Array<[string, string, string]> = [
      ['dep-delete-sphere', 'spheres', 'sphere_dep'],
      ['dep-delete-trip', 'trips', 'trip_dep'],
      ['dep-delete-fund', 'funds', 'fund_dep'],
      ['dep-delete-category', 'categories', 'cat_dep'],
    ];
    for (const [operationId, entity, key] of dependencyDeletes) {
      const rejected = await push(cookie, [del(operationId, entity, key, '1')]);
      assert.equal(rejected.statusCode, 409, entity);
      assert.equal(rejected.json().error, 'DEPENDENCY_CONFLICT');
    }

    const unchanged = pullBody(await pull(cookie, initialCursor));
    assert.equal(unchanged.changes.length, 0);
    const stillThere = await tenantQuery<{ count: string }>(
      ownerId,
      'SELECT count(*)::text AS count FROM transactions WHERE owner_id = $1',
      [ownerId]
    );
    assert.equal(stillThere.rows[0]?.count, '1');

    const childFirst = await push(cookie, [
      del('dep-delete-tx', 'transactions', 'tx_dep', '1'),
      del('dep-delete-category-ok', 'categories', 'cat_dep', '1'),
      del('dep-delete-sphere-ok', 'spheres', 'sphere_dep', '1'),
    ]);
    assert.equal(childFirst.statusCode, 200);
    assert.deepEqual(
      pushBody(childFirst).results.map((result) => result.version),
      ['2', '2', '2']
    );

    const fundChildFirst = await push(cookie, [
      del('dep-delete-entry', 'fund_entries', 'fe_dep', '1'),
      del('dep-delete-fund-ok', 'funds', 'fund_dep', '1'),
    ]);
    assert.equal(fundChildFirst.statusCode, 200);

    // No invisible SET NULL or CASCADE may have rewritten another row.
    const txRows = await tenantQuery<{ count: string }>(
      ownerId,
      'SELECT count(*)::text AS count FROM transactions WHERE owner_id = $1',
      [ownerId]
    );
    assert.equal(txRows.rows[0]?.count, '0');
    const categoryRows = await tenantQuery<{ count: string }>(
      ownerId,
      'SELECT count(*)::text AS count FROM categories WHERE owner_id = $1',
      [ownerId]
    );
    assert.equal(categoryRows.rows[0]?.count, '0');
    const fundRows = await tenantQuery<{ count: string }>(
      ownerId,
      'SELECT count(*)::text AS count FROM funds WHERE owner_id = $1',
      [ownerId]
    );
    assert.equal(fundRows.rows[0]?.count, '0');

    // An explicit child update also clears a dependency before the parent
    // delete. The transaction and category stop pointing at the sphere first,
    // then the sphere is removed; no invisible SET NULL rewrites rows.
    const setNullSeed = await push(cookie, [
      put('dep-setnull-sphere', 'spheres', 'sphere_setnull', '0', sphere('Set null')),
      put('dep-setnull-category', 'categories', 'cat_setnull', '0', category('Set null cat', {
        sphere_id: 'sphere_setnull',
      })),
      put('dep-setnull-tx', 'transactions', 'tx_setnull', '0', transaction('cat_setnull', {
        sphere_id: 'sphere_setnull',
      })),
    ]);
    assert.equal(setNullSeed.statusCode, 200);

    const clearTransaction = await push(cookie, [
      put('dep-clear-tx-sphere', 'transactions', 'tx_setnull', '1', transaction('cat_setnull', {
        sphere_id: null,
      })),
    ]);
    assert.equal(clearTransaction.statusCode, 200);

    const clearAndDelete = await push(cookie, [
      put('dep-clear-category-sphere', 'categories', 'cat_setnull', '1', category('Set null cat', {
        sphere_id: null,
      })),
      del('dep-delete-setnull-sphere', 'spheres', 'sphere_setnull', '1'),
    ]);
    assert.equal(clearAndDelete.statusCode, 200);

    const cleared = await tenantQuery<{
      sphere_id: string | null;
      category_sphere: string | null;
    }>(
      ownerId,
      `SELECT t.sphere_id, c.sphere_id AS category_sphere
         FROM transactions t
         JOIN categories c
           ON c.owner_id = t.owner_id AND c.id = t.category_id
        WHERE t.owner_id = $1 AND t.id = 'tx_setnull'`,
      [ownerId]
    );
    assert.equal(cleared.rows[0]?.sphere_id, null);
    assert.equal(cleared.rows[0]?.category_sphere, null);
    const gone = await tenantQuery<{ count: string }>(
      ownerId,
      'SELECT count(*)::text AS count FROM spheres WHERE owner_id = $1 AND id = $2',
      [ownerId, 'sphere_setnull']
    );
    assert.equal(gone.rows[0]?.count, '0');
  });

  it('serializes concurrent pushes and paginates commit-ordered cursors without gaps', async () => {
    const { cookie } = await newOwner('concurrency');

    const race = await Promise.all([
      push(cookie, [put('race-a', 'spheres', 'sphere_race', '0', sphere('A'))]),
      push(cookie, [put('race-b', 'spheres', 'sphere_race', '0', sphere('B'))]),
    ]);
    assert.deepEqual(
      race.map((response) => response.statusCode).sort((left, right) => left - right),
      [200, 409]
    );
    const winner = race.find((response) => response.statusCode === 200);
    assert.ok(winner);
    const winnerBody = pushBody(winner);
    assert.equal(winnerBody.cursor, '1');

    const afterRace = pullBody(await pull(cookie));
    assert.equal(afterRace.changes.length, 1);
    assert.equal(afterRace.changes[0]?.version, '1');

    const retryLoser = await push(cookie, [
      put('race-loser-retry', 'spheres', 'sphere_race', '1', sphere('Loser retry')),
    ]);
    assert.equal(retryLoser.statusCode, 200);
    assert.equal(pushBody(retryLoser).cursor, '2');

    // Two concurrent batches for different keys must both commit, with
    // contiguous journal sequences regardless of completion order.
    const batchA = Array.from({ length: 10 }, (_, index) =>
      put(`batch-a-${index}`, 'spheres', `sphere_a_${index}`, '0', sphere(`A ${index}`))
    );
    const batchB = Array.from({ length: 10 }, (_, index) =>
      put(`batch-b-${index}`, 'spheres', `sphere_b_${index}`, '0', sphere(`B ${index}`))
    );
    const concurrent = await Promise.all([push(cookie, batchA), push(cookie, batchB)]);
    assert.deepEqual(concurrent.map((response) => response.statusCode), [200, 200]);

    let cursor = '2';
    const seen: string[] = [];
    for (;;) {
      const page = pullBody(await pull(cookie, cursor, 7));
      for (const change of page.changes) seen.push(change.cursor);
      cursor = page.nextCursor;
      if (!page.hasMore) break;
    }
    assert.deepEqual(
      seen,
      Array.from({ length: 20 }, (_, index) => String(index + 3))
    );

    // A 100-operation push is atomic from a concurrent pull's point of view:
    // every observed page is either empty or contains the whole batch.
    const beforeBulk = cursor;
    const bulk = Array.from({ length: 100 }, (_, index) =>
      put(`bulk-${index}`, 'spheres', `sphere_bulk_${index}`, '0', sphere(`Bulk ${index}`))
    );
    const bulkPush = push(cookie, bulk);
    const observedCounts: number[] = [];
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const observed = pullBody(await pull(cookie, beforeBulk, 500));
      observedCounts.push(observed.changes.length);
      if (observed.changes.length > 0) break;
    }
    const bulkResponse = await bulkPush;
    assert.equal(bulkResponse.statusCode, 200);
    assert.equal(pushBody(bulkResponse).cursor, '122');
    assert.ok(observedCounts.every((count) => count === 0 || count === 100));

    const finalPage = pullBody(await pull(cookie, beforeBulk, 500));
    assert.equal(finalPage.changes.length, 100);
    assert.deepEqual(
      finalPage.changes.map((change) => change.cursor),
      Array.from({ length: 100 }, (_, index) => String(index + 23))
    );
  });

  it('binds every push and pull to the authenticated owner before any sync work', async () => {
    const a = await newOwner('bind-a');
    const b = await newOwner('bind-b');

    const seeded = await push(a.cookie, [
      put('bind-a-sphere', 'spheres', 'sphere_bind_a', '0', sphere('A only')),
    ]);
    assert.equal(seeded.statusCode, 200);

    // A client file bound to A cannot continue with B's session: the request
    // is rejected before admission, body parsing or journal reads and never
    // exposes any of A's rows.
    const switchedPush = await app.inject({
      method: 'POST',
      url: '/api/sync/push',
      headers: {
        cookie: b.cookie,
        origin: env.publicOrigin,
        'x-trippocket-owner': a.ownerId,
      },
      payload: { operations: [put('bind-b-write', 'spheres', 'sphere_bind_b', '0', sphere('B write'))] },
    });
    assert.equal(switchedPush.statusCode, 409);
    assert.deepEqual(switchedPush.json(), { error: 'ACCOUNT_CHANGED' });

    const switchedPushNoOrigin = await app.inject({
      method: 'POST',
      url: '/api/sync/push',
      headers: { origin: env.publicOrigin, 'x-trippocket-owner': b.ownerId },
      payload: { operations: [] },
    });
    assert.equal(switchedPushNoOrigin.statusCode, 401);

    const switchedPull = await app.inject({
      method: 'GET',
      url: '/api/sync/pull?cursor=0&limit=1',
      headers: { cookie: b.cookie, 'x-trippocket-owner': a.ownerId },
    });
    assert.equal(switchedPull.statusCode, 409);
    assert.deepEqual(switchedPull.json(), { error: 'ACCOUNT_CHANGED' });

    const switchedSessions = await app.inject({
      method: 'GET',
      url: '/api/sessions',
      headers: { cookie: b.cookie, 'x-trippocket-owner': a.ownerId },
    });
    assert.equal(switchedSessions.statusCode, 409);
    assert.deepEqual(switchedSessions.json(), { error: 'ACCOUNT_MISMATCH' });

    // Bootstrap starts with a pull page, so the same check covers it.
    const bootstrapPull = await app.inject({
      method: 'GET',
      url: '/api/sync/pull?cursor=0&limit=100',
      headers: { cookie: a.cookie, 'x-trippocket-owner': b.ownerId },
    });
    assert.equal(bootstrapPull.statusCode, 409);
    assert.deepEqual(bootstrapPull.json(), { error: 'ACCOUNT_CHANGED' });

    // Missing and empty owner assertions are rejected as malformed requests
    // rather than being treated as the session owner.
    for (const response of [
      await app.inject({
        method: 'POST',
        url: '/api/sync/push',
        headers: { cookie: b.cookie, origin: env.publicOrigin },
        payload: { operations: [put('bind-missing', 'spheres', 'sphere_missing', '0', sphere('x'))] },
      }),
      await app.inject({
        method: 'GET',
        url: '/api/sync/pull?cursor=0&limit=1',
        headers: { cookie: b.cookie },
      }),
      await app.inject({
        method: 'GET',
        url: '/api/sync/pull?cursor=0&limit=1',
        headers: { cookie: b.cookie, 'x-trippocket-owner': '' },
      }),
    ]) {
      assert.equal(response.statusCode, 400);
      assert.equal(response.json().error, 'INVALID_REQUEST');
    }

    // B's business rows and journal stay empty: the rejected A-bound request
    // could not write through B or expose A's history.
    const bPage = pullBody(await pull(b.cookie));
    assert.equal(bPage.changes.length, 0);
    const bSpheres = await tenantQuery<{ count: string }>(
      b.ownerId,
      'SELECT count(*)::text AS count FROM spheres WHERE owner_id = $1',
      [b.ownerId]
    );
    assert.equal(bSpheres.rows[0]?.count, '0');
    const bJournal = await tenantQuery<{ count: string }>(
      b.ownerId,
      'SELECT count(*)::text AS count FROM sync_journal WHERE owner_id = $1',
      [b.ownerId]
    );
    assert.equal(bJournal.rows[0]?.count, '0');

    // A's own history is intact and visible only to A.
    const aPage = pullBody(await pull(a.cookie));
    assert.equal(aPage.changes.length, 1);
    assert.equal(aPage.changes[0]?.data?.name, 'A only');
  });

  it('requires a session and CSRF origin, and enforces protocol limits', async () => {
    const { cookie } = await newOwner('limits');

    const anonymousPush = await app.inject({
      method: 'POST',
      url: '/api/sync/push',
      headers: { origin: env.publicOrigin },
      payload: { operations: [put('anon', 'spheres', 'sphere_anon', '0', sphere('Anon'))] },
    });
    assert.equal(anonymousPush.statusCode, 401);

    const noOrigin = await app.inject({
      method: 'POST',
      url: '/api/sync/push',
      headers: { cookie },
      payload: { operations: [put('no-origin', 'spheres', 'sphere_no_origin', '0', sphere('No origin'))] },
    });
    assert.equal(noOrigin.statusCode, 403);

    const anonymousPull = await app.inject({ method: 'GET', url: '/api/sync/pull' });
    assert.equal(anonymousPull.statusCode, 401);

    const pullWithoutOrigin = await pull(cookie);
    assert.equal(pullWithoutOrigin.statusCode, 200);

    for (const operations of [[], Array.from({ length: 101 }, (_, index) =>
      put(`limit-${index}`, 'spheres', `sphere_limit_${index}`, '0', sphere(`Limit ${index}`))
    )]) {
      const response = await push(cookie, operations);
      assert.equal(response.statusCode, 400);
    }

    for (const query of ['limit=0', 'limit=501', 'cursor=abc', 'cursor=9223372036854775808']) {
      const response = await app.inject({
        method: 'GET',
        url: `/api/sync/pull?${query}`,
        headers: { cookie, 'x-trippocket-owner': ownerHeader(cookie) },
      });
      assert.equal(response.statusCode, 400, query);
    }

    const categoryPush = await push(cookie, [
      put('limit-category', 'categories', 'cat_limit', '0', category('Limit category')),
    ]);
    assert.equal(categoryPush.statusCode, 200);

    // Valid body above the global 16 KiB limit but below the push 512 KiB cap.
    const largeValid = Array.from({ length: 100 }, (_, index) =>
      put(`large-valid-${index}`, 'transactions', `tx_large_${index}`, '0', transaction('cat_limit', {
        note: 'x'.repeat(3_000),
      }))
    );
    const largeValidResponse = await push(cookie, largeValid);
    assert.equal(largeValidResponse.statusCode, 200);
    assert.equal(pushBody(largeValidResponse).results.length, 100);

    // The route-specific body limit returns 413 before entity validation.
    const tooLarge = Array.from({ length: 100 }, (_, index) =>
      put(`large-too-${index}`, 'transactions', `tx_too_${index}`, '0', transaction('cat_limit', {
        note: 'x'.repeat(6_000),
      }))
    );
    const tooLargeResponse = await push(cookie, tooLarge);
    assert.equal(tooLargeResponse.statusCode, 413);
    assert.equal(tooLargeResponse.json().error, 'PAYLOAD_TOO_LARGE');
  });

  it('rejects invalid entity payloads and unknown settings without writing', async () => {
    const { ownerId, cookie } = await newOwner('invalid');
    const invalidOperations = [
      put('invalid-currency', 'spheres', 'sphere_invalid_currency', '0', sphere('Bad', {
        daily_limit: 'not-a-number',
      })),
      put('invalid-setting', 'settings', 'session_token', '0', { value: 'secret' }),
      put('invalid-setting-value', 'settings', 'language', '0', { value: 'fr' }),
      put('invalid-rate-key', 'rates', 'USDEUR', '0', {
        rate: '1',
        updated_at: 1_700_000_000_000,
        manual: false,
      }),
      put('invalid-flag', 'spheres', 'sphere_invalid_flag', '0', {
        ...sphere('Bad flag'),
        is_default: 'yes',
      }),
      put('invalid-owner', 'spheres', 'sphere_invalid_owner', '0', {
        ...sphere('Bad owner'),
        owner_id: 'someone',
      }),
    ];

    for (const operation of invalidOperations) {
      const response = await push(cookie, [operation]);
      assert.equal(response.statusCode, 400, String(operation.operationId));
    }

    const pulled = pullBody(await pull(cookie));
    assert.equal(pulled.changes.length, 0);
    const settingsRows = await tenantQuery<{ count: string }>(
      ownerId,
      'SELECT count(*)::text AS count FROM settings WHERE owner_id = $1',
      [ownerId]
    );
    assert.equal(settingsRows.rows[0]?.count, '0');
    const sphereRows = await tenantQuery<{ count: string }>(
      ownerId,
      'SELECT count(*)::text AS count FROM spheres WHERE owner_id = $1',
      [ownerId]
    );
    assert.equal(sphereRows.rows[0]?.count, '0');
  });
  it('starts on first login, excludes the probe, de-duplicates offline events and honors operator erasure', async () => {
    await admin.query('DELETE FROM product_metrics_consent');
    const a = await newOwner('pilot-a');
    const b = await newOwner('pilot-b');
    const probe = await newOwner('probe', 'smoke@trippocket.test');
    const headers = { origin: env.publicOrigin, cookie: a.cookie, 'x-trippocket-owner': a.ownerId };
    const call = (path: string, payload: object, h = headers) => app.inject({
      method: 'POST', url: '/api/metrics/' + path, headers: h, payload,
    });
    const report = async () => (await admin.query('SELECT * FROM trippocket_pilot_report()')).rows;
    const none = { generation: null, since: null, registeredAt: null };
    // Neither account has opened a wallet yet. The service probe never counts.
    assert.equal((await report()).length, 2);
    const serviceHeaders = { ...headers, cookie: probe.cookie, 'x-trippocket-owner': probe.ownerId };
    assert.deepEqual((await call('start', {}, serviceHeaders)).json(), none);
    for (const enabled of [true, false]) {
      assert.equal((await call('consent', { enabled })).statusCode, 404);
    }
    assert.equal((await call('erase', {})).statusCode, 404);
    assert.equal((await report()).length, 2);
    assert.equal((await call('start', { enabled: true })).statusCode, 400);
    const start = (await call('start', {})).json();
    assert.ok(Number.isSafeInteger(start.registeredAt) && start.registeredAt > 0);
    assert.deepEqual((await call('start', {})).json(), start);
    const { generation, since: day } = start;
    const event = (kind: string, lag: number | null = null) =>
      ({ delivery: randomUUID(), day, platform: 'ios', kind, lag });
    const send = (events: object[]) => call('events', { generation, events });
    const tabs = [event('tab_overview'), event('create_trip'), event('fund_deposit')];
    assert.equal((await send(tabs)).statusCode, 204);
    assert.ok((await report()).every(row => !row.days.length));
    const entries = [event('income', 0), event('fund_expense', 1), event('trip_expense', 1)];
    const another = { ...headers, cookie: b.cookie, 'x-trippocket-owner': b.ownerId };
    assert.equal((await call('events', { generation, events: entries }, another)).statusCode, 409);
    assert.equal((await call('events', { generation, events: entries }, { ...headers, cookie: b.cookie })).statusCode, 409);
    const bad = { ...entries[0], note: 'private' };
    assert.equal((await send([event('income', 1), bad])).statusCode, 400);
    assert.equal((await send([{ ...entries[0], day: '2099-12-11' }])).statusCode, 400);
    assert.equal((await send([{ ...entries[0], day: '2000-01-01' }])).statusCode, 400);
    assert.equal((await call('events', { generation, events: entries }, { ...headers, origin: 'https://other.invalid' })).statusCode, 403);
    assert.equal((await call('events', { generation, events: entries }, serviceHeaders)).statusCode, 409);
    assert.equal((await app.inject({ method: 'POST', url: '/api/metrics/events', payload: { events: entries },
      headers: { origin: env.publicOrigin } })).statusCode, 401);
    const retries = await Promise.all([send(entries), send(entries)]);
    assert.ok(retries.every(r => r.statusCode === 204));
    const rows = await report();
    const row = rows.find(item => item.events.length > 0);
    assert.deepEqual(row?.days, [day]);
    assert.equal(row?.registration, day);
    assert.equal(row?.matured, false);
    assert.equal(row?.events.length, 6);
    assert.ok(row?.events.every((e: { n: number }) => e.n === 1));
    assert.ok(!JSON.stringify(rows).includes(a.ownerId));
    assert.ok(!JSON.stringify(rows).includes(generation));
    assert.ok(!JSON.stringify(rows).includes(tabs[0]!.delivery));
    assert.equal((await pull(a.cookie)).json().changes.length, 0);
    for (const sql of ['SELECT * FROM product_metrics_events', 'DELETE FROM product_metrics_events',
      'SELECT * FROM trippocket_pilot_report()', 'SELECT trippocket_prune_events(1)']) {
      await assert.rejects(tenantQuery(a.ownerId, sql), /permission denied/);
    }
    await assert.rejects(tenantQuery(b.ownerId, 'INSERT INTO account_metrics_exclusions VALUES ($1)', [a.ownerId]), /permission denied/);
    await assert.rejects(tenantQuery(b.ownerId,
      "INSERT INTO product_metrics_events VALUES ($1, gen_random_uuid(), $2, 'ios', 'expense', null)", [a.ownerId, day]), /row-level security/);
    // Expiry is enforced both by report bounds and by bounded maintenance.
    await admin.query("INSERT INTO product_metrics_events VALUES ($1, gen_random_uuid(), $2::date - 90, 'ios', 'tab_add', null)",
      [a.ownerId, day]);
    assert.equal((await report()).find(r => r.events.length)?.events.length, 6);
    assert.equal((await admin.query('SELECT trippocket_prune_events(1)::int AS n')).rows[0].n, 1);
    const [write, erased] = await Promise.all([send([event('income', 1)]), eraseUsage(admin, a.email)]);
    assert.ok([204, 409].includes(write.statusCode));
    assert.equal(erased, true);
    assert.deepEqual((await call('start', {})).json(), none);
    assert.equal((await report()).length, 1);
    assert.equal((await admin.query('SELECT * FROM product_metrics_events')).rowCount, 0);
    assert.equal((await admin.query('SELECT * FROM product_metrics_days')).rowCount, 0);
    assert.equal((await tenantQuery(b.ownerId, 'SELECT * FROM account_metrics_exclusions')).rowCount, 0);
    assert.equal((await send(entries)).statusCode, 409);
    assert.equal(await eraseUsage(admin, a.email), true);
    assert.equal(await eraseUsage(admin, probe.email), false);
    assert.equal(await eraseUsage(admin, 'missing@example.com'), false);
    await assert.rejects(tenantQuery(a.ownerId, 'DELETE FROM account_metrics_exclusions'), /permission denied/);
    await assert.rejects(tenantQuery(a.ownerId,
      'INSERT INTO product_metrics_consent (owner_id) VALUES ($1)', [a.ownerId]), /row-level security/);
    assert.equal((await pull(a.cookie)).statusCode, 200);
    assert.equal((await report()).filter(r => r.registration).length, 1);
  });

  it('binds legacy daily activity to the session, enrollment generation and Moscow retention window', async () => {
    const a = await newOwner('metrics-a');
    const b = await newOwner('metrics-b');
    // Simulate pre-012 wallets with no previous enrollment.
    await admin.query('DELETE FROM product_metrics_consent');
    const url = '/api/metrics/consent';
    const headers = { origin: env.publicOrigin, cookie: a.cookie, 'x-trippocket-owner': a.ownerId };
    const get = () => app.inject({ method: 'GET', url, headers });
    const start = (h = headers) => app.inject({ method: 'POST', url: '/api/metrics/start', headers: h, payload: {} });
    const activity = (consentId: string, days: string[]) => app.inject({
      method: 'POST', url: '/api/metrics/activity', headers, payload: { consentId, days },
    });
    const report = async () => (await admin.query('SELECT * FROM trippocket_metrics_report()')).rows;
    const none = { consentId: null, since: null };
    const initial = await get();
    assert.equal(initial.headers['cache-control'], 'no-store');
    assert.deepEqual(initial.json(), none);
    assert.deepEqual(await report(), []);
    assert.equal((await app.inject({ method: 'GET', url })).statusCode, 401);
    assert.equal((await app.inject({ method: 'GET', url, headers: { cookie: a.cookie } })).statusCode, 400);
    assert.equal((await app.inject({ method: 'GET', url: url + '?name=example', headers })).statusCode, 400);
    assert.equal((await app.inject({ method: 'GET', url: '/api/metrics/report', headers })).statusCode, 404);
    for (const endpoint of ['/api/metrics/start', '/api/metrics/events', '/api/metrics/activity']) {
      const req = { method: 'POST' as const, url: endpoint, payload: { enabled: true } };
      assert.equal((await app.inject({ ...req, headers: { ...headers, origin: 'https://other.invalid' } })).statusCode, 403);
      assert.equal((await app.inject({ ...req, headers: { ...headers, 'sec-fetch-site': 'cross-site' } })).statusCode, 403);
      const mismatch = await app.inject({ ...req, headers: { ...headers, cookie: b.cookie } });
      assert.equal(mismatch.statusCode, 409);
      assert.deepEqual(mismatch.json(), { error: 'ACCOUNT_CHANGED' });
      assert.equal((await app.inject({ ...req, headers, payload: { enabled: true, note: 'extra' } })).statusCode, 400);
    }

    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' }).format(new Date());
    const day = (offset: number) => new Date(Date.parse(today) + offset * 86400000).toISOString().slice(0, 10);
    const uuid = 'feeedb8d-6445-40b6-aad3-79a28dfd3567';
    assert.equal((await activity(uuid, [today])).statusCode, 409);
    const enabled = await Promise.all([start(), start()]);
    assert.deepEqual(enabled[1].json(), enabled[0].json());
    assert.equal(enabled[0].json().registeredAt, null);
    const consent = { consentId: enabled[0].json().generation };
    assert.deepEqual((await get()).json(), { consentId: consent.consentId, since: today });
    assert.deepEqual(await report(), [{ days: [], previously_active: false }]);
    assert.equal((await activity(uuid, [today])).statusCode, 409);
    assert.equal((await activity(consent.consentId, [today, day(-1)])).statusCode, 400);
    assert.equal((await activity(consent.consentId, [day(1)])).statusCode, 400);
    assert.equal((await activity(consent.consentId, ['2026-02-29'])).statusCode, 400);
    assert.deepEqual(await report(), [{ days: [], previously_active: false }]);
    const write = await activity(consent.consentId, [today, today]);
    assert.equal(write.statusCode, 204);
    assert.equal(write.body, '');
    assert.equal(write.headers['cache-control'], 'no-store');
    assert.equal((await activity(consent.consentId, [today])).statusCode, 204);
    assert.deepEqual(await report(), [{ days: [today], previously_active: false }]);
    assert.equal((await pull(a.cookie)).json().changes.length, 0);

    const foreign = { ...headers, cookie: b.cookie, 'x-trippocket-owner': b.ownerId };
    assert.deepEqual((await app.inject({ method: 'GET', url, headers: foreign })).json(), none);
    assert.equal((await app.inject({ method: 'POST', url: '/api/metrics/activity', headers: foreign,
      payload: { consentId: consent.consentId, days: [today] } })).statusCode, 409);
    assert.equal((await start(foreign)).statusCode, 200);
    assert.deepEqual((await report()).sort((x, y) => x.days.length - y.days.length), [
      { days: [], previously_active: false }, { days: [today], previously_active: false },
    ]);
    assert.equal(await eraseUsage(admin, b.email), true);
    assert.equal((await runtime.query('SELECT owner_id FROM product_metrics_consent')).rowCount, 0);
    await assert.rejects(tenantQuery(b.ownerId, 'DELETE FROM product_metrics_consent'), /permission denied/);
    await assert.rejects(tenantQuery(b.ownerId,
      'INSERT INTO product_metrics_days VALUES ($1, $2)', [a.ownerId, today]), /row-level security/);
    await assert.rejects(tenantQuery(a.ownerId,
      'INSERT INTO product_metrics_days VALUES ($1, $2)', [a.ownerId, day(-1)]), /row-level security/);
    for (const sql of ['SELECT * FROM trippocket_metrics_report()', 'SELECT trippocket_prune_metrics(1)',
      'UPDATE product_metrics_consent SET previously_active = false', 'SELECT * FROM product_metrics_days',
      'DELETE FROM product_metrics_days']) {
      await assert.rejects(tenantQuery(a.ownerId, sql), /permission denied/);
    }

    // Simulate an older participant and maintenance that missed two expired days.
    await admin.query('UPDATE product_metrics_consent SET since = $1 WHERE owner_id = $2', [day(-120), a.ownerId]);
    assert.equal((await activity(consent.consentId, [day(-90)])).statusCode, 400);
    const window = Array.from({ length: 90 }, (_, i) => day(i - 89));
    assert.equal((await activity(consent.consentId, [...window].reverse())).statusCode, 204);
    assert.deepEqual(await report(), [{ days: window, previously_active: false }]);
    await admin.query('INSERT INTO product_metrics_days VALUES ($1, $2), ($1, $3)', [a.ownerId, day(-90), day(-91)]);
    for (const removed of [1, 1, 0]) {
      assert.deepEqual(await report(), [{ days: window, previously_active: true }]);
      assert.equal((await admin.query('SELECT trippocket_prune_metrics(1)::int AS n')).rows[0]?.n, removed);
    }
    // A restore recreates enrollment with a fresh generation.
    await admin.query('DELETE FROM product_metrics_consent WHERE owner_id=$1', [a.ownerId]);
    assert.deepEqual((await get()).json(), none);
    assert.equal((await admin.query('SELECT * FROM product_metrics_days')).rowCount, 0);
    assert.deepEqual(await report(), []);
    const fresh = { consentId: (await start()).json().generation };
    assert.notEqual(fresh.consentId, consent.consentId);
    const stale = await activity(consent.consentId, [today]);
    assert.equal(stale.statusCode, 409);
    assert.deepEqual(stale.json(), { error: 'METRICS_CONSENT_CHANGED' });
    assert.deepEqual(await report(), [{ days: [], previously_active: false }]);
    const [race, revoked] = await Promise.all([activity(fresh.consentId, [today]), eraseUsage(admin, a.email)]);
    assert.ok([204, 409].includes(race.statusCode));
    assert.equal(revoked, true);
    assert.deepEqual(await report(), []);

    const limited = await buildApp({ env: { ...env, sync: { ...env.sync,
      http: { ...env.sync.http, ownerLimit: 1, windowSeconds: 3600 } } }, pool: runtime, mailer, turnstile: null });
    try {
      assert.equal((await limited.app.inject({ method: 'GET', url, headers })).statusCode, 200);
      const denied = await limited.app.inject({ method: 'POST', url: '/api/metrics/start', headers, payload: {} });
      assert.equal(denied.statusCode, 429);
      assert.ok(denied.headers['retry-after']);
      const wallet = await limited.app.inject({ method: 'GET', url: '/api/sync/pull?cursor=0', headers });
      assert.equal(wallet.statusCode, 200, 'usage budget must not block wallet sync');
    } finally { await limited.app.close(); }
  });

  it('archives and restores a fund without rewriting its entries', async () => {
    const { ownerId, cookie } = await newOwner('fund-archive');
    assert.equal((await push(cookie, fixture())).statusCode, 200);
    const readFlag = async () => (await tenantQuery(ownerId,
      "SELECT is_archived FROM funds WHERE id = 'fund_1'")).rows[0]?.is_archived;
    assert.equal(await readFlag(), false);
    const archive = put('archive', 'funds', 'fund_1', '1', { ...fundData, is_archived: true });
    assert.equal((await push(cookie, [archive])).statusCode, 200);
    assert.equal(pushBody(await push(cookie, [archive])).results[0]?.replayed, true);
    assert.equal(await readFlag(), true);
    assert.deepEqual(pullBody(await pull(cookie)).changes.at(-1)?.data, archive.data);
    assert.equal((await tenantQuery(ownerId, 'SELECT * FROM fund_entries')).rowCount, 1);
    const restore = put('restore', 'funds', 'fund_1', '2', fundData);
    assert.equal((await push(cookie, [restore])).statusCode, 200);
    assert.equal(await readFlag(), false);
    const changes = pullBody(await pull(cookie)).changes;
    assert.deepEqual(changes.at(-1)?.data, fundData);
    assert.equal(changes.filter(change => change.entity === 'fund_entries').length, 1);
  });
  it('roundtrips fund personal fields in the business mirror and clears them for legacy replacements', async () => {
    const { ownerId, cookie } = await newOwner('fund-personal');
    assert.equal((await push(cookie, fixture())).statusCode, 200);
    const data = { fund_id: 'fund_1', type: 'expense', amount: '100.00', source: null,
      personal_amount: '40.250', rate_home: '1.500', home_currency: 'RUB', note: null,
      spent_at: 1700000000000, created_at: 1700000000000 };
    const edit = put('share-edit', 'fund_entries', 'fe_1', '1', data);
    assert.equal((await push(cookie, [edit])).statusCode, 200);
    assert.equal(pushBody(await push(cookie, [edit])).results[0]?.replayed, true);
    assert.deepEqual(pullBody(await pull(cookie)).changes.at(-1)?.data, data);
    const stored = await tenantQuery(ownerId, 'SELECT personal_amount::text, rate_home::text, home_currency, is_return FROM fund_entries');
    assert.deepEqual(stored.rows[0], { personal_amount: '40.250', rate_home: '1.500', home_currency: 'RUB', is_return: false });
    const { personal_amount, rate_home, home_currency, ...legacy } = data;
    assert.equal((await push(cookie, [put('share-clear', 'fund_entries', 'fe_1', '2', legacy)])).statusCode, 200);
    const cleared = await tenantQuery(ownerId, 'SELECT personal_amount, rate_home, home_currency, is_return FROM fund_entries');
    assert.deepEqual(cleared.rows[0], { personal_amount: null, rate_home: null, home_currency: null, is_return: false });
  });
  it('roundtrips payment methods in the mirror and keeps legacy replacements unknown', async () => {
    const { ownerId, cookie } = await newOwner('transaction-payment');
    assert.equal((await push(cookie, fixture())).statusCode, 200);
    const readMethod = async () => (await tenantQuery(ownerId,
      "SELECT payment_method FROM transactions WHERE id = 'tx_1'")).rows[0]?.payment_method;
    assert.equal(await readMethod(), null);
    for (const [index, method] of ['card', 'cash'].entries()) {
      const data = transaction('default_food', { payment_method: method });
      const edit = put(`method-${method}`, 'transactions', 'tx_1', String(index + 1), data);
      assert.equal((await push(cookie, [edit])).statusCode, 200);
      assert.equal(pushBody(await push(cookie, [edit])).results[0]?.replayed, true);
      assert.deepEqual(pullBody(await pull(cookie)).changes.at(-1)?.data, data);
      assert.equal(await readMethod(), method);
    }
    for (const patch of [{ payment_method: 'wire' }, { payment_method: 1 },
      { type: 'income', payment_method: 'card' }]) {
      assert.equal((await push(cookie, [put('invalid-payment', 'transactions', 'tx_1', '3',
        transaction('default_food', patch))])).statusCode, 400);
    }
    assert.equal((await push(cookie, [put('legacy-method', 'transactions', 'tx_1', '3',
      transaction('default_food'))])).statusCode, 200);
    assert.equal(await readMethod(), null);
    await assert.rejects(tenantQuery(ownerId,
      "UPDATE transactions SET payment_method = 'wire' WHERE id = 'tx_1'"));
    await assert.rejects(tenantQuery(ownerId,
      "UPDATE transactions SET type = 'income', payment_method = 'cash' WHERE id = 'tx_1'"));
  });
  it('converts legacy history, protects two accounts and rotates without changing sync', async () => {
    await admin.query(`TRUNCATE TABLE ${TABLES} RESTART IDENTITY CASCADE`);
    const a = await newOwner('protected-a');
    const b = await newOwner('protected-b');
    const ops = fixture();
    const removed = del('remove', 'templates', 'tpl_1', '1');
    assert.equal((await push(a.cookie, [...ops, removed])).statusCode, 200);
    assert.equal((await push(b.cookie, ops)).statusCode, 200);
    const original = pullBody(await pull(a.cookie));
    const key = randomBytes(32);
    const next = randomBytes(32);
    const dir = mkdtempSync(join(tmpdir(), 'trippocket-protection-'));
    const path = join(dir, 'key');
    const restart = async (value: Buffer) => {
      await app.close();
      writeFileSync(path, value, { mode: 0o600 });
      const config = { ...env, sync: { ...env.sync, wrappingKeyFile: path } };
      app = (await buildApp({ env: config, pool: runtime, mailer, turnstile: null })).app;
      await app.ready();
    };
    try {
      const enable = { current: null, next: key, apply: true };
      await tenantQuery(b.ownerId, "UPDATE transactions SET amount = 0");
      await assert.rejects(convertStorage(admin, enable), /mismatch/);
      await assertStorageMode(runtime, null);
      await tenantQuery(b.ownerId, "UPDATE transactions SET amount = 12345678901234567890.123456789");
      await tenantQuery(b.ownerId, 'UPDATE funds SET is_archived = true');
      await assert.rejects(convertStorage(admin, enable), /mismatch/);
      await tenantQuery(b.ownerId, 'UPDATE funds SET is_archived = false');
      await tenantQuery(a.ownerId, "UPDATE sync_state SET next_cursor = 11");
      await assert.rejects(convertStorage(admin, enable), /mismatch/);
      await tenantQuery(a.ownerId, "UPDATE sync_state SET next_cursor = 10");
      assert.equal(await convertStorage(admin, { ...enable, apply: false }), 2);
      assert.deepEqual(pullBody(await pull(a.cookie)), original);
      assert.equal(await convertStorage(admin, enable), 2);
      await assert.rejects(assertStorageMode(runtime, null), StorageProtectionError);
      await assert.rejects(assertStorageMode(runtime, next), StorageProtectionError);
      await assert.rejects(buildApp({ env, pool: runtime, mailer, turnstile: null }), StorageProtectionError);
      assert.equal((await pull(a.cookie)).statusCode, 500);
      const db = new URL(runtimeUrl!).pathname.slice(1);
      await assert.rejects(verifyStorage(runtime, key, db + '_other'), /mismatch/);
      await assert.rejects(verifyStorage(runtime, next, db), StorageProtectionError);
      assert.deepEqual(await verifyStorage(runtime, key, db), { accounts: 2, changes: 19n });
      await restart(key);
      assert.equal((await app.inject('/readyz')).statusCode, 200);
      assert.deepEqual(pullBody(await pull(a.cookie)), original);
      const replay = pushBody(await push(a.cookie, [...ops, removed]));
      assert.equal(replay.results.length, 10);
      assert.ok(replay.results.every((r) => r.replayed));
      assert.equal((await push(a.cookie, [put('rt-sphere', 'spheres', 'sphere_travel', '0',
        sphere('Changed'))])).json().error, 'IDEMPOTENCY_CONFLICT');

      const snapshot = async () => (await tenantQuery(a.ownerId,
        'SELECT data FROM sync_journal ORDER BY seq')).rows;
      const before = await snapshot();
      assert.equal(typeof before[3]?.data, 'string');
      assert.ok(!JSON.stringify(before).includes('lunch'));
      assert.equal((await tenantQuery(a.ownerId, 'SELECT * FROM transactions')).rowCount, 0);
      const current = await tenantQuery(a.ownerId,
        "SELECT data FROM sync_records WHERE entity = 'transactions'");
      assert.equal(typeof current.rows[0]?.data, 'string');
      assert.notEqual(current.rows[0]?.data, before[3]?.data);
      assert.ok(!JSON.stringify(current.rows).includes('lunch'));
      await assert.rejects(tenantQuery(a.ownerId,
        "UPDATE sync_records SET data = '{}' WHERE entity = 'transactions'"), /Protected sync writer/);
      await assert.rejects(tenantQuery(a.ownerId,
        "INSERT INTO settings (owner_id, key, value) VALUES ($1,'language','en')", [a.ownerId]),
        /Legacy sync projections disabled/);
      assert.equal((await tenantQuery(a.ownerId, 'SELECT * FROM sync_owner_keys')).rowCount, 1);
      assert.equal((await tenantQuery(a.ownerId, 'SELECT * FROM sync_edges')).rowCount, 5);
      await assert.rejects(tenantQuery(a.ownerId, 'DELETE FROM sync_owner_keys'), /permission denied/);
      await assert.rejects(tenantQuery(a.ownerId, 'DELETE FROM sync_protection'), /permission denied/);
      const conflict = await push(a.cookie, [put('conflict', 'transactions', 'tx_1', '0',
        transaction('default_food'))]);
      assert.equal(conflict.statusCode, 409);
      assert.deepEqual(conflict.json().data, original.changes[3]?.data);

      const removeTrip = del('del-trip', 'trips', 'trip_1', '1');
      assert.equal((await push(a.cookie, [removeTrip])).json().error, 'DEPENDENCY_CONFLICT');
      const edit = put('edit', 'transactions', 'tx_1', '1', transaction('default_food',
        { note: 'new confidential note', amount: '44.0030', payment_method: 'cash' }));
      assert.equal((await push(a.cookie, [edit, removeTrip])).statusCode, 200);
      assert.equal((await push(a.cookie, [put('orphan', 'transactions', 'tx_2', '0',
        transaction('default_food', { trip_id: 'trip_1' }))])).json().error, 'DEPENDENCY_CONFLICT');
      assert.equal(pullBody(await pull(b.cookie)).changes.length, 9);
      const history = pullBody(await pull(a.cookie));
      assert.equal(history.changes.length, 12);
      assert.deepEqual(history.changes[10]?.data, edit.data);
      const encrypted = await snapshot();
      assert.ok(!JSON.stringify(encrypted).includes('confidential'));
      await convertStorage(admin, { current: key, next, apply: true });
      await assert.rejects(assertStorageMode(runtime, key), StorageProtectionError);
      await restart(next);
      assert.deepEqual(await snapshot(), encrypted);
      assert.deepEqual(pullBody(await pull(a.cookie)), history);
      assert.equal(pushBody(await push(a.cookie, [edit])).results[0]?.replayed, true);
      const fresh = await newOwner('protected-fresh');
      const firstPushes = await Promise.all([push(fresh.cookie, ops), push(fresh.cookie, ops)]);
      assert.ok(firstPushes.every((response) => response.statusCode === 200));
      assert.equal(firstPushes.filter((response) => pushBody(response).results[0]?.replayed).length, 1);
      assert.deepEqual(pullBody(await pull(fresh.cookie)), pullBody(await pull(b.cookie)));
      const personal = put('protected-share', 'fund_entries', 'fe_1', '1', {
        fund_id: 'fund_1', type: 'expense', amount: '100', source: null,
        personal_amount: '40.25', rate_home: '2', home_currency: 'RUB', note: null,
        spent_at: 1700000000000, created_at: 1700000000000,
      });
      assert.equal((await push(fresh.cookie, [personal])).statusCode, 200);
      assert.equal(pushBody(await push(fresh.cookie, [personal])).results[0]?.replayed, true);
      assert.deepEqual(pullBody(await pull(fresh.cookie)).changes.at(-1)?.data, personal.data);
      assert.equal((await tenantQuery(fresh.ownerId, 'SELECT * FROM fund_entries')).rowCount, 0);
      const returned = put('protected-return', 'fund_entries', 'fe_1', '2', {
        fund_id: 'fund_1', type: 'expense', amount: '100', source: 'me', is_return: true,
        note: null, spent_at: 1700000000000, created_at: 1700000000000,
      });
      assert.equal((await push(fresh.cookie, [returned])).statusCode, 200);
      assert.deepEqual(pullBody(await pull(fresh.cookie)).changes.at(-1)?.data, returned.data);
      const archived = put('protected-archive', 'funds', 'fund_1', '1', { ...fundData, is_archived: true });
      assert.equal((await push(fresh.cookie, [archived])).statusCode, 200);
      assert.deepEqual(pullBody(await pull(fresh.cookie)).changes.at(-1)?.data, archived.data);
      assert.equal((await tenantQuery(fresh.ownerId, 'SELECT * FROM funds')).rowCount, 0);
      assert.equal((await tenantQuery(fresh.ownerId,
        "SELECT * FROM sync_records WHERE entity='funds' AND jsonb_typeof(data)='string'")).rowCount, 1);
      const restored = put('protected-restore', 'funds', 'fund_1', '2', fundData);
      assert.equal((await push(fresh.cookie, [restored])).statusCode, 200);
      assert.deepEqual(pullBody(await pull(fresh.cookie)).changes.at(-1)?.data, fundData);
      const verify = () => verifyStorage(runtime, next, db);
      assert.deepEqual(await verify(), { accounts: 3, changes: 34n });
      await tenantQuery(b.ownerId, "DELETE FROM sync_edges WHERE child_entity = 'categories'");
      await assert.rejects(verify(), /mismatch/);
      await tenantQuery(b.ownerId,
        "INSERT INTO sync_edges VALUES ($1,'categories','default_food','spheres','sphere_travel',false)",
        [b.ownerId]);
      assert.deepEqual(await verify(), { accounts: 3, changes: 34n });
      await withTenant(admin, a.ownerId, (client) => client.query(
        'UPDATE sync_journal SET data = to_jsonb($1::text) WHERE seq = 1', [encrypted[1]?.data]));
      assert.equal((await pull(a.cookie)).statusCode, 500);
      assert.equal((await pull(b.cookie)).statusCode, 200);
      await assert.rejects(verify(), StorageProtectionError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await admin.query(`TRUNCATE TABLE ${TABLES} RESTART IDENTITY CASCADE`);
    }
  });
});
