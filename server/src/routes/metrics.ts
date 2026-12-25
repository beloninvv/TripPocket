import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { HttpError } from '../http/errors.js';
import { requireSession } from '../http/session.js';
import { activitySchema, enrollment, recordActivity, recordEvents, serviceAccount } from '../metrics/service.js';
import { eventsSchema } from '../metrics/events.js';
import { SyncGuard } from '../sync/guard.js';
import { assertSyncOwner, sendOverBudget } from './sync.js';

const emptyQuery = z.strictObject({});

export function registerMetricsRoutes(app: FastifyInstance, ctx: AppContext): void {
  // A backlog of usage events must not exhaust the wallet sync budget.
  // The account, browser-origin and no-store checks are shared with sync.
  const limits = ctx.env.sync.http;
  const guard = new SyncGuard({
    ...limits, windowMs: limits.windowSeconds * 1_000,
    ownerLimit: Math.min(limits.ownerLimit, 60), globalLimit: Math.min(limits.globalLimit, 240),
    maxInflight: Math.min(limits.maxInflight, 4), maxInflightPerOwner: Math.min(limits.maxInflightPerOwner, 2),
  });
  async function handle(request: FastifyRequest, reply: FastifyReply, action: 'read' | 'start' | 'activity' | 'events') {
    const { user } = await requireSession(ctx, request);
    assertSyncOwner(request, user.id);
    const admission = guard.admit(user.id);
    if (!admission.allowed) return sendOverBudget(request, reply, admission);
    try {
      if (!emptyQuery.safeParse(request.query).success) throw new HttpError(400, 'INVALID_REQUEST');
      if (action === 'start') {
        if (!emptyQuery.safeParse(request.body).success) throw new HttpError(400, 'INVALID_REQUEST');
        if (user.email === serviceAccount) return reply.send({ generation: null, since: null, registeredAt: null });
        return reply.send(await enrollment(ctx.pool, user.id, 'start'));
      }
      if (action === 'read') {
        if (user.email === serviceAccount) return reply.send({ consentId: null, since: null });
        return reply.send(await enrollment(ctx.pool, user.id));
      }
      if (user.email === serviceAccount) throw new HttpError(409, 'METRICS_CONSENT_CHANGED');
      if (action === 'events') {
        const input = eventsSchema.safeParse(request.body);
        if (!input.success) throw new HttpError(400, 'INVALID_REQUEST');
        await recordEvents(ctx.pool, user.id, input.data);
        return reply.code(204).send();
      }
      const input = activitySchema.safeParse(request.body);
      if (!input.success) throw new HttpError(400, 'INVALID_REQUEST');
      await recordActivity(ctx.pool, user.id, input.data);
      return reply.code(204).send();
    } finally {
      admission.release();
    }
  }

  app.post('/api/metrics/start', { bodyLimit: 256 }, (req, reply) => handle(req, reply, 'start'));
  app.post('/api/metrics/events', { bodyLimit: 12288 }, (req, reply) => handle(req, reply, 'events'));
  app.get('/api/metrics/consent', (req, reply) => handle(req, reply, 'read'));
  app.post('/api/metrics/activity', { bodyLimit: 2048 }, (req, reply) => handle(req, reply, 'activity'));
}
