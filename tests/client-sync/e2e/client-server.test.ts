import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { runMigrations } from '../../../src/db/migrations';
import { getMeta } from '../../../src/sync/schema';
import { openAccountSync, type AccountDependencies } from '../../../src/sync/account';
import { createNoopLockAdapter } from '../../../src/sync/lock';
import { SyncAccountChangedError } from '../../../src/sync/errors';
import { createFetchTransport } from '../../../src/sync/transport';
import { buildApp } from '../../../server/src/app';
import type { Mailer, OtpMessage } from '../../../server/src/auth/mailer';
import { parseEnv } from '../../../server/src/config/env';
import { runMigrations as runServerMigrations } from '../../../server/src/db/migrate';
import { createPool } from '../../../server/src/db/pool';
import { withTenant } from '../../../server/src/db/tenant';
import { assertDisposableTestDatabase } from '../../../server/tests/helpers/test-database';
import { insertSphere } from '../helpers/fixtures';
import { NodeSyncDatabase } from '../helpers/nodeDatabase';

/**
 * Optional real end-to-end test: the production client sync core writes to
 * real SQLite, calls `createFetchTransport` with the production fetch shape,
 * and the transport drives a real Fastify app against a disposable PostgreSQL
 * database. It is skipped unless the same guarded test URLs as the server
 * integration suite are configured.
 */

const migrationUrl = process.env.TEST_MIGRATION_DATABASE_URL;
const runtimeUrl = process.env.TEST_DATABASE_URL;

const skip =
  migrationUrl?.trim() && runtimeUrl?.trim()
    ? false
    : 'Set TEST_MIGRATION_DATABASE_URL and TEST_DATABASE_URL to run the real client/server E2E';

class FakeMailer implements Mailer {
  messages: OtpMessage[] = [];

  async sendOtp(message: OtpMessage): Promise<void> {
    this.messages.push(message);
  }
}

