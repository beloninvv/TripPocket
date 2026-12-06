import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { HttpError } from '../http/errors.js';
import {
  publicSession,
  publicUser,
  requireSession,
  type AuthenticatedSession,
} from '../http/session.js';
import { applySetCookies, toWebHeaders } from '../http/web.js';

const revokeSessionSchema = z.object({
  sessionId: z.string().min(1).max(255),
});

type SessionRow = {
  id: string;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
};

/**
 * The client knows which account it has open. If it sends that owner id, an
 * action that targets the current session must not silently act on a different
 * account after a cookie swap (TOCTOU across account changes). The header is
 * optional for older callers.
 */
function assertExpectedOwner(request: FastifyRequest, ownerId: string): void {
  const raw = request.headers['x-trippocket-owner'];
  const expected = Array.isArray(raw) ? raw[0] : raw;
  if (expected !== undefined && expected !== '' && expected !== ownerId) {
    throw new HttpError(409, 'ACCOUNT_MISMATCH');
  }
}

export function registerSessionRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/me', async (request: FastifyRequest, reply: FastifyReply) => {
    const result = await requireSession(ctx, request);
    return reply.send({
      user: publicUser(result.user),
      session: publicSession(result.session),
    });
  });

  // Read-only compatibility endpoint for callers that expect the Better Auth
  // get-session shape. No other Better Auth HTTP routes are mounted.
  app.get('/api/auth/get-session', async (request: FastifyRequest, reply: FastifyReply) => {
    const result = (await ctx.auth.api.getSession({
      headers: toWebHeaders(request),
    })) as AuthenticatedSession | null;

    if (!result?.session?.id || !result.user?.id) {
      return reply.send(null);
    }

    const invited = await ctx.invitations.isUserInvited(result.user.id);
    if (!invited) {
      await ctx.pool.query('DELETE FROM "session" WHERE id = $1', [result.session.id]);
      return reply.send(null);
    }

    return reply.send({
      session: publicSession(result.session),
      user: publicUser(result.user),
    });
  });

  app.get('/api/sessions', async (request: FastifyRequest, reply: FastifyReply) => {
    const result = await requireSession(ctx, request);
    assertExpectedOwner(request, result.user.id);
    const sessions = await ctx.pool.query<SessionRow>(
      `SELECT id, "createdAt", "updatedAt", "expiresAt", "ipAddress", "userAgent"
         FROM "session"
        WHERE "userId" = $1
          AND "expiresAt" > now()
        ORDER BY "createdAt" DESC`,
      [result.user.id]
    );

    return reply.send({
      currentSessionId: result.session.id,
      sessions: sessions.rows.map((session) =>
        publicSession(session as unknown as AuthenticatedSession['session'])
      ),
    });
  });

  app.post('/api/sessions/revoke', async (request: FastifyRequest, reply: FastifyReply) => {
    const result = await requireSession(ctx, request);
    assertExpectedOwner(request, result.user.id);

    const parsed = revokeSessionSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new HttpError(400, 'INVALID_REQUEST');
    }

    if (parsed.data.sessionId === result.session.id) {
      throw new HttpError(400, 'CANNOT_REVOKE_CURRENT_SESSION');
    }

    const deleted = await ctx.pool.query(
      `DELETE FROM "session"
        WHERE id = $1
          AND "userId" = $2
        RETURNING id`,
      [parsed.data.sessionId, result.user.id]
    );

    if (deleted.rowCount === 0) {
      throw new HttpError(404, 'SESSION_NOT_FOUND');
    }

    return reply.status(204).send();
  });

  app.post('/api/sessions/revoke-others', async (request: FastifyRequest, reply: FastifyReply) => {
    const result = await requireSession(ctx, request);
    assertExpectedOwner(request, result.user.id);
    const deleted = await ctx.pool.query(
      `DELETE FROM "session"
        WHERE "userId" = $1
          AND id <> $2`,
      [result.user.id, result.session.id]
    );

    return reply.send({ revoked: deleted.rowCount ?? 0 });
  });

  app.post('/api/sign-out', async (request: FastifyRequest, reply: FastifyReply) => {
    // Distinguish "there was no session" (idempotent success) from "the
    // session could not be revoked because the database failed". The latter
    // must not clear the cookie or pretend the server session is gone.
    let existing: AuthenticatedSession | null;
    try {
      existing = (await ctx.auth.api.getSession({
        headers: toWebHeaders(request),
      })) as AuthenticatedSession | null;
    } catch (error) {
      request.log.warn(
        {
          event: 'sign_out_session_lookup_failed',
          errorName: error instanceof Error ? error.name : 'UnknownError',
        },
        'Could not determine sign-out session state'
      );
      reply.header('retry-after', '5');
      return reply.status(503).send({ error: 'SIGN_OUT_UNAVAILABLE' });
    }

    if (existing?.session?.id && existing.user?.id) {
      assertExpectedOwner(request, existing.user.id);
    }

    if (!existing?.session?.id) {
      // No server session: sign-out is already complete. Still try to clear a
      // stale cookie, but a failure here cannot leave a live session behind.
      try {
        const response = await ctx.auth.api.signOut({
          headers: toWebHeaders(request),
          asResponse: true,
        });
        applySetCookies(reply, response.headers);
        await response.text().catch(() => undefined);
      } catch {
        // The client cookie is expired or unknown; nothing server-side to do.
      }
      return reply.status(204).send();
    }

    try {
      const response = await ctx.auth.api.signOut({
        headers: toWebHeaders(request),
        asResponse: true,
      });

      if (!response.ok) {
        await response.text().catch(() => undefined);
        request.log.error(
          { event: 'sign_out_failed', reason: 'non_ok_response', status: response.status },
          'Session revocation failed'
        );
        reply.header('retry-after', '5');
        return reply.status(503).send({ error: 'SIGN_OUT_UNAVAILABLE' });
      }

      // Better Auth deletes the session row and returns cookie-expiry headers.
      // Cookie cache is disabled, so this revocation is immediate.
      applySetCookies(reply, response.headers);
      await response.text().catch(() => undefined);
      return reply.status(204).send();
    } catch (error) {
      request.log.error(
        {
          event: 'sign_out_failed',
          reason: 'exception',
          errorName: error instanceof Error ? error.name : 'UnknownError',
        },
        'Session revocation failed'
      );
      reply.header('retry-after', '5');
      return reply.status(503).send({ error: 'SIGN_OUT_UNAVAILABLE' });
    }
  });
}
