import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { parseEnv } from '../../src/config/env.js';
import type { AppContext } from '../../src/context.js';
import { AbuseGuard } from '../../src/http/abuse-guard.js';
import { registerOtpRoutes } from '../../src/routes/otp.js';

const MIN_RESPONSE_MS = 150;
// Allow a little scheduling jitter while still failing the old behaviour
// (which flushed the response in roughly 1-5 ms).
const MIN_ACCEPTABLE_MS = 130;

function testEnv() {
  return parseEnv({
    NODE_ENV: 'test',
    AUTH_TEST_MODE: 'true',
    PUBLIC_ORIGIN: 'http://localhost:8787',
    DATABASE_URL: 'postgres://trippocket_app:secret@127.0.0.1:55432/trippocket',
    BETTER_AUTH_SECRET: 'timing-test-secret-with-enough-entropy-1234567890',
    OTP_MIN_RESPONSE_MS: String(MIN_RESPONSE_MS),
  });
}

function makeContext(options: {
  invited: boolean;
  verifyResponse?: () => Response;
}): AppContext {
  const env = testEnv();
  return {
    env,
    pool: {
      query: async () => ({
        rows: [
          {
            id: 'user_1',
            email: 'person@example.com',
            name: 'Person',
            emailVerified: true,
            image: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      }),
    } as unknown as Pool,
    auth: {
      api: {
        sendVerificationOTP: async () => undefined,
        signInEmailOTP: async () =>
          options.verifyResponse?.() ?? new Response('{}', { status: 200 }),
      },
    } as unknown as AppContext['auth'],
    invitations: {
      access: async () => options.invited ? 'member' : 'denied',
      isUserInvited: async () => true,
    } as unknown as AppContext['invitations'],
    mailer: {
      sendOtp: async () => undefined,
    },
    turnstile: null,
    rateLimiter: {
      consumeSend: async () => ({ allowed: true, reason: 'ok' }),
      reserveVerify: async () => ({ allowed: true, reason: 'ok', attemptId: '1' }),
      recordVerifyResult: async () => undefined,
    } as unknown as AppContext['rateLimiter'],
    abuseGuard: new AbuseGuard({
      windowMs: 60_000,
      ipLimit: 1_000,
      globalLimit: 1_000,
      maxInflight: 100,
      maxTrackedIps: 64,
    }),
    syncGuard: {} as AppContext['syncGuard'],
  };
}

async function withApp(
  ctx: AppContext,
  run: (app: FastifyInstance) => Promise<void>
): Promise<void> {
  const app = Fastify({ logger: false });
  registerOtpRoutes(app, ctx);
  await app.ready();
  try {
    await run(app);
  } finally {
    await app.close();
  }
}

async function measure(
  app: FastifyInstance,
  url: string,
  payload: Record<string, unknown>
): Promise<{ statusCode: number; elapsed: number; headers: Record<string, unknown> }> {
  const startedAt = Date.now();
  const response = await app.inject({
    method: 'POST',
    url,
    headers: { origin: 'http://localhost:8787' },
    payload,
  });
  return {
    statusCode: response.statusCode,
    elapsed: Date.now() - startedAt,
    headers: response.headers,
  };
}

describe('OTP response timing floor', () => {
  it('delays the invited OTP request response until the floor elapses', async () => {
    await withApp(makeContext({ invited: true }), async (app) => {
      const result = await measure(app, '/api/otp/request', {
        email: 'person@example.com',
      });
      assert.equal(result.statusCode, 202);
      assert.ok(
        result.elapsed >= MIN_ACCEPTABLE_MS,
        `invited response returned in ${result.elapsed} ms`
      );
    });
  });

  it('applies the same floor to an uninvited address', async () => {
    await withApp(makeContext({ invited: false }), async (app) => {
      const result = await measure(app, '/api/otp/request', {
        email: 'stranger@example.com',
      });
      assert.equal(result.statusCode, 202);
      assert.ok(
        result.elapsed >= MIN_ACCEPTABLE_MS,
        `uninvited response returned in ${result.elapsed} ms`
      );
    });
  });

  it('delays a successful verification response until the floor elapses', async () => {
    await withApp(
      makeContext({
        invited: true,
        verifyResponse: () =>
          new Response('{}', {
            status: 200,
            headers: {
              'set-cookie': 'session_token=token; Path=/; HttpOnly; SameSite=Lax',
            },
          }),
      }),
      async (app) => {
        const result = await measure(app, '/api/otp/verify', {
          email: 'person@example.com',
          otp: '12345678',
        });
        assert.equal(result.statusCode, 200);
        assert.ok(result.headers['set-cookie']);
        assert.ok(
          result.elapsed >= MIN_ACCEPTABLE_MS,
          `successful verify returned in ${result.elapsed} ms`
        );
      }
    );
  });

  it('delays a generic verification rejection until the floor elapses', async () => {
    await withApp(
      makeContext({
        invited: true,
        verifyResponse: () => new Response('{}', { status: 400 }),
      }),
      async (app) => {
        const result = await measure(app, '/api/otp/verify', {
          email: 'person@example.com',
          otp: '00000000',
        });
        assert.equal(result.statusCode, 401);
        assert.deepEqual(result.headers['set-cookie'], undefined);
        assert.ok(
          result.elapsed >= MIN_ACCEPTABLE_MS,
          `rejected verify returned in ${result.elapsed} ms`
        );
      }
    );
  });
});
