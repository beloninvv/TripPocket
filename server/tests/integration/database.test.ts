import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { buildApp } from '../../src/app.js';
import type { Mailer, OtpMessage } from '../../src/auth/mailer.js';
import { parseEnv } from '../../src/config/env.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createPool } from '../../src/db/pool.js';
import { withTenant } from '../../src/db/tenant.js';
import { assertDisposableTestDatabase } from '../helpers/test-database.js';
import type { AppContext } from '../../src/context.js';
import type { TurnstileVerifier } from '../../src/auth/turnstile.js';

const migrationUrl = process.env.TEST_MIGRATION_DATABASE_URL;
const runtimeUrl = process.env.TEST_DATABASE_URL;

// Skip only when neither target is supplied. A partially configured or
// unsafe target must fail loudly rather than silently skip.
const skip =
  migrationUrl?.trim() || runtimeUrl?.trim()
    ? false
    : 'Set TEST_MIGRATION_DATABASE_URL and TEST_DATABASE_URL to run database integration tests';

class FakeMailer implements Mailer {
  messages: OtpMessage[] = [];

  async sendOtp(message: OtpMessage): Promise<void> {
    this.messages.push(message);
  }

  reset(): void {
    this.messages = [];
  }
}

function cookiesFrom(headers: Record<string, unknown>): string {
  const raw = headers['set-cookie'];
  const values = Array.isArray(raw) ? raw : raw !== undefined ? [raw] : [];
  return values.map((value) => String(value).split(';')[0]).join('; ');
}

