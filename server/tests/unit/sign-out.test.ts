import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { parseEnv } from '../../src/config/env.js';
import type { AppContext } from '../../src/context.js';
import { registerSessionRoutes } from '../../src/routes/sessions.js';

type FakeAuthApi = {
  getSession: (options: unknown) => Promise<unknown>;
  signOut: (options: unknown) => Promise<Response>;
};

const session = {
  session: {
    id: 'session_1',
    userId: 'user_1',
    createdAt: new Date(),
    updatedAt: new Date(),
    expiresAt: new Date(Date.now() + 60_000),
  },
  user: {
    id: 'user_1',
    email: 'person@example.com',
    name: 'Person',
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
};

function makeContext(api: FakeAuthApi): AppContext {
  return {
    env: parseEnv({
      NODE_ENV: 'test',
      AUTH_TEST_MODE: 'true',
      PUBLIC_ORIGIN: 'http://localhost:8787',
      DATABASE_URL: 'postgres://trippocket_app:secret@127.0.0.1:55432/trippocket',
      BETTER_AUTH_SECRET: 'sign-out-test-secret-with-enough-entropy-1234567890',
    }),
    pool: { query: async () => ({ rows: [] }) } as unknown as Pool,
    auth: { api } as unknown as AppContext['auth'],
    invitations: {
      access: async () => 'member',
      isUserInvited: async () => true,
    } as unknown as AppContext['invitations'],
    mailer: { sendOtp: async () => undefined },
    turnstile: null,
    rateLimiter: {} as unknown as AppContext['rateLimiter'],
    abuseGuard: {} as unknown as AppContext['abuseGuard'],
    syncGuard: {} as AppContext['syncGuard'],
  };
}

async function withApp(
  api: FakeAuthApi,
  run: (app: FastifyInstance) => Promise<void>
): Promise<void> {
  const app = Fastify({ logger: false });
  registerSessionRoutes(app, makeContext(api));
  await app.ready();
  try {
    await run(app);
  } finally {
    await app.close();
  }
}

function signOut(app: FastifyInstance) {
  return app.inject({
    method: 'POST',
    url: '/api/sign-out',
    headers: {
      origin: 'http://localhost:8787',
      cookie: 'session_token=token',
    },
  });
}

const okSignOut = async () =>
  new Response('{}', {
    status: 200,
    headers: { 'set-cookie': 'session_token=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax' },
  });

describe('sign-out failure handling', () => {
  it('returns a retryable error and keeps the cookie when revocation throws', async () => {
    await withApp(
      {
        getSession: async () => session,
        signOut: async () => {
          throw new Error('simulated database outage');
        },
      },
      async (app) => {
        const response = await signOut(app);
        assert.equal(response.statusCode, 503);
        assert.equal(response.json().error, 'SIGN_OUT_UNAVAILABLE');
        assert.ok(response.headers['retry-after']);
        assert.equal(response.headers['set-cookie'], undefined);
      }
    );
  });

  it('returns a retryable error when Better Auth answers non-OK', async () => {
    await withApp(
      {
        getSession: async () => session,
        signOut: async () => new Response('{}', { status: 500 }),
      },
      async (app) => {
        const response = await signOut(app);
        assert.equal(response.statusCode, 503);
        assert.equal(response.json().error, 'SIGN_OUT_UNAVAILABLE');
        assert.ok(response.headers['retry-after']);
        assert.equal(response.headers['set-cookie'], undefined);
      }
    );
  });

  it('revokes an existing session and clears the cookie on success', async () => {
    await withApp(
      { getSession: async () => session, signOut: okSignOut },
      async (app) => {
        const response = await signOut(app);
        assert.equal(response.statusCode, 204);
        const cookies = response.headers['set-cookie'];
        const values = Array.isArray(cookies) ? cookies.map(String) : [String(cookies)];
        assert.ok(values.some((value) => value.startsWith('session_token=')));
        assert.ok(values.some((value) => value.includes('Max-Age=0')));
      }
    );
  });

  it('treats an expired or missing session as idempotent success', async () => {
    await withApp(
      {
        getSession: async () => null,
        signOut: async () => {
          throw new Error('no session to revoke');
        },
      },
      async (app) => {
        assert.equal((await signOut(app)).statusCode, 204);
      }
    );
  });

  it('does not report success when the session state cannot be determined', async () => {
    await withApp(
      {
        getSession: async () => {
          throw new Error('database unavailable');
        },
        signOut: okSignOut,
      },
      async (app) => {
        const response = await signOut(app);
        assert.equal(response.statusCode, 503);
        assert.ok(response.headers['retry-after']);
      }
    );
  });
});
