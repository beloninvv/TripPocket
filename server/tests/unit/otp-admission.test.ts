import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import Fastify from 'fastify';
import type { Pool } from 'pg';
import { parseEnv } from '../../src/config/env.js';
import type { AppContext } from '../../src/context.js';
import { AbuseGuard } from '../../src/http/abuse-guard.js';
import { registerOtpRoutes } from '../../src/routes/otp.js';

const env = parseEnv({
  NODE_ENV: 'test',
  AUTH_TEST_MODE: 'true',
  PUBLIC_ORIGIN: 'http://localhost:8787',
  DATABASE_URL: 'postgres://trippocket_app:secret@127.0.0.1:55432/trippocket',
  BETTER_AUTH_SECRET: 'admission-test-secret-with-enough-entropy-1234567890',
  OTP_MIN_RESPONSE_MS: '0',
});

describe('OTP admission at the HTTP layer', () => {
  it('returns 503 for excess concurrent work without calling Turnstile or mailer', async () => {
    let releaseVerifier: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseVerifier = resolve;
    });
    let verifierCalls = 0;
    let mailerCalls = 0;

    const ctx = {
      env,
      pool: { query: async () => ({ rows: [] }) } as unknown as Pool,
      auth: {
        api: { sendVerificationOTP: async () => undefined },
      } as unknown as AppContext['auth'],
      invitations: { access: async () => 'member' } as unknown as AppContext['invitations'],
      mailer: {
        sendOtp: async () => {
          mailerCalls += 1;
        },
      },
      turnstile: {
        async verify() {
          verifierCalls += 1;
          await gate;
          return false;
        },
      },
      rateLimiter: {
        consumeSend: async () => ({ allowed: true, reason: 'ok' }),
      } as unknown as AppContext['rateLimiter'],
      abuseGuard: new AbuseGuard({
        windowMs: 60_000,
        ipLimit: 100,
        globalLimit: 100,
        maxInflight: 1,
        maxTrackedIps: 64,
      }),
      syncGuard: {} as AppContext['syncGuard'],
    } as AppContext;

    const app = Fastify({ logger: false });
    registerOtpRoutes(app, ctx);
    await app.ready();

    try {
      const first = app.inject({
        method: 'POST',
        url: '/api/otp/request',
        headers: { origin: env.publicOrigin },
        payload: { email: 'person@example.com', turnstileToken: 'token' },
      });

      const deadline = Date.now() + 1_000;
      while (verifierCalls === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.equal(verifierCalls, 1);

      const busy = await app.inject({
        method: 'POST',
        url: '/api/otp/request',
        headers: {
          origin: env.publicOrigin,
          'x-forwarded-for': '198.51.100.99',
        },
        payload: { email: 'person@example.com', turnstileToken: 'token' },
      });
      assert.equal(busy.statusCode, 503);
      assert.equal(busy.json().error, 'AUTH_BUSY');
      assert.equal(busy.headers['retry-after'], '1');
      assert.equal(verifierCalls, 1, 'busy request must not reach Turnstile');
      assert.equal(mailerCalls, 0, 'busy request must not send mail');

      releaseVerifier();
      const completed = await first;
      assert.equal(completed.statusCode, 403);
      assert.equal(verifierCalls, 1);
    } finally {
      releaseVerifier();
      await app.close();
    }
  });
});