const TABLES = [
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

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function cookiesFrom(headers: Record<string, unknown>): string {
  const raw = headers['set-cookie'];
  const values = Array.isArray(raw) ? raw : raw !== undefined ? [raw] : [];
  return values.map((value) => String(value).split(';')[0]).join('; ');
}

describe('real client/server sync E2E', { skip }, () => {
  let admin: ReturnType<typeof createPool>;
  let runtime: ReturnType<typeof createPool>;
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let env: ReturnType<typeof parseEnv>;
  const mailer = new FakeMailer();
  let ownerSequence = 0;
  let dir: string;

  before(async () => {
    const targets = assertDisposableTestDatabase(runtimeUrl, migrationUrl);
    await runServerMigrations({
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
      applicationName: 'trippocket-client-e2e-admin',
    });
    runtime = createPool({
      connectionString: targets.runtimeUrl,
      sslMode: 'disable',
      sslCaPath: null,
      max: 16,
      connectionTimeoutMs: 5_000,
      statementTimeoutMs: 15_000,
      applicationName: 'trippocket-client-e2e-runtime',
    });
    await admin.query(`TRUNCATE TABLE ${TABLES} RESTART IDENTITY CASCADE`);

    env = parseEnv({
      NODE_ENV: 'test',
      AUTH_TEST_MODE: 'true',
      PUBLIC_ORIGIN: 'http://localhost:8787',
      DATABASE_URL: runtimeUrl,
      BETTER_AUTH_SECRET: 'client-e2e-secret-with-enough-entropy-1234567890',
      OTP_MIN_RESPONSE_MS: '0',
      OTP_COOLDOWN_SECONDS: '0',
      SYNC_HTTP_OWNER_LIMIT: '100000',
      SYNC_HTTP_GLOBAL_LIMIT: '100000',
      SYNC_HTTP_MAX_INFLIGHT_PER_OWNER: '32',
      SYNC_HTTP_MAX_INFLIGHT: '128',
      SYNC_HTTP_MAX_TRACKED_OWNERS: '1024',
    });
    const built = await buildApp({ env, pool: runtime, mailer, turnstile: null });
    app = built.app;
    await app.ready();
    dir = await mkdtemp(path.join(tmpdir(), 'trippocket-e2e-'));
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

  async function newOwner(label: string): Promise<{ ownerId: string; cookie: string }> {
    ownerSequence += 1;
    const email = `client-e2e-${label}-${ownerSequence}@example.com`;
    await admin.query(
      'INSERT INTO allowed_emails (email) VALUES ($1) ON CONFLICT (email) DO NOTHING',
      [email]
    );
    const beforeMessages = mailer.messages.length;
    const requested = await app.inject({
      method: 'POST',
      url: '/api/otp/request',
      headers: { origin: env.publicOrigin },
      payload: { email },
    });
    assert.equal(requested.statusCode, 202);
    const message = await waitForMessage(email, beforeMessages);
    const verified = await app.inject({
      method: 'POST',
      url: '/api/otp/verify',
      headers: { origin: env.publicOrigin },
      payload: { email, otp: message.otp },
    });
    assert.equal(verified.statusCode, 200);
    const cookie = cookiesFrom(verified.headers);
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
    assert.equal(me.statusCode, 200);
    return { ownerId: me.json().user.id as string, cookie };
  }

  type FetchState = {
    cookie: string;
    loseNextPush: boolean;
  };

  /** Adapts Fastify `inject` to the Fetch `Response` shape the transport uses. */
  function makeFetch(state: FetchState): typeof fetch {
    return (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), 'http://trippocket.test');
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, key) => {
        headers[key] = value;
      });
      headers.cookie = state.cookie;
      headers.origin = env.publicOrigin;
      const response = await app.inject({
        method: (init?.method ?? 'GET') as 'GET' | 'POST',
        url: `${url.pathname}${url.search}`,
        headers,
        payload: init?.body as string | undefined,
      });
      if (state.loseNextPush && url.pathname === '/api/sync/push') {
        state.loseNextPush = false;
        throw new TypeError('simulated network failure after the server committed');
      }
      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(response.headers)) {
        if (value === undefined) continue;
        responseHeaders.set(key, Array.isArray(value) ? value.join(', ') : String(value));
      }
      return new Response(response.body, {
        status: response.statusCode,
        headers: responseHeaders,
      });
    }) as typeof fetch;
  }

  function makeDeps(state: FetchState, targetDir: string): AccountDependencies {
    const fetchImpl = makeFetch(state);
    return {
      openDatabase: async (fileName) => new NodeSyncDatabase(path.join(targetDir, fileName)),
      migrate: async (db) => runMigrations(db as unknown as Parameters<typeof runMigrations>[0]),
      hashUserId: async (userId) => sha256(userId),
      createTransport: (userId) =>
        createFetchTransport({
          expectedOwner: userId,
          basePath: 'http://trippocket.test/api',
          fetchImpl,
        }),
      now: Date.now,
      uuid: () => crypto.randomUUID(),
      accountLock: createNoopLockAdapter(),
    };
  }

  async function tenantQuery<T extends Record<string, unknown>>(
    ownerId: string,
    sql: string,
    params: unknown[] = []
  ): Promise<T[]> {
    const result = await withTenant(runtime, ownerId, (client) => client.query(sql, params));
    return result.rows as T[];
  }

  it('bootstraps, pushes with a lost response, replays idempotently and restores a new device', async () => {
    const owner = await newOwner('e2e');
    const state: FetchState = { cookie: owner.cookie, loseNextPush: false };
    const deps = makeDeps(state, dir);

    const first = await openAccountSync({ serverUserId: owner.ownerId, deps });
    await insertSphere(first.db, 'sphere_e2e', { name: 'Real server sphere' });
    const initial = await first.runOnce();
    assert.equal(initial.state, 'success', initial.error ?? undefined);
    assert.equal(await getMeta(first.db, 'bootstrap_state'), 'complete');

    // The server commits the batch, then the response is lost. The client must
    // keep the immutable outbox operation and replay the same operation id.
    await insertSphere(first.db, 'sphere_e2e_lost', { name: 'Lost response' });
    state.loseNextPush = true;
    const lost = await first.runOnce();
    assert.equal(lost.state, 'offline');
    const pendingAfterLoss = await first.getStatus();
    assert.equal(pendingAfterLoss.inflightCount, 1);

    const replay = await first.runOnce();
    assert.equal(replay.state, 'success', replay.error ?? undefined);
    assert.equal((await first.getStatus()).pendingCount, 0);

    const rows = await tenantQuery<{ name: string }>(
      owner.ownerId,
      'SELECT name FROM spheres WHERE owner_id = $1 AND id = $2',
      [owner.ownerId, 'sphere_e2e_lost']
    );
    assert.equal(rows[0]?.name, 'Lost response');
    const versions = await tenantQuery<{ version: string }>(
      owner.ownerId,
      `SELECT version::text AS version FROM sync_records
        WHERE owner_id = $1 AND entity = 'spheres' AND record_key = $2`,
      [owner.ownerId, 'sphere_e2e_lost']
    );
    assert.equal(versions[0]?.version, '1');
    await first.close();

    // Scene: a new device/bootstrap target for the same owner restores the
    // full cloud baseline through the real transport and pull pages.
    const secondDir = await mkdtemp(path.join(tmpdir(), 'trippocket-e2e-new-device-'));
    const deviceState: FetchState = { cookie: owner.cookie, loseNextPush: false };
    const second = await openAccountSync({
      serverUserId: owner.ownerId,
      deps: makeDeps(deviceState, secondDir),
    });
    const restored = await second.db.getFirstAsync<{ name: string }>(
      'SELECT name FROM spheres WHERE id = ?',
      ['sphere_e2e_lost']
    );
    assert.equal(restored?.name, 'Lost response');
    assert.equal((await second.getStatus()).pendingCount, 0);
    await second.close();
  });

  it('pauses without losing the queue when the session switches to another owner', async () => {
    const a = await newOwner('switch-a');
    const b = await newOwner('switch-b');
    const state: FetchState = { cookie: a.cookie, loseNextPush: false };
    const deps = makeDeps(state, dir);

    const account = await openAccountSync({ serverUserId: a.ownerId, deps });
    const bootstrapped = await account.runOnce();
    assert.equal(bootstrapped.state, 'success', bootstrapped.error ?? undefined);
    await insertSphere(account.db, 'sphere_switch', { name: 'Queued before switch' });

    // Direct transport assertion: the account-bound header is not trusted
    // over the session, so a B session with an A-bound request gets a 409
    // ACCOUNT_CHANGED without any A data.
    state.cookie = b.cookie;
    await assert.rejects(
      () =>
        createFetchTransport({
          expectedOwner: a.ownerId,
          basePath: 'http://trippocket.test/api',
          fetchImpl: makeFetch(state),
        }).pull('0', 1),
      SyncAccountChangedError
    );

    const paused = await account.runOnce();
    assert.equal(paused.state, 'account_changed');
    const status = await account.getStatus();
    assert.equal(status.pendingCount, 1);
    assert.equal(status.inflightCount, 0);

    // Returning to the correct session lets the durable queue drain.
    state.cookie = a.cookie;
    const resumed = await account.runOnce();
    assert.equal(resumed.state, 'success', resumed.error ?? undefined);
    assert.equal((await account.getStatus()).pendingCount, 0);
    const rows = await tenantQuery<{ name: string }>(
      a.ownerId,
      'SELECT name FROM spheres WHERE owner_id = $1 AND id = $2',
      [a.ownerId, 'sphere_switch']
    );
    assert.equal(rows[0]?.name, 'Queued before switch');
    await account.close();
  });
});
