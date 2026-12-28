import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { enrollment, serviceAccount } from '../metrics/service.js';
import { isValidEmail, normalizeEmail } from '../lib/email.js';
import { ensureMinimumDuration } from '../lib/time.js';
import type { AdmissionRejected } from '../http/abuse-guard.js';
import { resolveClientIp } from '../http/client-ip.js';
import { HttpError } from '../http/errors.js';
import { publicUser, type AuthenticatedSession } from '../http/session.js';
import { applySetCookies, toWebHeaders } from '../http/web.js';
import type { VerifyReservation } from '../auth/rate-limit.js';

const requestOtpSchema = z.object({
  email: z.string().min(1).max(254),
  signupNotice: z.literal('email-v1').optional(),
  turnstileToken: z.string().min(1).max(4096).optional(),
});

const verifyOtpSchema = z.object({
  email: z.string().min(1).max(254),
  signupNotice: z.literal('email-v1').optional(),
  otp: z.string().regex(/^\d{8}$/),
});

const GENERIC_ACCEPTED = { status: 'accepted' } as const;
const GENERIC_REJECTED = { error: 'INVALID_CODE' } as const;

/** A completed response, held back until the timing floor has elapsed. */
type OtpOutcome = {
  status: number;
  body: unknown;
  headers?: Headers;
};

const ACCEPTED_OUTCOME: OtpOutcome = { status: 202, body: GENERIC_ACCEPTED };
const REJECTED_OUTCOME: OtpOutcome = { status: 401, body: GENERIC_REJECTED };

type UserRow = {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  image: string | null;
  createdAt: Date;
  updatedAt: Date;
};

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

function errorCode(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : null;
  }
  return null;
}

async function loadUserByEmail(
  ctx: AppContext,
  email: string
): Promise<AuthenticatedSession['user'] | null> {
  const result = await ctx.pool.query<UserRow>(
    `SELECT id, email, name, "emailVerified", image, "createdAt", "updatedAt"
       FROM "user"
      WHERE email = $1`,
    [email]
  );
  return result.rows[0] ?? null;
}

function sendAdmissionRejected(
  request: FastifyRequest,
  reply: FastifyReply,
  admission: AdmissionRejected
): FastifyReply {
  if (admission.log) {
    request.log.warn(
      { event: 'otp_http_throttled', reason: admission.reason, status: admission.status },
      'OTP request throttled before verification'
    );
  }
  reply.header('retry-after', String(admission.retryAfterSeconds));
  return reply
    .status(admission.status)
    .send({ error: admission.status === 429 ? 'RATE_LIMITED' : 'AUTH_BUSY' });
}

/**
 * The response is sent only after the minimum-duration floor has elapsed.
 * Awaiting in a finally block after reply.send() is ineffective because
 * Fastify has already flushed the response by then.
 */
function sendOutcome(reply: FastifyReply, outcome: OtpOutcome): FastifyReply {
  if (outcome.headers) applySetCookies(reply, outcome.headers);
  return reply.status(outcome.status).send(outcome.body);
}

