import { randomUUID } from 'node:crypto';
import cors from '@fastify/cors';
import Fastify, { LogController, type FastifyInstance } from 'fastify';
import { createAuth } from './auth/auth.js';
import { InvitationService } from './auth/invitations.js';
import { SmtpMailer, type Mailer } from './auth/mailer.js';
import { SignupNotices } from './auth/signup-notices.js';
import { OtpRateLimiter } from './auth/rate-limit.js';
import {
  CloudflareTurnstileVerifier,
  type TurnstileVerifier,
} from './auth/turnstile.js';
import type { Env } from './config/env.js';
import type { AppContext } from './context.js';
import type { Pool } from 'pg';
import { AbuseGuard } from './http/abuse-guard.js';
import { installClientIpPolicy } from './http/client-ip.js';
import { assertTrustedBrowserOrigin } from './http/csrf.js';
import { HttpError } from './http/errors.js';
import { registerAuthConfigRoute } from './routes/auth-config.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerMetricsRoutes } from './routes/metrics.js';
import { registerOtpRoutes } from './routes/otp.js';
import { registerSessionRoutes } from './routes/sessions.js';
import { registerSyncRoutes } from './routes/sync.js';
import { assertStorageMode, readWrappingKey } from './sync/protection.js';
import { SyncGuard } from './sync/guard.js';

export type BuildAppOptions = {
  env: Env;
  pool: Pool;
  mailer?: Mailer;
  turnstile?: TurnstileVerifier | null;
};

export type BuildAppResult = {
  app: FastifyInstance;
  ctx: AppContext;
};

function loggerOptions(env: Env) {
  return {
    level: env.logLevel,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["set-cookie"]',
        'res.headers["set-cookie"]',
        'req.body',
        'req.body.email',
        'req.body.otp',
        'req.body.turnstileToken',
      ],
      censor: '[redacted]',
    },
  };
}

function notFoundBody(): { error: string } {
  return { error: 'NOT_FOUND' };
}

export async function buildApp(options: BuildAppOptions): Promise<BuildAppResult> {
  const { env, pool } = options;
  const key = env.sync.wrappingKeyFile ? readWrappingKey(env.sync.wrappingKeyFile) : null;
  await assertStorageMode(pool, key);

  const mailer = options.mailer ?? (env.smtp ? new SmtpMailer(env.smtp) : null);
  if (!mailer) {
    throw new Error('SMTP is required unless a mailer is injected by a test');
  }

  const turnstile =
    options.turnstile !== undefined
      ? options.turnstile
      : env.turnstile
        ? new CloudflareTurnstileVerifier(env.turnstile)
        : null;
  if (!turnstile && !env.authTestMode) {
    throw new Error('Turnstile is required unless the server explicitly runs in test mode');
  }

  // Production requires a real challenge and SMTP. The private LAN
  // server has neither and cannot be opened by restoring a production DB.
  const canRegister = turnstile && mailer.sendSignupNotice &&
    (env.isProduction || (env.isTest && options.mailer && options.turnstile));
  const invitations = new InvitationService(pool, canRegister ? env.publicOrigin : null);
  const rateLimiter = new OtpRateLimiter(pool, env.otp);
  const abuseGuard = new AbuseGuard({
    windowMs: env.otp.http.windowSeconds * 1_000,
    ipLimit: env.otp.http.ipLimit,
    globalLimit: env.otp.http.globalLimit,
    maxInflight: env.otp.http.maxInflight,
    maxTrackedIps: env.otp.http.maxTrackedIps,
  });
  const syncGuard = new SyncGuard({
    windowMs: env.sync.http.windowSeconds * 1_000,
    ownerLimit: env.sync.http.ownerLimit,
    globalLimit: env.sync.http.globalLimit,
    maxInflightPerOwner: env.sync.http.maxInflightPerOwner,
    maxInflight: env.sync.http.maxInflight,
    maxTrackedOwners: env.sync.http.maxTrackedOwners,
  });
  const auth = createAuth({ env, pool, mailer, invitations });

  const app = Fastify({
    logger: loggerOptions(env),
    logController: new LogController({ disableRequestLogging: true }),
    trustProxy: env.trustedProxyCidrs.length > 0 ? env.trustedProxyCidrs : false,
    bodyLimit: 16 * 1024,
    connectionTimeout: 10_000,
    keepAliveTimeout: 72_000,
    requestTimeout: 15_000,
    genReqId: () => randomUUID(),
  });

  const signupNotices = canRegister
    ? new SignupNotices(pool, env.publicOrigin, mailer.sendSignupNotice!.bind(mailer), app.log)
    : undefined;
  if (signupNotices) {
    app.addHook('onReady', async () => signupNotices.start());
    app.addHook('onClose', async () => signupNotices.stop());
  }

  const ctx: AppContext = {
    env,
    pool,
    auth,
    invitations,
    mailer,
    signupNotices,
    turnstile,
    rateLimiter,
    abuseGuard,
    syncGuard,
  };

  installClientIpPolicy(app, env);

  app.addHook('onRequest', async (request) => {
    assertTrustedBrowserOrigin(request, env.publicOrigin);
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    reply.header('cross-origin-opener-policy', 'same-origin');
    reply.header('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    if (env.isProduction) {
      reply.header('strict-transport-security', 'max-age=31536000');
    }
    if (request.url.startsWith('/api/')) {
      reply.header('cache-control', 'no-store');
      reply.header('pragma', 'no-cache');
    }
    return payload;
  });

  app.addHook('onResponse', async (request, reply) => {
    request.log.info(
      {
        event: 'request_completed',
        method: request.method,
        path: request.url.split('?')[0],
        statusCode: reply.statusCode,
        durationMs: Math.round(reply.elapsedTime),
      },
      'Request completed'
    );
  });

  app.setErrorHandler((error: unknown, request, reply) => {
    if (error instanceof HttpError) {
      // Details are always constructed server-side for safe protocol errors.
      // Keep `error` last so a detail can never replace the public code.
      return reply
        .status(error.statusCode)
        .send({ ...(error.details ?? {}), error: error.code });
    }

    const status =
      typeof error === 'object' && error !== null && 'statusCode' in error
        ? (error as { statusCode?: unknown }).statusCode
        : undefined;
    if (status === 413) {
      return reply.status(413).send({ error: 'PAYLOAD_TOO_LARGE' });
    }
    if (typeof status === 'number' && status < 500) {
      return reply.status(status).send({ error: 'INVALID_REQUEST' });
    }

    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code ?? '')
        : '';
    request.log.error(
      {
        event: 'unhandled_request_error',
        errorName: error instanceof Error ? error.name : 'UnknownError',
        errorCode: code || null,
      },
      'Unhandled request error'
    );
    return reply.status(500).send({ error: 'INTERNAL_SERVER_ERROR' });
  });

  app.setNotFoundHandler((_request, reply) => {
    return reply.status(404).send(notFoundBody());
  });

  await app.register(cors, {
    origin: env.publicOrigin,
    credentials: true,
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['content-type', 'x-trippocket-owner'],
    maxAge: 600,
  });

  registerAuthConfigRoute(app, ctx);
  registerHealthRoutes(app, ctx, key);
  registerOtpRoutes(app, ctx);
  registerSessionRoutes(app, ctx);
  registerMetricsRoutes(app, ctx);
  registerSyncRoutes(app, ctx, key);

  // Deny-by-default for the rest of the Better Auth HTTP surface. Only
  // /api/auth/get-session is implemented above.
  app.all('/api/auth/*', async (_request, reply) => {
    return reply.status(404).send(notFoundBody());
  });

  return { app, ctx };
}
