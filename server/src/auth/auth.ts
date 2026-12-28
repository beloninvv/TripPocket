import { createHmac } from 'node:crypto';
import { betterAuth } from 'better-auth';
import { emailOTP } from 'better-auth/plugins';
import type { Pool } from 'pg';
import type { Env } from '../config/env.js';
import { normalizeEmail } from '../lib/email.js';
import type { InvitationService } from './invitations.js';
import type { Mailer } from './mailer.js';

const OTP_EXPIRY_SECONDS = 300;
const OTP_LENGTH = 8;
const OTP_ALLOWED_ATTEMPTS = 5;

function hashOtp(secret: string, otp: string): string {
  return createHmac('sha256', secret)
    .update(`trippocket:otp:v1:${otp}`)
    .digest('base64url');
}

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

export function createAuth(options: {
  env: Env;
  pool: Pool;
  mailer: Mailer;
  invitations: InvitationService;
}) {
  const { env, pool, mailer, invitations } = options;
  const secureCookies = env.secureCookies;

  return betterAuth({
    appName: 'TripPocket',
    baseURL: env.publicOrigin,
    basePath: '/api/auth',
    secret: env.authSecret,
    database: pool,
    trustedOrigins: [env.publicOrigin],
    emailAndPassword: {
      enabled: false,
    },
    session: {
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
      // Always read the session row from PostgreSQL. Revocation must be
      // immediate and must not depend on a signed cookie cache.
      cookieCache: { enabled: false },
    },
    rateLimit: {
      enabled: true,
      storage: 'database',
      modelName: 'rateLimit',
      window: 60,
      max: 60,
    },
    advanced: {
      useSecureCookies: secureCookies,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: 'lax',
        secure: secureCookies,
        path: '/',
      },
      crossSubDomainCookies: {
        enabled: false,
      },
      disableCSRFCheck: false,
      disableOriginCheck: false,
      ipAddress: {
        // The Fastify onRequest hook overwrites this header with request.ip
        // after applying the explicit trusted-proxy policy.
        ipAddressHeaders: ['x-real-ip'],
        ipv6Subnet: 64,
      },
      // Delivery is intentionally detached from the HTTP response. The OTP is
      // already stored before this callback runs, so a slow or failing SMTP
      // server cannot make an invited address measurably slower than an
      // uninvited one.
      backgroundTasks: {
        handler: (promise) => {
          void promise.catch(() => undefined);
        },
      },
    },
    logger: {
      disabled: true,
    },
    telemetry: {
      enabled: false,
    },
    plugins: [
      emailOTP({
        otpLength: OTP_LENGTH,
        expiresIn: OTP_EXPIRY_SECONDS,
        allowedAttempts: OTP_ALLOWED_ATTEMPTS,
        // Eligible users are provisioned on first successful OTP sign-in.
        // Creating a user is additionally guarded by databaseHooks below.
        disableSignUp: false,
        storeOTP: {
          hash: async (otp) => hashOtp(env.authSecret, otp),
        },
        resendStrategy: 'rotate',
        rateLimit: { window: 60, max: 3 },
        async sendVerificationOTP({ email, otp, type }) {
          if (type !== 'sign-in') return;
          try {
            await mailer.sendOtp({
              email: normalizeEmail(email),
              otp,
              type,
              expiresInSeconds: OTP_EXPIRY_SECONDS,
            });
          } catch (error) {
            console.error(
              JSON.stringify({
                event: 'otp_delivery_failed',
                errorName: errorName(error),
                errorCode: errorCode(error),
              })
            );
          }
        },
      }),
    ],
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            const email = normalizeEmail(String(user.email ?? ''));
            if (!email) throw new Error('A normalized email is required');
            if (await invitations.access(email) === 'denied') {
              throw new Error('This address is not invited');
            }
            return { data: { ...user, email } };
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const userId = String(session.userId ?? '');
            if (!userId) throw new Error('A user id is required');
            if (!(await invitations.canCreateSession(userId))) {
              throw new Error('This user is not invited');
            }
          },
        },
      },
    },
  });
}

export type TripPocketAuth = ReturnType<typeof createAuth>;
