import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { HttpError } from '../http/errors.js';
import { requireSession } from '../http/session.js';
import {
  normalizeOperation,
  parseBigIntDecimal,
  rawOperationSchema,
  SyncValidationError,
  type NormalizedOperation,
} from '../sync/entities.js';
import {
  SYNC_MAX_OPERATIONS,
  SYNC_PULL_DEFAULT_LIMIT,
  SYNC_PULL_MAX_LIMIT,
  SYNC_PUSH_BODY_LIMIT_BYTES,
} from '../sync/limits.js';
import { pullChanges, pushOperations } from '../sync/service.js';
import type { SyncAdmission } from '../sync/guard.js';

const pushBodySchema = z
  .object({
    operations: z.array(rawOperationSchema).min(1).max(SYNC_MAX_OPERATIONS),
  })
  .strict();

const pullQuerySchema = z
  .object({
    cursor: z.string().max(19).optional(),
    limit: z.string().max(4).optional(),
  })
  .strict();

/**
 * Client assertion header for the account file a request came from. The
 * header is never trusted as the owner: the authenticated session remains the
 * only source of truth, so data can only ever be read or written for the
 * session user.
 */
export const SYNC_OWNER_HEADER = 'x-trippocket-owner';

/**
 * Rejects a request whose client is bound to another account before any sync
 * work (admission, operation parsing, journal read) happens. The response is a
 * fixed error body and never includes foreign changes or records.
 */
export function assertSyncOwner(
  request: FastifyRequest,
  sessionUserId: string
): void {
  const raw = request.headers[SYNC_OWNER_HEADER];
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 255) {
    throw new HttpError(400, 'INVALID_REQUEST');
  }
  if (raw !== sessionUserId) {
    throw new HttpError(409, 'ACCOUNT_CHANGED');
  }
}

function normalizeAll(rawOperations: z.infer<typeof rawOperationSchema>[]): NormalizedOperation[] {
  return rawOperations.map((raw) => {
    try {
      return normalizeOperation(raw);
    } catch (error) {
      if (error instanceof SyncValidationError || error instanceof z.ZodError) {
        throw new HttpError(400, 'INVALID_REQUEST');
      }
      throw error;
    }
  });
}

function assertUniqueOperationIds(operations: NormalizedOperation[]): void {
  const seen = new Set<string>();
  for (const operation of operations) {
    if (seen.has(operation.operationId)) {
      throw new HttpError(400, 'DUPLICATE_OPERATION_ID', {
        operationId: operation.operationId,
      });
    }
    seen.add(operation.operationId);
  }
}

function parsePullLimit(raw: string | undefined): number {
  if (raw === undefined) return SYNC_PULL_DEFAULT_LIMIT;
  if (!/^(0|[1-9]\d*)$/.test(raw)) throw new HttpError(400, 'INVALID_REQUEST');
  const limit = Number(raw);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > SYNC_PULL_MAX_LIMIT) {
    throw new HttpError(400, 'INVALID_REQUEST');
  }
  return limit;
}

function parsePullCursor(raw: string | undefined): bigint {
  if (raw === undefined) return 0n;
  try {
    return parseBigIntDecimal(raw);
  } catch {
    throw new HttpError(400, 'INVALID_REQUEST');
  }
}

export function sendOverBudget(
  request: FastifyRequest,
  reply: FastifyReply,
  admission: Extract<SyncAdmission, { allowed: false }>
): FastifyReply {
  if (admission.log) {
    request.log.warn(
      { event: 'sync_throttled', reason: admission.reason, status: admission.status },
      'Sync request throttled'
    );
  }
  reply.header('retry-after', String(admission.retryAfterSeconds));
  return reply
    .status(admission.status)
    .send({ error: admission.status === 429 ? 'RATE_LIMITED' : 'SYNC_BUSY' });
}

export function registerSyncRoutes(app: FastifyInstance, ctx: AppContext, key: Buffer | null): void {
  app.post(
    '/api/sync/push',
    { bodyLimit: SYNC_PUSH_BODY_LIMIT_BYTES },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const session = await requireSession(ctx, request);
      assertSyncOwner(request, session.user.id);
      const admission = ctx.syncGuard.admit(session.user.id);
      if (!admission.allowed) return sendOverBudget(request, reply, admission);

      try {
        const parsed = pushBodySchema.safeParse(request.body);
        if (!parsed.success) throw new HttpError(400, 'INVALID_REQUEST');

        const operations = normalizeAll(parsed.data.operations);
        assertUniqueOperationIds(operations);

        const result = await pushOperations(ctx.pool, session.user.id, operations, key);
        return reply.send(result);
      } finally {
        admission.release();
      }
    }
  );

  app.get('/api/sync/pull', async (request: FastifyRequest, reply: FastifyReply) => {
    const session = await requireSession(ctx, request);
    assertSyncOwner(request, session.user.id);
    const admission = ctx.syncGuard.admit(session.user.id);
    if (!admission.allowed) return sendOverBudget(request, reply, admission);

    try {
      const parsed = pullQuerySchema.safeParse(request.query);
      if (!parsed.success) throw new HttpError(400, 'INVALID_REQUEST');

      const cursor = parsePullCursor(parsed.data.cursor);
      const limit = parsePullLimit(parsed.data.limit);
      const result = await pullChanges(ctx.pool, session.user.id, cursor, limit, key);
      return reply.send(result);
    } finally {
      admission.release();
    }
  });
}
