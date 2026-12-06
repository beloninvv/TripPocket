import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../context.js';

/**
 * Public Turnstile configuration for the login document.
 *
 * Only the widget site key, its action and whether a challenge is required are
 * exposed. The secret key, SMTP settings and session data never leave the
 * server. Production always reports `challengeRequired: true`; only an explicit
 * `NODE_ENV=test` + `AUTH_TEST_MODE` server without a configured public widget
 * may report `false`.
 */
export function registerAuthConfigRoute(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/auth-config', async (_request: FastifyRequest, reply: FastifyReply) => {
    const testMode = ctx.env.isTest && ctx.env.authTestMode;
    const publicWidget = ctx.env.turnstile;
    return reply.send({
      challengeRequired: testMode ? publicWidget !== null : true,
      siteKey: publicWidget?.siteKey ?? null,
      action: publicWidget?.expectedAction ?? 'trippocket-otp',
    });
  });
}
