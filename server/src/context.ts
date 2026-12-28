import type { Pool } from 'pg';
import type { TripPocketAuth } from './auth/auth.js';
import type { InvitationService } from './auth/invitations.js';
import type { Mailer } from './auth/mailer.js';
import type { SignupNotices } from './auth/signup-notices.js';
import type { OtpRateLimiter } from './auth/rate-limit.js';
import type { TurnstileVerifier } from './auth/turnstile.js';
import type { Env } from './config/env.js';
import type { AbuseGuard } from './http/abuse-guard.js';
import type { SyncGuard } from './sync/guard.js';

export type AppContext = {
  env: Env;
  pool: Pool;
  auth: TripPocketAuth;
  invitations: InvitationService;
  mailer: Mailer;
  signupNotices?: SignupNotices;
  turnstile: TurnstileVerifier | null;
  rateLimiter: OtpRateLimiter;
  abuseGuard: AbuseGuard;
  syncGuard: SyncGuard;
};
