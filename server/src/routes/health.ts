import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { assertStorageMode } from '../sync/protection.js';
import type { AppContext } from '../context.js';
import {
  assertBusinessRls,
  assertRuntimeRoleSafe,
  assertSchemaCurrent,
} from '../db/role-safety.js';

type ReadinessCache = {
  checkedAt: number;
  ok: boolean;
};

const READINESS_TTL_MS = 15_000;

async function runReadinessChecks(ctx: AppContext, key: Buffer | null): Promise<boolean> {
  await ctx.pool.query('SELECT 1');
  await assertRuntimeRoleSafe(ctx.pool);
  await assertSchemaCurrent(ctx.pool);
  await assertBusinessRls(ctx.pool);
  await assertStorageMode(ctx.pool, key);
  return true;
}

export function registerHealthRoutes(app: FastifyInstance, ctx: AppContext, key: Buffer | null): void {
  const cache: ReadinessCache = { checkedAt: 0, ok: false };

  app.get('/healthz', async (_request: FastifyRequest, reply: FastifyReply) => {
    return reply.send({ status: 'ok' });
  });

  app.get('/readyz', async (request: FastifyRequest, reply: FastifyReply) => {
    const now = Date.now();
    if (now - cache.checkedAt > READINESS_TTL_MS) {
      try {
        cache.ok = await runReadinessChecks(ctx, key);
      } catch {
        cache.ok = false;
        request.log.error({ event: 'readiness_failed' }, 'Readiness checks failed');
      }
      cache.checkedAt = now;
    }

    return reply
      .status(cache.ok ? 200 : 503)
      .send({ status: cache.ok ? 'ok' : 'unavailable' });
  });
}
