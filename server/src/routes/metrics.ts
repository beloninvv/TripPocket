import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { HttpError } from '../http/errors.js';
import { requireSession } from '../http/session.js';
import { activitySchema, consentSchema, metricsConsent, recordActivity } from '../metrics/service.js';
import { assertSyncOwner, sendOverBudget } from './sync.js';

const emptyQuery = z.strictObject({});

export function registerMetricsRoutes(app: FastifyInstance, ctx: AppContext): void {
  // Same session, owner binding, rate and concurrency budgets as sync. The
  // global browser-origin and no-store hooks in app.ts also cover these routes.
  async function handle(request: FastifyRequest, reply: FastifyReply, action: 'read' | 'set' | 'activity') {
    const { user } = await requireSession(ctx, request);
    assertSyncOwner(request, user.id);
    const admission = ctx.syncGuard.admit(user.id);
    if (!admission.allowed) return sendOverBudget(request, reply, admission);
    try {
      if (!emptyQuery.safeParse(request.query).success) throw new HttpError(400, 'INVALID_REQUEST');
      if (action === 'read') return reply.send(await metricsConsent(ctx.pool, user.id));
      if (action === 'set') {
        const input = consentSchema.safeParse(request.body);
        if (!input.success) throw new HttpError(400, 'INVALID_REQUEST');
        return reply.send(await metricsConsent(ctx.pool, user.id, input.data.enabled));
      }
      const input = activitySchema.safeParse(request.body);
      if (!input.success) throw new HttpError(400, 'INVALID_REQUEST');
      await recordActivity(ctx.pool, user.id, input.data);
      return reply.code(204).send();
    } finally {
      admission.release();
    }
  }

  app.get('/api/metrics/consent', (req, reply) => handle(req, reply, 'read'));
  app.post('/api/metrics/consent', { bodyLimit: 256 }, (req, reply) => handle(req, reply, 'set'));
  app.post('/api/metrics/activity', { bodyLimit: 2048 }, (req, reply) => handle(req, reply, 'activity'));
}
