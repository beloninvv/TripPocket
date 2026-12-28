import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { parseEnv, type Env, type TurnstileConfig } from '../../src/config/env.js';
import type { AppContext } from '../../src/context.js';
import { registerAuthConfigRoute } from '../../src/routes/auth-config.js';

const baseEnv = parseEnv({
  NODE_ENV: 'test',
  AUTH_TEST_MODE: 'true',
  PUBLIC_ORIGIN: 'http://localhost:8787',
  DATABASE_URL: 'postgres://trippocket_app:secret@127.0.0.1:55432/trippocket',
  BETTER_AUTH_SECRET: 'auth-config-test-secret-with-enough-entropy-1234567890',
});

const widget: TurnstileConfig = {
  siteKey: 'public-site-key',
  secretKey: 'private-secret-key',
  expectedHostname: 'localhost',
  expectedAction: 'trippocket-otp',
  timeoutMs: 5_000,
};

function makeContext(env: Env, turnstile: TurnstileConfig | null): AppContext {
  return {
    env,
    pool: { query: async () => ({ rows: [] }) } as unknown as Pool,
    auth: { api: {} } as unknown as AppContext['auth'],
    invitations: { registrationOpen: async () => false } as unknown as AppContext['invitations'],
    mailer: { sendOtp: async () => undefined },
    turnstile: turnstile
      ? ({ verify: async () => true } as unknown as AppContext['turnstile'])
      : null,
    rateLimiter: {} as unknown as AppContext['rateLimiter'],
    abuseGuard: {} as unknown as AppContext['abuseGuard'],
    syncGuard: {} as unknown as AppContext['syncGuard'],
  };
}

async function withApp(
  env: Env,
  turnstile: TurnstileConfig | null,
  run: (app: FastifyInstance) => Promise<void>
): Promise<void> {
  const app = Fastify({ logger: false });
  registerAuthConfigRoute(app, makeContext(env, turnstile));
  await app.ready();
  try {
    await run(app);
  } finally {
    await app.close();
  }
}

describe('GET /api/auth-config', () => {
  it('omits the challenge in explicit test mode without a public widget', async () => {
    await withApp(baseEnv, null, async (app) => {
      const response = await app.inject({ method: 'GET', url: '/api/auth-config' });
      assert.equal(response.statusCode, 200);
      assert.deepEqual(response.json(), {
        registrationOpen: false,
        testEnvironment: true,
        challengeRequired: false,
        siteKey: null,
        action: 'trippocket-otp',
      });
      assert.equal(response.body.includes('private-secret-key'), false);
    });
  });

  it('returns only the public widget settings when configured', async () => {
    const env = { ...baseEnv, turnstile: widget };
    await withApp(env, widget, async (app) => {
      const response = await app.inject({ method: 'GET', url: '/api/auth-config' });
      assert.equal(response.statusCode, 200);
      assert.deepEqual(response.json(), {
        registrationOpen: false,
        testEnvironment: true,
        challengeRequired: true,
        siteKey: 'public-site-key',
        action: 'trippocket-otp',
      });
      assert.equal(response.body.includes('private-secret-key'), false);
      assert.equal(response.body.includes('secretKey'), false);
    });
  });

  it('fails closed outside explicit test mode even if no verifier is injected', async () => {
    const env: Env = {
      ...baseEnv,
      nodeEnv: 'production',
      isProduction: true,
      isTest: false,
      authTestMode: false,
      turnstile: null,
    };
    await withApp(env, null, async (app) => {
      const response = await app.inject({ method: 'GET', url: '/api/auth-config' });
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().challengeRequired, true);
    });
  });
});
