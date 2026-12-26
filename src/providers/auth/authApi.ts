import { withDeadline } from '../../lib/requestDeadline';
import type {
  AuthConfig,
  AuthUser,
  OtpRequestResult,
  SessionsResult,
} from './types';

/**
 * Same-origin authentication client.
 *
 * The browser session lives only in the server's `HttpOnly` cookie. This module
 * never reads a token, never stores one in localStorage and never puts an OTP,
 * email or session id into a URL.
 */

export class AuthNetworkError extends Error {
  constructor(message = 'Network unavailable', readonly cause?: unknown) {
    super(message);
    this.name = 'AuthNetworkError';
  }
}

export class AuthHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly retryAfterMs: number | null
  ) {
    super(`Auth HTTP ${status} ${code}`);
    this.name = 'AuthHttpError';
  }
}

/** A cookie change must suspend the old wallet, including account UI calls. */
export function isAccountMismatch(error: unknown): boolean {
  return error instanceof AuthHttpError && error.status === 409 &&
    (error.code === 'ACCOUNT_MISMATCH' || error.code === 'ACCOUNT_CHANGED');
}

export class AuthChallengeError extends Error {
  constructor() {
    super('Human verification failed');
    this.name = 'AuthChallengeError';
  }
}

export class AuthInvalidCodeError extends Error {
  constructor(readonly retryAfterMs: number | null) {
    super('The code is invalid or expired');
    this.name = 'AuthInvalidCodeError';
  }
}

export class AuthRateLimitError extends Error {
  constructor(readonly retryAfterMs: number | null) {
    super('Too many requests');
    this.name = 'AuthRateLimitError';
  }
}

export class AuthUnavailableError extends Error {
  constructor(readonly retryAfterMs: number | null) {
    super('Authentication is temporarily unavailable');
    this.name = 'AuthUnavailableError';
  }
}

export function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return null;
}

type ParsedResponse = {
  status: number;
  ok: boolean;
  body: unknown;
  retryAfterMs: number | null;
};

function errorCode(body: unknown, fallback: string): string {
  if (
    typeof body === 'object' &&
    body !== null &&
    typeof (body as { error?: unknown }).error === 'string'
  ) {
    return (body as { error: string }).error;
  }
  return fallback;
}

async function request(
  path: string,
  init: RequestInit = {},
  timeoutMs?: number
): Promise<ParsedResponse> {
  let response: Response;
  let text: string;
  try {
    ({ response, text } = await withDeadline(async (signal) => {
      const response = await fetch(path, {
        ...init,
        signal,
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          accept: 'application/json',
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          ...(init.headers ?? {}),
        },
      });
      return { response, text: response.status === 401 ? '' : await response.text() };
    }, init.signal, timeoutMs));
  } catch (error) {
    throw new AuthNetworkError('Auth request failed', error);
  }

  let body: unknown = null;
  if (text.length > 0) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = null;
    }
  }

  return {
    status: response.status,
    ok: response.ok,
    body,
    retryAfterMs: parseRetryAfter(response.headers.get('retry-after')),
  };
}

function isUser(value: unknown): value is AuthUser {
  if (typeof value !== 'object' || value === null) return false;
  const user = value as Record<string, unknown>;
  return (
    typeof user.id === 'string' &&
    user.id.length > 0 &&
    typeof user.email === 'string' &&
    user.email.length > 0 &&
    typeof user.name === 'string'
  );
}

/** Reads the public widget configuration. Contains no secret. */
export async function fetchAuthConfig(): Promise<AuthConfig> {
  const result = await request('/api/auth-config', { method: 'GET' });
  if (!result.ok) {
    throw new AuthHttpError(
      result.status,
      errorCode(result.body, 'AUTH_CONFIG_UNAVAILABLE'),
      result.retryAfterMs
    );
  }
  const body = result.body as Record<string, unknown> | null;
  if (
    !body ||
    typeof body.challengeRequired !== 'boolean' ||
    (body.siteKey !== null && typeof body.siteKey !== 'string') ||
    typeof body.action !== 'string'
  ) {
    throw new AuthHttpError(result.status, 'INVALID_AUTH_CONFIG', null);
  }
  return {
    challengeRequired: body.challengeRequired,
    siteKey: body.siteKey,
    action: body.action,
  };
}