export function registerOtpRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post('/api/otp/request', async (request: FastifyRequest, reply: FastifyReply) => {
    const startedAt = Date.now();
    const ip = resolveClientIp(request);

    // Cheap admission control runs before body parsing, Turnstile, SMTP and
    // database work. A throttled request never reaches any of those.
    const admission = ctx.abuseGuard.admit(ip);
    if (!admission.allowed) return sendAdmissionRejected(request, reply, admission);

    let outcome: OtpOutcome;

    try {
      outcome = await handleOtpRequest(request, ip);
    } catch (error) {
      // Never surface internal failures or their timing on a public OTP
      // endpoint. The caller receives the same accepted response.
      request.log.error(
        {
          event: 'otp_request_error',
          errorName: errorName(error),
          errorCode: errorCode(error),
        },
        'OTP request failed'
      );
      outcome = ACCEPTED_OUTCOME;
    } finally {
      admission.release();
    }

    await ensureMinimumDuration(startedAt, ctx.env.otp.minResponseMs);
    return sendOutcome(reply, outcome);
  });

  async function handleOtpRequest(
    request: FastifyRequest,
    ip: string
  ): Promise<OtpOutcome> {
    const parsed = requestOtpSchema.safeParse(request.body);
    if (!parsed.success) {
      return ACCEPTED_OUTCOME;
    }

    const email = normalizeEmail(parsed.data.email);

    if (ctx.turnstile) {
      const challengeOk = await ctx.turnstile.verify(parsed.data.turnstileToken ?? '', ip);
      if (!challengeOk) {
        request.log.warn(
          { event: 'otp_request_challenge_failed' },
          'OTP request rejected by challenge verification'
        );
        return { status: 403, body: { error: 'CHALLENGE_FAILED' } };
      }
    }

    // Invalid addresses and blocked addresses produce the same public
    // response as a successful request. No verification row is created and
    // no email is sent unless the address is eligible for this origin.
    if (!isValidEmail(email)) {
      return ACCEPTED_OUTCOME;
    }

    const access = await ctx.invitations.access(email);
    if (access === 'denied' || (access === 'signup' && !parsed.data.signupNotice)) {
      request.log.info(
        { event: 'otp_request_skipped', reason: 'access_denied' },
        'OTP request skipped'
      );
      return ACCEPTED_OUTCOME;
    }

    const decision = await ctx.rateLimiter.consumeSend(email, ip, access === 'signup');
    if (!decision.allowed) {
      request.log.info(
        { event: 'otp_request_skipped', reason: decision.reason },
        'OTP request skipped'
      );
      return ACCEPTED_OUTCOME;
    }

    try {
      await ctx.auth.api.sendVerificationOTP({
        body: { email, type: 'sign-in' },
        headers: toWebHeaders(request),
      });
    } catch (error) {
      // Delivery failures are not acknowledged publicly and never include
      // the address, code or SMTP credentials in logs.
      request.log.error(
        {
          event: 'otp_delivery_failed',
          errorName: errorName(error),
          errorCode: errorCode(error),
        },
        'OTP delivery failed'
      );
    }

    return ACCEPTED_OUTCOME;
  }

  app.post('/api/otp/verify', async (request: FastifyRequest, reply: FastifyReply) => {
    const startedAt = Date.now();
    const ip = resolveClientIp(request);

    const admission = ctx.abuseGuard.admit(ip);
    if (!admission.allowed) return sendAdmissionRejected(request, reply, admission);

    const reservationHolder: { current: VerifyReservation | null } = { current: null };
    let outcome: OtpOutcome = REJECTED_OUTCOME;

    try {
      outcome = await handleOtpVerify(request, ip, (reserved) => {
        reservationHolder.current = reserved;
      });
    } catch (error) {
      if (error instanceof HttpError) {
        outcome = { status: error.statusCode, body: { error: error.code } };
      } else {
        request.log.error(
          {
            event: 'otp_verify_error',
            errorName: errorName(error),
            errorCode: errorCode(error),
          },
          'OTP verification error'
        );
        outcome = REJECTED_OUTCOME;
      }
    } finally {
      const reservation = reservationHolder.current;
      if (reservation) {
        try {
          await ctx.rateLimiter.recordVerifyResult(reservation.attemptId, outcome.status === 200);
        } catch (error) {
          request.log.error(
            {
              event: 'otp_verify_limit_record_failed',
              errorName: errorName(error),
              errorCode: errorCode(error),
            },
            'Failed to record OTP verification result'
          );
        }
      }
      admission.release();
    }

    await ensureMinimumDuration(startedAt, ctx.env.otp.minResponseMs);
    return sendOutcome(reply, outcome);
  });

  async function handleOtpVerify(
    request: FastifyRequest,
    ip: string,
    onReserved: (reservation: VerifyReservation) => void
  ): Promise<OtpOutcome> {
    const parsed = verifyOtpSchema.safeParse(request.body);
    if (!parsed.success) {
      return REJECTED_OUTCOME;
    }

    const email = normalizeEmail(parsed.data.email);
    if (!isValidEmail(email)) {
      return REJECTED_OUTCOME;
    }

    const reserved = await ctx.rateLimiter.reserveVerify(email, ip);
    if (!reserved.allowed) {
      request.log.info(
        { event: 'otp_verify_skipped', reason: reserved.reason },
        'OTP verification skipped'
      );
      return REJECTED_OUTCOME;
    }
    onReserved(reserved);

    // Eligibility is rechecked immediately before the code is consumed
    // so a removed address cannot complete a sign-in.
    const access = await ctx.invitations.access(email);
    if (access === 'denied' || (access === 'signup' && !parsed.data.signupNotice)) {
      request.log.info(
        { event: 'otp_verify_skipped', reason: 'access_denied' },
        'OTP verification skipped'
      );
      return REJECTED_OUTCOME;
    }

    const signingInAt = Date.now();
    let response: Response;
    try {
      response = await ctx.auth.api.signInEmailOTP({
        body: { email, otp: parsed.data.otp },
        headers: toWebHeaders(request),
        asResponse: true,
      });
    } catch (error) {
      request.log.warn(
        {
          event: 'otp_verify_failed',
          errorName: errorName(error),
          errorCode: errorCode(error),
        },
        'OTP verification failed'
      );
      return REJECTED_OUTCOME;
    }

    if (!response.ok) {
      request.log.info(
        { event: 'otp_verify_failed', reason: 'invalid_code', status: response.status },
        'OTP verification failed'
      );
      return REJECTED_OUTCOME;
    }

    // The code has been consumed and the session cookie is in the response.
    const user = await loadUserByEmail(ctx, email).catch(() => null);
    await response.text().catch(() => undefined);

    ctx.signupNotices?.wake();

    // Registration happens inside this OTP exchange. Include signups that
    // never reach the wallet. Existing accounts, including restored ones,
    // start a new observation window on first opening the updated client.
    if (user && email !== serviceAccount && new Date(user.createdAt).getTime() >= signingInAt) {
      await enrollment(ctx.pool, user.id, 'signup').catch(() => {
        request.log.warn({ event: 'metrics_registration_unavailable' }, 'Metrics enrollment skipped');
      });
    }

    return {
      status: 200,
      body: { user: user ? publicUser(user) : null },
      headers: response.headers,
    };
  }
}