const TABLES = [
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

describe('PostgreSQL integration', { skip }, () => {
  let admin: Pool;
  let runtime: Pool;
  let app: FastifyInstance;
  let appContext: AppContext;
  const mailer = new FakeMailer();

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
      applicationName: 'trippocket-integration-admin',
    });
    runtime = createPool({
      connectionString: targets.runtimeUrl,
      sslMode: 'disable',
      sslCaPath: null,
      max: 8,
      connectionTimeoutMs: 5_000,
      statementTimeoutMs: 10_000,
      applicationName: 'trippocket-integration-runtime',
    });
  });

  after(async () => {
    if (app) await app.close();
    if (admin) await admin.end();
    if (runtime) await runtime.end();
  });

  async function resetDatabase(): Promise<void> {
    await admin.query(`TRUNCATE TABLE ${TABLES} RESTART IDENTITY CASCADE`);
  }

  it('enforces the invitation allowlist through a definer function', async () => {
    await resetDatabase();
    await admin.query("INSERT INTO allowed_emails (email) VALUES ('invited@example.com')");

    const invited = await runtime.query<{ invited: boolean }>(
      'SELECT app_is_email_invited($1) AS invited',
      ['invited@example.com']
    );
    const notInvited = await runtime.query<{ invited: boolean }>(
      'SELECT app_is_email_invited($1) AS invited',
      ['stranger@example.com']
    );

    assert.equal(invited.rows[0]?.invited, true);
    assert.equal(notInvited.rows[0]?.invited, false);
    await assert.rejects(
      runtime.query('SELECT * FROM allowed_emails'),
      /permission denied/
    );
  });

  it('atomically enforces OTP send cooldowns and windows', async () => {
    await resetDatabase();

    const first = await runtime.query<{ allowed: boolean; reason: string }>(
      'SELECT allowed, reason FROM app_consume_otp_send($1,$2,$3,$4,$5,$6)',
      ['cooldown@example.com', '203.0.113.1', 60, 5, 20, 200]
    );
    const second = await runtime.query<{ allowed: boolean; reason: string }>(
      'SELECT allowed, reason FROM app_consume_otp_send($1,$2,$3,$4,$5,$6)',
      ['cooldown@example.com', '203.0.113.1', 60, 5, 20, 200]
    );

    assert.equal(first.rows[0]?.allowed, true);
    assert.equal(second.rows[0]?.allowed, false);
    assert.equal(second.rows[0]?.reason, 'cooldown');

    await resetDatabase();
    await runtime.query('SELECT * FROM app_consume_otp_send($1,$2,$3,$4,$5,$6)', [
      'email-limit@example.com',
      '203.0.113.2',
      0,
      1,
      20,
      200,
    ]);
    const emailLimit = await runtime.query<{ allowed: boolean; reason: string }>(
      'SELECT allowed, reason FROM app_consume_otp_send($1,$2,$3,$4,$5,$6)',
      ['email-limit@example.com', '203.0.113.2', 0, 1, 20, 200]
    );
    assert.equal(emailLimit.rows[0]?.allowed, false);
    assert.equal(emailLimit.rows[0]?.reason, 'email_hour_window');

    await resetDatabase();
    await runtime.query('SELECT * FROM app_consume_otp_send($1,$2,$3,$4,$5,$6)', [
      'ip-a@example.com',
      '203.0.113.3',
      0,
      5,
      1,
      200,
    ]);
    const ipLimit = await runtime.query<{ allowed: boolean; reason: string }>(
      'SELECT allowed, reason FROM app_consume_otp_send($1,$2,$3,$4,$5,$6)',
      ['ip-b@example.com', '203.0.113.3', 0, 5, 1, 200]
    );
    assert.equal(ipLimit.rows[0]?.allowed, false);
    assert.equal(ipLimit.rows[0]?.reason, 'ip_hour_window');

    await resetDatabase();
    await runtime.query('SELECT * FROM app_consume_otp_send($1,$2,$3,$4,$5,$6)', [
      'global-a@example.com',
      '203.0.113.4',
      0,
      5,
      20,
      1,
    ]);
    const globalLimit = await runtime.query<{ allowed: boolean; reason: string }>(
      'SELECT allowed, reason FROM app_consume_otp_send($1,$2,$3,$4,$5,$6)',
      ['global-b@example.com', '203.0.113.5', 0, 5, 20, 1]
    );
    assert.equal(globalLimit.rows[0]?.allowed, false);
    assert.equal(globalLimit.rows[0]?.reason, 'global_day_window');

    // Concurrent requests for one address must not both pass a single-slot
    // window. The advisory lock serializes the check and insert.
    await resetDatabase();
    const race = await Promise.all(
      Array.from({ length: 6 }, () =>
        runtime.query<{ allowed: boolean; reason: string }>(
          'SELECT allowed, reason FROM app_consume_otp_send($1,$2,$3,$4,$5,$6)',
          ['race@example.com', '203.0.113.7', 0, 1, 20, 200]
        )
      )
    );
    const raceRows = race.map((result) => result.rows[0]);
    assert.equal(raceRows.filter((row) => row?.allowed === true).length, 1);
    assert.equal(
      raceRows.filter((row) => row?.reason === 'email_hour_window').length,
      5
    );
  });

  it('reserves verification attempts atomically', async () => {
    await resetDatabase();

    const first = await runtime.query<{ allowed: boolean; attempt_id: string }>(
      'SELECT allowed, attempt_id FROM app_reserve_otp_verify($1,$2,$3,$4,$5)',
      ['verify@example.com', '203.0.113.6', 900, 1, 30]
    );
    const second = await runtime.query<{ allowed: boolean; reason: string }>(
      'SELECT allowed, reason FROM app_reserve_otp_verify($1,$2,$3,$4,$5)',
      ['verify@example.com', '203.0.113.6', 900, 1, 30]
    );

    assert.equal(first.rows[0]?.allowed, true);
    assert.ok(first.rows[0]?.attempt_id);
    assert.equal(second.rows[0]?.allowed, false);
    assert.equal(second.rows[0]?.reason, 'email_window');

    // The same guarantee must hold under concurrency.
    await resetDatabase();
    const race = await Promise.all(
      Array.from({ length: 6 }, () =>
        runtime.query<{ allowed: boolean; reason: string }>(
          'SELECT allowed, reason FROM app_reserve_otp_verify($1,$2,$3,$4,$5)',
          ['race-verify@example.com', '203.0.113.8', 900, 1, 30]
        )
      )
    );
    const raceRows = race.map((result) => result.rows[0]);
    assert.equal(raceRows.filter((row) => row?.allowed === true).length, 1);
    assert.equal(raceRows.filter((row) => row?.reason === 'email_window').length, 5);
  });

  it('isolates business rows with forced RLS and composite owner keys', async () => {
    await resetDatabase();
    const now = Date.now();

    await admin.query(
      `INSERT INTO "user" (id, name, email, "emailVerified")
       VALUES ('user_a','A','a@example.com',true), ('user_b','B','b@example.com',true)`
    );

    await withTenant(runtime, 'user_a', async (client) => {
      await client.query(
        `INSERT INTO spheres (owner_id, id, name, is_default, sort_order)
         VALUES ('user_a','sphere_travel','Travel',1,0),
                ('user_a','sphere_private_a','Private A',0,1)`
      );
    });
    await withTenant(runtime, 'user_b', async (client) => {
      await client.query(
        `INSERT INTO spheres (owner_id, id, name, is_default, sort_order)
         VALUES ('user_b','sphere_travel','Travel',1,0)`
      );
    });

    const tenantA = await withTenant(runtime, 'user_a', (client) =>
      client.query<{ owner_id: string }>('SELECT owner_id FROM spheres ORDER BY id')
    );
    const tenantB = await withTenant(runtime, 'user_b', (client) =>
      client.query<{ owner_id: string }>('SELECT owner_id FROM spheres ORDER BY id')
    );
    assert.deepEqual(tenantA.rows.map((row) => row.owner_id), ['user_a', 'user_a']);
    assert.deepEqual(tenantB.rows.map((row) => row.owner_id), ['user_b']);

    const noContext = await runtime.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM spheres'
    );
    assert.equal(noContext.rows[0]?.count, 0);

    await assert.rejects(
      withTenant(runtime, 'user_b', (client) =>
        client.query(
          `INSERT INTO categories (owner_id, id, name, kind, sphere_id)
           VALUES ('user_b','cat_cross','Cross','expense','sphere_private_a')`
        )
      ),
      /foreign key constraint/
    );

    await withTenant(runtime, 'user_b', (client) =>
      client.query(`INSERT INTO trips (owner_id, id, name, created_at)
                    VALUES ('user_b','trip_b','B trip',$1)`, [now])
    );
    const crossTrip = await withTenant(runtime, 'user_a', (client) =>
      client.query('SELECT id FROM trips')
    );
    assert.equal(crossTrip.rows.length, 0);
  });

  it('runs the complete invitation-only OTP and session flow', async () => {
    await resetDatabase();
    await admin.query(
      `INSERT INTO allowed_emails (email) VALUES
        ('login@example.com'), ('second@example.com'), ('b@example.com'),
        ('spoof@example.com'), ('expired@example.com')`
    );

    const env = parseEnv({
      NODE_ENV: 'test',
      AUTH_TEST_MODE: 'true',
      PUBLIC_ORIGIN: 'http://localhost:8787',
      DATABASE_URL: runtimeUrl,
      BETTER_AUTH_SECRET: 'integration-test-secret-with-enough-entropy-1234567890',
      OTP_MIN_RESPONSE_MS: '0',
      OTP_COOLDOWN_SECONDS: '0',
    });

    const built = await buildApp({ env, pool: runtime, mailer, turnstile: null });
    app = built.app;
    appContext = built.ctx;
    await app.ready();
    mailer.reset();

    const waitForMessages = async (count: number): Promise<void> => {
      const deadline = Date.now() + 2_000;
      while (mailer.messages.length < count && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };

    const requestCode = async (email: string) =>
      app.inject({
        method: 'POST',
        url: '/api/otp/request',
        headers: { origin: env.publicOrigin },
        payload: { email },
      });

    const verifyCode = async (email: string, otp: string) =>
      app.inject({
        method: 'POST',
        url: '/api/otp/verify',
        headers: { origin: env.publicOrigin },
        payload: { email, otp },
      });

    const request = await requestCode('login@example.com');
    assert.equal(request.statusCode, 202);
    await waitForMessages(1);
    assert.equal(mailer.messages.length, 1);

    const otp = mailer.messages[0]?.otp;
    assert.ok(otp);

    // Two concurrent verifications must consume the single-use code once.
    const [firstVerify, secondVerify] = await Promise.all([
      verifyCode('login@example.com', otp),
      verifyCode('login@example.com', otp),
    ]);
    assert.deepEqual(
      [firstVerify.statusCode, secondVerify.statusCode].sort(),
      [200, 401]
    );
    const success = firstVerify.statusCode === 200 ? firstVerify : secondVerify;
    const cookie = cookiesFrom(success.headers);
    assert.ok(cookie.includes('session_token'));
    const rawCookieHeaders = success.headers['set-cookie'];
    const rawCookies = Array.isArray(rawCookieHeaders)
      ? rawCookieHeaders.map(String)
      : [String(rawCookieHeaders)];
    const sessionCookie = rawCookies.find((value) => value.includes('session_token'));
    assert.ok(sessionCookie, 'session cookie must be present');
    assert.match(sessionCookie, /HttpOnly/i);
    assert.match(sessionCookie, /SameSite=Lax/i);
    assert.match(sessionCookie, /Path=\//i);
    assert.doesNotMatch(sessionCookie, /Domain=/i);
    // Secure is only added for an HTTPS PUBLIC_ORIGIN; this app uses HTTP
    // loopback. The env unit test covers the HTTPS branch.

    const me = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { cookie },
    });
    assert.equal(me.statusCode, 200);
    assert.equal(me.json().user.email, 'login@example.com');

    // Replaying the consumed code fails.
    const replay = await verifyCode('login@example.com', otp);
    assert.equal(replay.statusCode, 401);

    // Non-invited addresses receive the same public response but no email.
    const beforeStranger = mailer.messages.length;
    const stranger = await requestCode('stranger@example.com');
    assert.equal(stranger.statusCode, 202);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(mailer.messages.length, beforeStranger);

    // CSRF: an unapproved origin is rejected before any work.
    const csrf = await app.inject({
      method: 'POST',
      url: '/api/otp/request',
      headers: { origin: 'https://evil.example' },
      payload: { email: 'login@example.com' },
    });
    assert.equal(csrf.statusCode, 403);

    // A spoofed forwarded address must not become the persisted client IP.
    await admin.query('DELETE FROM otp_send_events');
    const spoofed = await app.inject({
      method: 'POST',
      url: '/api/otp/request',
      headers: {
        origin: env.publicOrigin,
        'x-forwarded-for': '198.51.100.9',
        'x-real-ip': '198.51.100.9',
      },
      payload: { email: 'spoof@example.com' },
    });
    assert.equal(spoofed.statusCode, 202);
    const persistedIp = await admin.query<{ ip: string }>(
      'SELECT ip FROM otp_send_events ORDER BY id DESC LIMIT 1'
    );
    assert.notEqual(persistedIp.rows[0]?.ip, '198.51.100.9');

    // Sign out removes the server-side session.
    const signOut = await app.inject({
      method: 'POST',
      url: '/api/sign-out',
      headers: { cookie, origin: env.publicOrigin },
    });
    assert.equal(signOut.statusCode, 204);
    const meAfterSignOut = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { cookie },
    });
    assert.equal(meAfterSignOut.statusCode, 401);

    // Sign in twice, then revoke only the other session.
    mailer.reset();
    await requestCode('second@example.com');
    await waitForMessages(1);
    const secondOtp = mailer.messages[0]?.otp;
    assert.ok(secondOtp);
    const secondSessionResponse = await verifyCode('second@example.com', secondOtp);
    assert.equal(secondSessionResponse.statusCode, 200);
    const secondCookie = cookiesFrom(secondSessionResponse.headers);

    const mySession = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { cookie: secondCookie },
    });
    assert.equal(mySession.statusCode, 200);
    const secondSessionId = mySession.json().session.id;

    const sessions = await app.inject({
      method: 'GET',
      url: '/api/sessions',
      headers: { cookie: secondCookie },
    });
    assert.equal(sessions.statusCode, 200);
    assert.ok(sessions.json().sessions.length >= 1);

    const revoke = await app.inject({
      method: 'POST',
      url: '/api/sessions/revoke',
      headers: { cookie: secondCookie, origin: env.publicOrigin },
      payload: { sessionId: secondSessionId },
    });
    assert.equal(revoke.statusCode, 400);

    // A different owner cannot revoke this session.
    mailer.reset();
    await requestCode('b@example.com');
    await waitForMessages(1);
    const otherOtp = mailer.messages[0]?.otp;
    assert.ok(otherOtp);
    const otherSessionResponse = await verifyCode('b@example.com', otherOtp);
    assert.equal(otherSessionResponse.statusCode, 200);
    const otherCookie = cookiesFrom(otherSessionResponse.headers);

    const crossOwner = await app.inject({
      method: 'POST',
      url: '/api/sessions/revoke',
      headers: { cookie: otherCookie, origin: env.publicOrigin },
      payload: { sessionId: secondSessionId },
    });
    assert.equal(crossOwner.statusCode, 404);

    // A code past its stored expiry is rejected without creating a session.
    mailer.reset();
    await requestCode('expired@example.com');
    await waitForMessages(1);
    const expiredOtp = mailer.messages[0]?.otp;
    assert.ok(expiredOtp);
    await admin.query(
      `UPDATE verification
          SET "expiresAt" = now() - interval '1 minute'
        WHERE identifier = $1`,
      ['sign-in-otp-expired@example.com']
    );
    const expired = await verifyCode('expired@example.com', expiredOtp);
    assert.equal(expired.statusCode, 401);
    assert.equal(expired.headers['set-cookie'], undefined);

    // Revoking a non-current session invalidates its cookie immediately.
    mailer.reset();
    await requestCode('second@example.com');
    await waitForMessages(1);
    const newerOtp = mailer.messages[0]?.otp;
    assert.ok(newerOtp);
    const newerResponse = await verifyCode('second@example.com', newerOtp);
    assert.equal(newerResponse.statusCode, 200);
    const newerCookie = cookiesFrom(newerResponse.headers);

    const revokeOther = await app.inject({
      method: 'POST',
      url: '/api/sessions/revoke',
      headers: { cookie: newerCookie, origin: env.publicOrigin },
      payload: { sessionId: secondSessionId },
    });
    assert.equal(revokeOther.statusCode, 204);

    const revokedMe = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { cookie: secondCookie },
    });
    assert.equal(revokedMe.statusCode, 401);

    // A genuinely failed revocation must not report success or clear cookies.
    const authApi = appContext.auth.api as unknown as {
      signOut: (options: unknown) => Promise<Response>;
    };
    const originalSignOut = authApi.signOut;

    authApi.signOut = async () => {
      throw new Error('simulated database outage');
    };
    const failedSignOut = await app.inject({
      method: 'POST',
      url: '/api/sign-out',
      headers: { cookie: newerCookie, origin: env.publicOrigin },
    });
    assert.equal(failedSignOut.statusCode, 503);
    assert.equal(failedSignOut.json().error, 'SIGN_OUT_UNAVAILABLE');
    assert.ok(failedSignOut.headers['retry-after']);
    assert.equal(failedSignOut.headers['set-cookie'], undefined);
    const survivedOutage = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { cookie: newerCookie },
    });
    assert.equal(survivedOutage.statusCode, 200);

    authApi.signOut = async () => new Response('{}', { status: 500 });
    const nonOkSignOut = await app.inject({
      method: 'POST',
      url: '/api/sign-out',
      headers: { cookie: newerCookie, origin: env.publicOrigin },
    });
    assert.equal(nonOkSignOut.statusCode, 503);
    assert.equal(nonOkSignOut.json().error, 'SIGN_OUT_UNAVAILABLE');
    const survivedNonOk = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { cookie: newerCookie },
    });
    assert.equal(survivedNonOk.statusCode, 200);

    authApi.signOut = originalSignOut;
    const recoveredSignOut = await app.inject({
      method: 'POST',
      url: '/api/sign-out',
      headers: { cookie: newerCookie, origin: env.publicOrigin },
    });
    assert.equal(recoveredSignOut.statusCode, 204);
    const afterRecoveredSignOut = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { cookie: newerCookie },
    });
    assert.equal(afterRecoveredSignOut.statusCode, 401);

    // Sign-out without a session is idempotent.
    const anonymousSignOut = await app.inject({
      method: 'POST',
      url: '/api/sign-out',
      headers: { origin: env.publicOrigin },
    });
    assert.equal(anonymousSignOut.statusCode, 204);
  });

  it('prunes only expired auth state within bounded batches', async () => {
    await resetDatabase();
    await admin.query(
      `INSERT INTO "user" (id, name, email, "emailVerified")
       VALUES ('user_prune','Prune','prune@example.com',true)`
    );
    await admin.query(
      `INSERT INTO "session" (id, "expiresAt", token, "userId")
       VALUES ('sess_expired', now() - interval '2 hours', 'token_expired', 'user_prune'),
              ('sess_active', now() + interval '1 day', 'token_active', 'user_prune')`
    );
    await admin.query(
      `INSERT INTO verification (id, identifier, value, "expiresAt")
       VALUES ('ver_expired', 'sign-in-otp-prune@example.com', 'x', now() - interval '2 hours'),
              ('ver_active', 'sign-in-otp-other@example.com', 'y', now() + interval '5 minutes')`
    );
    await admin.query(
      `INSERT INTO otp_send_events (email, ip, created_at)
       VALUES ('old@example.com', '203.0.113.40', now() - interval '3 days'),
              ('recent-window@example.com', '203.0.113.41', now() - interval '23 hours'),
              ('hot@example.com', '203.0.113.42', now() - interval '30 minutes')`
    );
    await admin.query(
      `INSERT INTO otp_verify_events (email, ip, success, created_at)
       VALUES ('old-verify@example.com', '203.0.113.43', false, now() - interval '2 days'),
              ('recent-verify@example.com', '203.0.113.44', false, now() - interval '10 minutes')`
    );

    // Requesting a zero retention must still preserve every configured window:
    // the function clamps both event retentions to at least 24 hours.
    const pruned = await admin.query<{
      verification_deleted: string;
      sessions_deleted: string;
      send_events_deleted: string;
      verify_events_deleted: string;
    }>('SELECT * FROM app_prune_auth_state($1,$2,$3,$4)', [0, 0, 0, 100]);

    assert.deepEqual(
      {
        verification: Number(pruned.rows[0]?.verification_deleted),
        sessions: Number(pruned.rows[0]?.sessions_deleted),
        sends: Number(pruned.rows[0]?.send_events_deleted),
        verifies: Number(pruned.rows[0]?.verify_events_deleted),
      },
      { verification: 1, sessions: 1, sends: 1, verifies: 1 }
    );

    const verificationIds = await admin.query<{ id: string }>(
      'SELECT id FROM verification ORDER BY id'
    );
    assert.deepEqual(verificationIds.rows.map((row) => row.id), ['ver_active']);

    const sessionIds = await admin.query<{ id: string }>(
      'SELECT id FROM "session" ORDER BY id'
    );
    assert.deepEqual(sessionIds.rows.map((row) => row.id), ['sess_active']);

    const sendEmails = await admin.query<{ email: string }>(
      'SELECT email FROM otp_send_events ORDER BY created_at'
    );
    assert.deepEqual(sendEmails.rows.map((row) => row.email), [
      'recent-window@example.com',
      'hot@example.com',
    ]);

    const verifyEmails = await admin.query<{ email: string }>(
      'SELECT email FROM otp_verify_events ORDER BY created_at'
    );
    assert.deepEqual(verifyEmails.rows.map((row) => row.email), [
      'recent-verify@example.com',
    ]);

    // Batch size bounds one call; repeated calls drain a backlog.
    await admin.query(
      `INSERT INTO verification (id, identifier, value, "expiresAt")
       SELECT 'bulk_' || n, 'bulk@example.com', 'x', now() - interval '1 minute'
       FROM generate_series(1, 5) AS n`
    );
    const firstBatch = await admin.query<{ verification_deleted: string }>(
      'SELECT verification_deleted FROM app_prune_auth_state(86400,86400,0,2)'
    );
    assert.equal(Number(firstBatch.rows[0]?.verification_deleted), 2);
    const secondBatch = await admin.query<{ verification_deleted: string }>(
      'SELECT verification_deleted FROM app_prune_auth_state(86400,86400,0,2)'
    );
    assert.equal(Number(secondBatch.rows[0]?.verification_deleted), 2);

    // The runtime role cannot run maintenance.
    await assert.rejects(
      runtime.query('SELECT * FROM app_prune_auth_state(86400,86400,0,10)'),
      /permission denied/
    );
  });

  it('blocks OTP traffic before Turnstile and delivery when over budget', async () => {
    await resetDatabase();
    await admin.query(
      "INSERT INTO allowed_emails (email) VALUES ('abuse@example.com')"
    );

    const env = parseEnv({
      NODE_ENV: 'test',
      AUTH_TEST_MODE: 'true',
      PUBLIC_ORIGIN: 'http://localhost:8787',
      DATABASE_URL: runtimeUrl,
      BETTER_AUTH_SECRET: 'integration-test-secret-with-enough-entropy-1234567890',
      OTP_MIN_RESPONSE_MS: '0',
      OTP_COOLDOWN_SECONDS: '0',
      OTP_HTTP_IP_LIMIT: '2',
      OTP_HTTP_GLOBAL_LIMIT: '100',
      OTP_HTTP_MAX_INFLIGHT: '4',
      OTP_HTTP_MAX_TRACKED_IPS: '64',
    });

    let challengeCalls = 0;
    const verifier: TurnstileVerifier = {
      async verify() {
        challengeCalls += 1;
        return true;
      },
    };
    const localMailer = new FakeMailer();
    const built = await buildApp({
      env,
      pool: runtime,
      mailer: localMailer,
      turnstile: verifier,
    });
    const localApp = built.app;
    await localApp.ready();

    try {
      const request = (headers: Record<string, string> = {}) =>
        localApp.inject({
          method: 'POST',
          url: '/api/otp/request',
          headers: { origin: env.publicOrigin, ...headers },
          payload: { email: 'abuse@example.com', turnstileToken: 'token' },
        });

      assert.equal((await request()).statusCode, 202);
      assert.equal((await request()).statusCode, 202);
      const deadline = Date.now() + 2_000;
      while (localMailer.messages.length < 2 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(localMailer.messages.length, 2);
      assert.equal(challengeCalls, 2);

      // Forged proxy headers must not create new per-client buckets.
      const blocked = await request({
        'x-forwarded-for': '198.51.100.7',
        'x-real-ip': '198.51.100.7',
        'cf-connecting-ip': '198.51.100.7',
      });
      assert.equal(blocked.statusCode, 429);
      assert.equal(blocked.json().error, 'RATE_LIMITED');
      assert.ok(blocked.headers['retry-after']);

      const blockedOther = await request({
        'x-forwarded-for': '198.51.100.8',
        'true-client-ip': '198.51.100.8',
      });
      assert.equal(blockedOther.statusCode, 429);

      assert.equal(challengeCalls, 2);
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(localMailer.messages.length, 2);
    } finally {
      await localApp.close();
    }
  });
});
