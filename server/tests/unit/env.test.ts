import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EnvValidationError, parseEnv } from '../../src/config/env.js';

const baseTestEnv = {
  NODE_ENV: 'test',
  AUTH_TEST_MODE: 'true',
  PUBLIC_ORIGIN: 'http://localhost:8787',
  DATABASE_URL: 'postgres://trippocket_app:secret@127.0.0.1:55432/trippocket',
  BETTER_AUTH_SECRET: 'test-secret-with-enough-entropy-1234567890',
};

function expectInvalid(env: Record<string, string | undefined>, variable: string): void {
  assert.throws(
    () => parseEnv(env),
    (error: unknown) => {
      assert.ok(error instanceof EnvValidationError);
      assert.ok(
        error.variables.includes(variable),
        `expected ${variable} in ${error.variables.join(', ')}`
      );
      return true;
    }
  );
}

describe('parseEnv', () => {
  it('accepts a loopback test configuration without external services', () => {
    const env = parseEnv(baseTestEnv);
    assert.equal(env.nodeEnv, 'test');
    assert.equal(env.publicOrigin, 'http://localhost:8787');
    assert.equal(env.smtp, null);
    assert.equal(env.turnstile, null);
    assert.equal(env.secureCookies, false);
    assert.deepEqual(env.trustedProxyCidrs, []);
  });

  it('rejects AUTH_TEST_MODE outside NODE_ENV=test', () => {
    expectInvalid({ ...baseTestEnv, NODE_ENV: 'development' }, 'AUTH_TEST_MODE');
  });

  it('rejects a non-exact PUBLIC_ORIGIN', () => {
    expectInvalid({ ...baseTestEnv, PUBLIC_ORIGIN: 'http://localhost:8787/' }, 'PUBLIC_ORIGIN');
  });

  it('requires https and external services in production', () => {
    const prodEnv = {
      ...baseTestEnv,
      NODE_ENV: 'production',
      AUTH_TEST_MODE: 'false',
      PUBLIC_ORIGIN: 'http://example.com',
    };
    assert.throws(
      () => parseEnv(prodEnv),
      (error: unknown) => {
        assert.ok(error instanceof EnvValidationError);
        for (const variable of ['PUBLIC_ORIGIN', 'SMTP_HOST', 'SMTP_FROM', 'TURNSTILE_SITE_KEY']) {
          assert.ok(error.variables.includes(variable), `missing ${variable}`);
        }
        return true;
      }
    );
  });

  it('rejects placeholder secrets in production', () => {
    const prodEnv = {
      NODE_ENV: 'production',
      AUTH_TEST_MODE: 'false',
      PUBLIC_ORIGIN: 'https://trippocket.example',
      DATABASE_URL: 'postgres://trippocket_app:secret@127.0.0.1:55432/trippocket',
      BETTER_AUTH_SECRET: 'CHANGE_ME_GENERATE_A_RANDOM_SECRET_AT_LEAST_32_CHARS',
      SMTP_HOST: 'smtp.example',
      SMTP_FROM: 'no-reply@trippocket.example',
      TURNSTILE_SITE_KEY: 'site-key',
      TURNSTILE_SECRET_KEY: 'secret-key',
      TURNSTILE_EXPECTED_HOSTNAME: 'trippocket.example',
    };
    expectInvalid(prodEnv, 'BETTER_AUTH_SECRET');
  });

  it('rejects wildcard trusted proxies', () => {
    expectInvalid({ ...baseTestEnv, TRUSTED_PROXY_CIDRS: '0.0.0.0/0' }, 'TRUSTED_PROXY_CIDRS');
    expectInvalid({ ...baseTestEnv, TRUSTED_PROXY_CIDRS: '::/0' }, 'TRUSTED_PROXY_CIDRS');
    expectInvalid({ ...baseTestEnv, TRUSTED_PROXY_CIDRS: '*' }, 'TRUSTED_PROXY_CIDRS');
  });

  it('accepts explicit proxy CIDRs', () => {
    const env = parseEnv({
      ...baseTestEnv,
      TRUSTED_PROXY_CIDRS: '127.0.0.1,10.0.0.0/8',
    });
    assert.deepEqual(env.trustedProxyCidrs, ['127.0.0.1', '10.0.0.0/8']);
  });

  it('rejects a public bind without explicit opt-in in production', () => {
    expectInvalid(
      {
        NODE_ENV: 'production',
        AUTH_TEST_MODE: 'false',
        HOST: '0.0.0.0',
        PUBLIC_ORIGIN: 'https://trippocket.example',
        DATABASE_URL: 'postgres://trippocket_app:secret@127.0.0.1:55432/trippocket',
        BETTER_AUTH_SECRET: 'a-very-long-production-secret-value-123456',
        SMTP_HOST: 'smtp.example',
        SMTP_FROM: 'no-reply@trippocket.example',
        TURNSTILE_SITE_KEY: 'site-key',
        TURNSTILE_SECRET_KEY: 'turnstile-secret',
        TURNSTILE_EXPECTED_HOSTNAME: 'trippocket.example',
      },
      'HOST'
    );
  });

  it('rejects the postgres superuser as the runtime role in production', () => {
    expectInvalid(
      {
        ...baseTestEnv,
        NODE_ENV: 'production',
        AUTH_TEST_MODE: 'false',
        PUBLIC_ORIGIN: 'https://trippocket.example',
        DATABASE_URL: 'postgres://postgres:secret@127.0.0.1:55432/trippocket',
        SMTP_HOST: 'smtp.example',
        SMTP_FROM: 'no-reply@trippocket.example',
        TURNSTILE_SITE_KEY: 'site-key',
        TURNSTILE_SECRET_KEY: 'turnstile-secret',
        TURNSTILE_EXPECTED_HOSTNAME: 'trippocket.example',
      },
      'DATABASE_URL'
    );
  });

  it('rejects the same role for migration and runtime in production', () => {
    expectInvalid(
      {
        ...baseTestEnv,
        NODE_ENV: 'production',
        AUTH_TEST_MODE: 'false',
        PUBLIC_ORIGIN: 'https://trippocket.example',
        DATABASE_URL: 'postgres://trippocket_app:secret@127.0.0.1:55432/trippocket',
        MIGRATION_DATABASE_URL:
          'postgres://trippocket_app:secret@127.0.0.1:55432/trippocket',
        SMTP_HOST: 'smtp.example',
        SMTP_FROM: 'no-reply@trippocket.example',
        TURNSTILE_SITE_KEY: 'site-key',
        TURNSTILE_SECRET_KEY: 'turnstile-secret',
        TURNSTILE_EXPECTED_HOSTNAME: 'trippocket.example',
      },
      'MIGRATION_DATABASE_URL'
    );
  });

  it('uses bounded early-abuse defaults and validates overrides', () => {
    const env = parseEnv(baseTestEnv);
    assert.deepEqual(env.otp.http, {
      windowSeconds: 60,
      ipLimit: 30,
      globalLimit: 300,
      maxInflight: 16,
      maxTrackedIps: 4_096,
    });

    expectInvalid({ ...baseTestEnv, OTP_HTTP_IP_LIMIT: '0' }, 'OTP_HTTP_IP_LIMIT');
    expectInvalid(
      { ...baseTestEnv, OTP_HTTP_MAX_INFLIGHT: '0' },
      'OTP_HTTP_MAX_INFLIGHT'
    );
    expectInvalid(
      { ...baseTestEnv, OTP_HTTP_MAX_TRACKED_IPS: '1' },
      'OTP_HTTP_MAX_TRACKED_IPS'
    );
  });

  it('marks session cookies secure only for an HTTPS public origin', () => {
    assert.equal(parseEnv(baseTestEnv).secureCookies, false);
    assert.equal(
      parseEnv({ ...baseTestEnv, PUBLIC_ORIGIN: 'https://localhost:8787' }).secureCookies,
      true
    );
  });
});