/** Returns the authenticated user, or null for a clean unauthenticated state.
 * Only the initial cached-wallet check uses a shorter offline deadline. */
export async function fetchMe(options: { timeoutMs?: number } = {}): Promise<AuthUser | null> {
  const result = await request('/api/me', { method: 'GET' }, options.timeoutMs);
  if (result.status === 401) return null;
  if (!result.ok) {
    throw new AuthHttpError(
      result.status,
      errorCode(result.body, 'ME_UNAVAILABLE'),
      result.retryAfterMs
    );
  }
  const body = result.body as { user?: unknown } | null;
  if (!body || !isUser(body.user)) {
    throw new AuthHttpError(result.status, 'INVALID_ME_RESPONSE', null);
  }
  return body.user;
}

/**
 * Requests a sign-in code. The server deliberately answers the same way for
 * invited, non-invited and invalid addresses, so the UI can never reveal
 * invitation status.
 */
export async function requestOtp(
  email: string,
  turnstileToken?: string | null
): Promise<OtpRequestResult> {
  const result = await request('/api/otp/request', {
    method: 'POST',
    body: JSON.stringify({
      email,
      ...(turnstileToken ? { turnstileToken } : {}),
    }),
  });
  if (result.ok) return { status: 'accepted' };
  if (result.status === 403 && errorCode(result.body, '') === 'CHALLENGE_FAILED') {
    throw new AuthChallengeError();
  }
  if (result.status === 429) throw new AuthRateLimitError(result.retryAfterMs);
  if (result.status === 503) throw new AuthUnavailableError(result.retryAfterMs);
  throw new AuthHttpError(
    result.status,
    errorCode(result.body, 'OTP_REQUEST_FAILED'),
    result.retryAfterMs
  );
}

/** Verifies an 8-digit code and establishes the HttpOnly session cookie. */
export async function verifyOtp(email: string, otp: string): Promise<AuthUser> {
  const result = await request('/api/otp/verify', {
    method: 'POST',
    body: JSON.stringify({ email, otp }),
  });
  if (result.ok) {
    const body = result.body as { user?: unknown } | null;
    if (body && isUser(body.user)) return body.user;
    // The cookie is set even if the display payload was unavailable.
    const me = await fetchMe();
    if (me) return me;
    throw new AuthHttpError(result.status, 'INVALID_VERIFY_RESPONSE', null);
  }
  if (result.status === 401 || result.status === 400) {
    throw new AuthInvalidCodeError(result.retryAfterMs);
  }
  if (result.status === 429) throw new AuthRateLimitError(result.retryAfterMs);
  if (result.status === 503) throw new AuthUnavailableError(result.retryAfterMs);
  throw new AuthHttpError(
    result.status,
    errorCode(result.body, 'OTP_VERIFY_FAILED'),
    result.retryAfterMs
  );
}

function ownerHeaders(ownerId: string | null | undefined): Record<string, string> {
  return ownerId ? { 'x-trippocket-owner': ownerId } : {};
}

/**
 * Revokes the current server session. A retryable 503 surfaces as
 * `AuthUnavailableError` so the UI never reports a successful logout while the
 * cookie may still be valid.
 */
export async function signOut(ownerId?: string | null): Promise<void> {
  const result = await request('/api/sign-out', {
    method: 'POST',
    headers: ownerHeaders(ownerId),
  });
  if (result.ok || result.status === 401) return;
  if (result.status === 429 || result.status === 503) {
    throw new AuthUnavailableError(result.retryAfterMs);
  }
  throw new AuthHttpError(
    result.status,
    errorCode(result.body, 'SIGN_OUT_FAILED'),
    result.retryAfterMs
  );
}

function isSession(value: unknown): value is SessionsResult['sessions'][number] {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { id?: unknown }).id === 'string'
  );
}

