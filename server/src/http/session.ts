import type { FastifyRequest } from 'fastify';
import type { AppContext } from '../context.js';
import { HttpError } from './errors.js';
import { toWebHeaders } from './web.js';

export type AuthenticatedSession = {
  session: Record<string, unknown> & {
    id: string;
    userId: string;
    token?: string;
    createdAt: Date;
    updatedAt: Date;
    expiresAt: Date;
    ipAddress?: string | null;
    userAgent?: string | null;
  };
  user: Record<string, unknown> & {
    id: string;
    email: string;
    name: string;
    emailVerified: boolean;
    createdAt: Date;
    updatedAt: Date;
    image?: string | null;
  };
};

/**
 * Reads the authoritative session row from PostgreSQL (cookie cache is
 * disabled). The invitation is rechecked on every authenticated request so an
 * administrator removing an address takes effect immediately even if session
 * revocation was missed.
 */
export async function requireSession(
  ctx: AppContext,
  request: FastifyRequest
): Promise<AuthenticatedSession> {
  const result = (await ctx.auth.api.getSession({
    headers: toWebHeaders(request),
  })) as AuthenticatedSession | null;

  if (!result?.session?.id || !result.user?.id) {
    throw new HttpError(401, 'UNAUTHORIZED');
  }

  const invited = await ctx.invitations.isUserInvited(result.user.id);
  if (!invited) {
    await ctx.pool.query('DELETE FROM "session" WHERE id = $1', [result.session.id]);
    throw new HttpError(401, 'UNAUTHORIZED');
  }

  return result;
}

export function publicUser(user: AuthenticatedSession['user']): Record<string, unknown> {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    emailVerified: user.emailVerified,
    image: user.image ?? null,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

export function publicSession(
  session: AuthenticatedSession['session']
): Record<string, unknown> {
  return {
    id: session.id,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    expiresAt: session.expiresAt,
    ipAddress: session.ipAddress ?? null,
    userAgent: session.userAgent ?? null,
  };
}
