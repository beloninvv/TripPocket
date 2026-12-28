import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { parseEnv } from '../../src/config/env.js';
import type { AppContext } from '../../src/context.js';
import { HttpError } from '../../src/http/errors.js';
import { registerSessionRoutes } from '../../src/routes/sessions.js';

type QueryResult = { rows: unknown[]; rowCount?: number | null };

function session() {
  return {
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
}

function makeContext(
  query: (sql: string, params?: unknown[]) => Promise<QueryResult>,
  signOutCalls: { count: number }
): AppContext {
  return {
    env: parseEnv({
      NODE_ENV: 'test',
      AUTH_TEST_MODE: 'true',
      PUBLIC_ORIGIN: 'http://localhost:8787',
      DATABASE_URL: 'postgres://trippocket_app:secret@127.0.0.1:55432/trippocket',
      BETTER_AUTH_SECRET: 'session-owner-test-secret-with-enough-entropy-1234567890',
    }),
    pool: { query } as unknown as Pool,
    auth: {
      api: {
        getSession: async () => session(),
        signOut: async () => {
          signOutCalls.count += 1;
          return new Response(null, { status: 200 });
        },
      },
    } as unknown as AppContext['auth'],
    invitations: {
      access: async () => 'member',
      isUserInvited: async () => true,
    } as unknown as AppContext['invitations'],
    mailer: { sendOtp: async () => undefined },
    turnstile: null,
    rateLimiter: {} as unknown as AppContext['rateLimiter'],
    abuseGuard: {} as unknown as AppContext['abuseGuard'],
    syncGuard: {} as unknown as AppContext['syncGuard'],
  };
}

async function withApp(
  query: (sql: string, params?: unknown[]) => Promise<QueryResult>,
  run: (app: FastifyInstance, signOutCalls: { count: number }) => Promise<void>
): Promise<void> {
  const app = Fastify({ logger: false });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof HttpError) {
      return reply
        .status(error.statusCode)
        .send({ ...(error.details ?? {}), error: error.code });
    }
    return reply.status(500).send({ error: 'INTERNAL_SERVER_ERROR' });
  });
  const signOutCalls = { count: 0 };
  registerSessionRoutes(app, makeContext(query, signOutCalls));
  await app.ready();
  try {
    await run(app, signOutCalls);
  } finally {
    await app.close();
  }
}

describe('session owner guard', () => {
  it('rejects a session revoke when the expected owner does not match', async () => {
    let queried = false;
    await withApp(
      async () => {
        queried = true;
        return { rows: [{ id: 'session_2' }], rowCount: 1 };
      },
      async (app) => {
        const response = await app.inject({
          method: 'POST',
          url: '/api/sessions/revoke',
          headers: { 'x-trippocket-owner': 'user_2' },
          payload: { sessionId: 'session_2' },
        });
        assert.equal(response.statusCode, 409);
        assert.equal(response.json().error, 'ACCOUNT_MISMATCH');
        assert.equal(queried, false);
      }
    );
  });

  it('rejects revoke-others when the expected owner does not match', async () => {
    let queried = false;
    await withApp(
      async () => {
        queried = true;
        return { rows: [], rowCount: 2 };
      },
      async (app) => {
        const response = await app.inject({
          method: 'POST',
          url: '/api/sessions/revoke-others',
          headers: { 'x-trippocket-owner': 'user_2' },
        });
        assert.equal(response.statusCode, 409);
        assert.equal(response.json().error, 'ACCOUNT_MISMATCH');
        assert.equal(queried, false);
      }
    );
  });

  it('rejects sign-out before revoking when the expected owner does not match', async () => {
    let queried = false;
    await withApp(
      async () => {
        queried = true;
        return { rows: [] };
      },
      async (app, signOutCalls) => {
        const response = await app.inject({
          method: 'POST',
          url: '/api/sign-out',
          headers: { 'x-trippocket-owner': 'user_2' },
        });
        assert.equal(response.statusCode, 409);
        assert.equal(response.json().error, 'ACCOUNT_MISMATCH');
        assert.equal(signOutCalls.count, 0);
        assert.equal(queried, false);
      }
    );
  });

  it('allows actions when the expected owner matches', async () => {
    await withApp(
      async (sql) => {
        if (sql.includes('DELETE FROM "session"') && sql.includes('id <>')) {
          return { rows: [], rowCount: 2 };
        }
        return { rows: [{ id: 'session_2' }], rowCount: 1 };
      },
      async (app, signOutCalls) => {
        const revoke = await app.inject({
          method: 'POST',
          url: '/api/sessions/revoke',
          headers: { 'x-trippocket-owner': 'user_1' },
          payload: { sessionId: 'session_2' },
        });
        assert.equal(revoke.statusCode, 204);

        const others = await app.inject({
          method: 'POST',
          url: '/api/sessions/revoke-others',
          headers: { 'x-trippocket-owner': 'user_1' },
        });
        assert.equal(others.statusCode, 200);
        assert.equal(others.json().revoked, 2);

        const out = await app.inject({
          method: 'POST',
          url: '/api/sign-out',
          headers: { 'x-trippocket-owner': 'user_1' },
        });
        assert.equal(out.statusCode, 204);
        assert.equal(signOutCalls.count, 1);
      }
    );
  });

  it('keeps older callers without the owner header working', async () => {
    await withApp(
      async () => ({ rows: [{ id: 'session_2' }], rowCount: 1 }),
      async (app) => {
        const response = await app.inject({
          method: 'POST',
          url: '/api/sessions/revoke',
          payload: { sessionId: 'session_2' },
        });
        assert.equal(response.statusCode, 204);
      }
    );
  });
});
