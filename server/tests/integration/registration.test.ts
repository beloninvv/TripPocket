import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { after, before, beforeEach, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { buildApp, type BuildAppResult } from '../../src/app.js';
import type { OtpMessage, SignupNotice } from '../../src/auth/mailer.js';
import { OtpRateLimiter } from '../../src/auth/rate-limit.js';
import { parseEnv } from '../../src/config/env.js';
import { runMigrations } from '../../src/db/migrate.js';
import { assertDisposableTestDatabase } from '../helpers/test-database.js';

const { TEST_MIGRATION_DATABASE_URL: db, TEST_DATABASE_URL: runtime } = process.env;
const origin = 'https://app.trippocket.test';
const owner = 'owner@example.org';
const friend = 'alice@example.org';

describe('Open registration on an isolated database', { skip: !db && !runtime }, () => {
  let admin: Pool;
  let pool: Pool;
  let api: BuildAppResult;
  const otp: OtpMessage[] = [];
  const sent: SignupNotice[] = [];
  let sendFailure: unknown;

  function cli(args: string[], input = '', exit = 0) {
    const run = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli/admin.ts', ...args], {
      encoding: 'utf8', input, env: {
        PATH: process.env.PATH, NODE_ENV: 'test', DATABASE_URL: runtime,
        ADMIN_DATABASE_URL: db, ENV_FILE: '/dev/null',
      },
    });
    assert.equal(run.status, exit, run.stderr);
    assert.ok(!run.stdout.includes(owner));
    return run.stdout;
  }

  async function checkUntil(fn: () => boolean | Promise<boolean>) {
    for (let i = 0; i < 100; i++) {
      if (await fn()) return;
      await delay(20);
    }
    assert.fail('Expected asynchronous delivery state was not reached');
  }

  function post(path: string, payload: object) {
    return api.app.inject({ method: 'POST', url: '/api/otp/' + path, headers: { origin }, payload });
  }
  const request = (email: string) => post('request', {
    email, turnstileToken: 'challenge-ok', signupNotice: 'email-v1',
  });
  const verify = (email: string, code: string) => post('verify', { email, otp: code, signupNotice: 'email-v1' });

  async function getCode(email: string) {
    const prior = otp.length;
    assert.equal((await request(email)).statusCode, 202);
    await checkUntil(() => otp.length === prior + 1);
    return otp[prior]!.otp;
  }

  async function login(email: string) {
    const res = await verify(email, await getCode(email));
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().user.email, email.toLowerCase());
    const cookie = res.cookies.map(c => c.name + '=' + c.value).join('; ');
    assert.ok(cookie);
    return cookie;
  }

  async function state() {
    return (await admin.query('SELECT state FROM signup_notices WHERE user_id != $1', ['owner'])).rows[0]?.state;
  }

  before(async () => {
    const targets = assertDisposableTestDatabase(runtime, db);
    await runMigrations({ connectionString: targets.migrationUrl, sslMode: 'disable', sslCaPath: null });
    admin = new Pool({ connectionString: targets.migrationUrl });
    pool = new Pool({ connectionString: targets.runtimeUrl });
  });

  beforeEach(async () => {
    await api?.app.close();
    await admin.query('TRUNCATE "user", allowed_emails, blocked_emails, otp_send_events, otp_verify_events, verification CASCADE');
    await admin.query(`INSERT INTO "user"(id, email, name, "emailVerified") VALUES ('owner', $1,'Owner',true)`, [owner]);
    await admin.query('INSERT INTO allowed_emails(email) VALUES ($1)', [owner]);
    await admin.query('INSERT INTO signup_notices(user_id,state) VALUES ($1,$2)', ['owner','skip']);
    otp.length = sent.length = 0;
    sendFailure = undefined;
    const env = parseEnv({
      NODE_ENV: 'test', AUTH_TEST_MODE: 'true', PUBLIC_ORIGIN: origin, LOG_LEVEL: 'fatal',
      DATABASE_URL: runtime, BETTER_AUTH_SECRET: 'test-only-fake-sign-up-secret-non-production',
      OTP_COOLDOWN_SECONDS: '0', OTP_MIN_RESPONSE_MS: '0',
      TURNSTILE_SITE_KEY: 'sitekey', TURNSTILE_SECRET_KEY: 'test-widget-secret',
      TURNSTILE_EXPECTED_HOSTNAME: new URL(origin).hostname,
    });
    api = await buildApp({
      env, pool, turnstile: { verify: async token => token === 'challenge-ok' },
      mailer: {
        async sendOtp(message) { otp.push(message); },
        async sendSignupNotice(notice) {
          sent.push(notice);
          if (sendFailure) throw sendFailure;
        },
      },
    });
    await api.app.ready();
  });

  after(async () => {
    await api?.app.close();
    await pool?.end();
    await admin?.end();
  });

  it('only a verified operator can enable the matching origin, without an HTTP admin API', async () => {
    const config = () => api.app.inject({ method: 'GET', url: '/api/auth-config' });
    assert.equal((await config()).json().registrationOpen, false);
    assert.equal((await request(friend)).statusCode, 202);
    assert.equal(otp.length, 0);
    cli(['registration', 'open', origin], friend, 1);
    cli(['registration', 'open', 'http://example.org'], owner, 2);
    for (const table of ['signup_notices', 'blocked_emails', 'registration_policy']) {
      await assert.rejects(pool.query('SELECT * FROM ' + table), { code: '42501' });
      await assert.rejects(pool.query('DELETE FROM ' + table), { code: '42501' });
    }
    assert.equal(JSON.parse(cli(['registration', 'open', origin], owner)).open, true);
    const res = await config();
    assert.equal(res.json().registrationOpen, true);
    assert.equal(res.json().challengeRequired, true);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.ok(!res.body.includes(owner));
    assert.equal((await pool.query("SELECT app_email_access($1,'https://different.test') AS a", [friend])).rows[0].a, 'denied');
    assert.equal((await api.app.inject({ method: 'POST', url: '/api/registration/open', headers: { origin } })).statusCode, 404);
    await login(owner);
    assert.equal(sent.length, 0);
  });

  it('requires challenge and notice, verifies the code once and only notifies the owner on first sign-in', async () => {
    cli(['registration', 'open', origin], owner);
    assert.equal((await post('request', { email: friend, signupNotice: 'email-v1' })).statusCode, 403);
    assert.equal((await post('request', { email: friend, turnstileToken: 'challenge-ok' })).statusCode, 202);
    assert.equal(otp.length, 0);
    const code = await getCode('Alice@EXAMPLE.org');
    assert.equal(sent.length, 0);
    assert.notEqual((await verify(friend, code === '00000000' ? '11111111' : '00000000')).statusCode, 200);
    assert.notEqual((await post('verify', { email: friend, otp: code })).statusCode, 200);
    assert.equal(sent.length, 0);
    assert.equal((await admin.query('SELECT id FROM "user" WHERE email=$1', [friend])).rowCount, 0);
    const results = await Promise.all([verify(friend, code), verify(friend, code)]);
    assert.equal(results.filter(r => r.statusCode === 200).length, 1);
    await checkUntil(async () => await state() === 'sent');
    assert.equal(sent.length, 1);
    assert.deepEqual(Object.keys(sent[0]!).sort(), ['address', 'noticeId', 'recipient']);
    assert.equal(sent[0]!.address, friend);
    assert.equal(sent[0]!.recipient, owner);
    assert.ok(!JSON.stringify(sent).includes(code));
    assert.ok(!results.some(r => r.body.includes(owner)));
    await login(friend);
    assert.equal(sent.length, 1);
    assert.equal(JSON.parse(cli(['registration', 'status'])).sent, '1');
    assert.equal((await admin.query("SELECT count(*) FROM allowed_emails WHERE created_by='self-signup'")).rows[0].count, '1');
  });

  it('can pause enrollment mid-flow without cutting off members, and revocation survives reopening', async () => {
    cli(['registration', 'open', origin], owner);
    const cookie = await login(friend);
    const me = () => api.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
    const newAddress = 'later@example.org';
    const pending = await getCode(newAddress);
    cli(['registration', 'close']);
    assert.notEqual((await verify(newAddress, pending)).statusCode, 200);
    assert.equal((await me()).statusCode, 200);
    await login(friend);
    cli(['invite','remove',friend]);
    cli(['registration', 'open', origin], owner);
    assert.equal((await me()).statusCode, 401);
    const count = otp.length;
    await request(friend);
    assert.equal(otp.length, count);
    cli(['invite','add',friend]);
    await login(friend);
    assert.equal(sent.length, 1);
  });

  it('holds back the rest of the shared daily mail budget for existing members', async () => {
    const limiter = new OtpRateLimiter(pool, api.ctx.env.otp);
    const send = (i: number) => limiter.consumeSend('person' + i + '@example.org', '192.0.2.' + (1+i), true);
    const decisions = await Promise.all(Array.from({ length: 60 }, (_, i) => send(i)));
    assert.equal(decisions.filter(d => d.allowed).length, 50);
    assert.equal((await limiter.consumeSend(owner, '192.0.2.90')).allowed, true);
  });

  it('uses tighter address and IP limits for new signups without changing member limits', async () => {
    const limiter = new OtpRateLimiter(pool, api.ctx.env.otp);
    const ip = '192.0.2.10';
    const sameEmail = await Promise.all(Array.from({ length: 5 }, () => limiter.consumeSend(friend, ip, true)));
    assert.equal(sameEmail.filter(d => d.allowed).length, 3);
    const sameIp = await Promise.all(Array.from({ length: 10 }, (_, n) =>
      limiter.consumeSend('person' + n + '@example.org', ip, true)));
    assert.equal(sameIp.filter(d => d.allowed).length, 7);
    assert.equal((await limiter.consumeSend(owner, ip)).allowed, true);
  });

  it('only seeds restored members after the operator and origin are accepted', async () => {
    await admin.query('DELETE FROM signup_notices');
    await admin.query(`INSERT INTO "user"(id, email, name, "emailVerified")
      VALUES ('restored', $1, 'Member', true), ('incomplete', 'incomplete@example.org','Pending',true)`, [friend]);
    await admin.query('INSERT INTO allowed_emails(email) VALUES ($1)', [friend]);
    cli(['registration', 'open', origin], 'missing@example.org', 1);
    assert.equal((await admin.query('SELECT * FROM signup_notices')).rowCount, 0);
    cli(['registration', 'open', origin], owner);
    assert.equal((await admin.query("SELECT * FROM signup_notices WHERE state = 'skip'")).rowCount, 2);
    cli(['registration', 'open', origin], friend, 1);
    cli(['registration', 'open', 'https://other.example.org'], owner, 1);
    await login(friend);
    assert.equal(sent.length, 0);
    await login('incomplete@example.org');
    await checkUntil(() => sent.length === 1);
    assert.equal(sent[0]!.recipient, owner);
    cli(['invite', 'remove', owner]);
    assert.equal(JSON.parse(cli(['registration', 'status'])).open, false);
  });

  it('retries explicit SMTP deferrals without repeating a completed delivery', async () => {
    cli(['registration', 'open', origin], owner);
    sendFailure = { responseCode: 451 };
    await login(friend);
    await checkUntil(async () => (await state()) === 'pending' && sent.length === 1);
    sendFailure = undefined;
    await admin.query("UPDATE signup_notices SET next_attempt = now() WHERE state = 'pending'");
    const queue = api.ctx.signupNotices!;
    await Promise.all([queue.drain(), queue.drain()]);
    assert.equal(sent.length, 2);
    assert.equal(sent[0]!.noticeId, sent[1]!.noticeId);
    assert.equal(await state(), 'sent');
  });

  it('keeps the session when SMTP is ambiguous and never automatically resends', async () => {
    cli(['registration', 'open', origin], owner);
    sendFailure = new Error('test disconnection');
    await login(friend);
    await checkUntil(async () => await state() === 'failed');
    await login(friend);
    await api.ctx.signupNotices!.drain();
    assert.equal(sent.length, 1);
  });
});