export async function listSessions(ownerId?: string | null): Promise<SessionsResult> {
  const result = await request('/api/sessions', {
    method: 'GET',
    headers: ownerHeaders(ownerId),
  });
  if (result.status === 401) throw new AuthHttpError(401, 'UNAUTHORIZED', null);
  if (!result.ok) {
    throw new AuthHttpError(
      result.status,
      errorCode(result.body, 'SESSIONS_UNAVAILABLE'),
      result.retryAfterMs
    );
  }
  const body = result.body as Record<string, unknown> | null;
  if (
    !body ||
    typeof body.currentSessionId !== 'string' ||
    !Array.isArray(body.sessions)
  ) {
    throw new AuthHttpError(result.status, 'INVALID_SESSIONS_RESPONSE', null);
  }
  return {
    currentSessionId: body.currentSessionId,
    sessions: body.sessions.filter(isSession) as SessionsResult['sessions'],
  };
}

export async function revokeSession(
  sessionId: string,
  ownerId?: string | null
): Promise<void> {
  const result = await request('/api/sessions/revoke', {
    method: 'POST',
    headers: ownerHeaders(ownerId),
    body: JSON.stringify({ sessionId }),
  });
  if (result.ok) return;
  if (result.status === 401) throw new AuthHttpError(401, 'UNAUTHORIZED', null);
  if (result.status === 429 || result.status === 503) {
    throw new AuthUnavailableError(result.retryAfterMs);
  }
  throw new AuthHttpError(
    result.status,
    errorCode(result.body, 'SESSION_REVOKE_FAILED'),
    result.retryAfterMs
  );
}

export async function revokeOtherSessions(ownerId?: string | null): Promise<number> {
  const result = await request('/api/sessions/revoke-others', {
    method: 'POST',
    headers: ownerHeaders(ownerId),
  });
  if (result.ok) {
    const body = result.body as { revoked?: unknown } | null;
    return typeof body?.revoked === 'number' ? body.revoked : 0;
  }
  if (result.status === 401) throw new AuthHttpError(401, 'UNAUTHORIZED', null);
  if (result.status === 429 || result.status === 503) {
    throw new AuthUnavailableError(result.retryAfterMs);
  }
  throw new AuthHttpError(
    result.status,
    errorCode(result.body, 'SESSIONS_REVOKE_FAILED'),
    result.retryAfterMs
  );
}

/** The wallet owner is asserted separately. No wallet rows or routes are
 * serialized by this transport. Older pending days can still be flushed. */
export function metricsApi(ownerId: string, onError: (error: unknown) => void):
  import('../../services/productActivity').MetricsTransport {
  async function call(path: 'start' | 'activity' | 'events', body: object) {
    const result = await request('/api/metrics/' + path, {
      method: 'POST', headers: ownerHeaders(ownerId), body: JSON.stringify(body),
    });
    if (!result.ok) {
      const error = new AuthHttpError(result.status, errorCode(result.body, 'INVALID_RESPONSE'), result.retryAfterMs);
      onError(error);
      throw error;
    }
    return result;
  }

  async function start(): Promise<import('../../services/productActivity').MetricsEnrollment> {
    const result = await call('start', {});
    const value = result.body as Record<string, unknown> | null;
    if (result.status === 200 && value && Object.keys(value).length === 3) {
      const { generation, since, registeredAt } = value;
      if (generation === null && since === null && registeredAt === null) return { generation, since, registeredAt };
      if (typeof generation === 'string' &&
          /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(generation) &&
          typeof since === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(since) &&
          Number.isFinite(Date.parse(since)) && new Date(since).toISOString().slice(0, 10) === since &&
          (registeredAt === null || (typeof registeredAt === 'number' && Number.isSafeInteger(registeredAt) && registeredAt > 0))) {
        return { generation, since, registeredAt };
      }
    }
    throw new AuthHttpError(result.status, 'INVALID_METRICS_RESPONSE', null);
  }

  async function deliver(path: 'activity' | 'events', body: object): Promise<'ok' | 'revoked'> {
    try {
      const result = await call(path, body);
      if (result.status !== 204) throw new AuthHttpError(result.status, 'INVALID_METRICS_RESPONSE', null);
      return 'ok';
    } catch (error) {
      if (error instanceof AuthHttpError && error.status === 409 &&
          error.code === 'METRICS_CONSENT_CHANGED') return 'revoked';
      throw error;
    }
  }

  return {
    start,
    send: (consentId, days) => deliver('activity', { consentId, days }),
    sendEvents: (generation, events) => deliver('events', { generation, events: events.map(
      ({ delivery, day, platform, kind, lag }) => ({ delivery, day, platform, kind, lag })) }),
  };
}
