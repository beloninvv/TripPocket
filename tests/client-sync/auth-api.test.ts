import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  AuthChallengeError,
  AuthHttpError,
  AuthInvalidCodeError,
  AuthRateLimitError,
  AuthUnavailableError,
  fetchAuthConfig,
  fetchMe,
  listSessions,
  metricsApi,
  isAccountMismatch,
  parseRetryAfter,
  requestOtp,
  revokeOtherSessions,
  revokeSession,
  signOut,
  verifyOtp,
} from '../../src/providers/auth/authApi';

const originalFetch = globalThis.fetch;

type Call = { url: string; init: RequestInit | undefined };

function mockFetch(
  handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>
): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return calls;
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function ownerHeader(call: Call): string | null {
  const headers = call.init?.headers;
  if (!headers) return null;
  if (headers instanceof Headers) return headers.get('x-trippocket-owner');
  if (Array.isArray(headers)) {
    return headers.find(([name]) => name === 'x-trippocket-owner')?.[1] ?? null;
  }
  return (headers as Record<string, string>)['x-trippocket-owner'] ?? null;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('voluntary metrics transport', () => {
  const consentId = 'c3e19c4b-ad25-41de-90d4-071b1691244e';

  it('binds every request to the wallet owner and sends only consent and calendar days', async () => {
    const api = metricsApi('owner', () => assert.fail('Unexpected error'));
    const calls = mockFetch((url, init) => url.endsWith('/activity')
      ? new Response(null, { status: 204 })
      : init?.method === 'GET' ? json({ consentId: null, since: null }) : json({ consentId, since: '2026-03-01' }));
    assert.deepEqual(await api.consent(), { consentId: null, since: null });
    assert.deepEqual(await api.consent(true), { consentId, since: '2026-03-01' });
    assert.equal(await api.send(consentId, ['2026-03-02']), 'ok');
    assert.deepEqual(calls.map(c => c.init?.body), [
      undefined, JSON.stringify({ enabled: true }), JSON.stringify({ consentId, days: ['2026-03-02'] }),
    ]);
    for (const call of calls) {
      assert.equal(ownerHeader(call), 'owner');
      assert.equal(call.init?.cache, 'no-store');
      assert.equal(call.init?.credentials, 'same-origin');
    }
  });

  it('rejects invalid consent, incomplete uploads and mixed accounts', async () => {
    const errors: unknown[] = [];
    const api = metricsApi('owner', e => errors.push(e));
    for (const invalid of [{}, { consentId, since: '2026-02-29' }, { consentId, since: null },
      { consentId: 'invalid', since: '2026-01-01' }, { consentId: null, since: null, extra: true }]) {
      mockFetch(() => json(invalid));
      await assert.rejects(api.consent(), AuthHttpError);
    }
    mockFetch(() => json({}));
    await assert.rejects(api.send(consentId, ['2026-03-02']), AuthHttpError);
    mockFetch(() => json({ error: 'METRICS_CONSENT_CHANGED' }, 409));
    assert.equal(await api.send(consentId, ['2026-03-02']), 'revoked');
    mockFetch(() => json({ error: 'ACCOUNT_CHANGED' }, 409));
    await assert.rejects(api.send(consentId, ['2026-03-02']), isAccountMismatch);
    assert.equal(isAccountMismatch(errors.at(-1)), true);
  });
});

it('distinguishes cookie owner changes from retryable or unrelated failures', () => {
  assert.equal(isAccountMismatch(new AuthHttpError(409, 'ACCOUNT_MISMATCH', null)), true);
  assert.equal(isAccountMismatch(new AuthHttpError(409, 'ACCOUNT_CHANGED', null)), true);
  assert.equal(isAccountMismatch(new AuthHttpError(503, 'SIGN_OUT_UNAVAILABLE', 5000)), false);
  assert.equal(isAccountMismatch(new AuthHttpError(409, 'SYNC_CONFLICT', null)), false);
});

describe('auth client retry parsing', () => {
  it('parses seconds, HTTP dates and invalid values', () => {
    assert.equal(parseRetryAfter('7'), 7000);
    assert.equal(parseRetryAfter('0'), 0);
    assert.equal(parseRetryAfter(null), null);
    assert.equal(parseRetryAfter('not-a-date'), null);
    const future = new Date(Date.now() + 30_000).toUTCString();
    const parsed = parseRetryAfter(future);
    assert.ok(parsed !== null && parsed > 20_000 && parsed <= 31_000);
  });
});

describe('auth config', () => {
  it('reads only the public widget settings', async () => {
    const calls = mockFetch(() =>
      json({ challengeRequired: true, siteKey: 'site-key', action: 'trippocket-otp' })
    );
    assert.deepEqual(await fetchAuthConfig(), {
      challengeRequired: true,
      siteKey: 'site-key',
      action: 'trippocket-otp',
    });
    assert.equal(calls[0]?.url, '/api/auth-config');
    assert.equal(calls[0]?.init?.credentials, 'same-origin');
    assert.equal(calls[0]?.init?.cache, 'no-store');
  });

  it('rejects a malformed config instead of guessing', async () => {
    mockFetch(() => json({ challengeRequired: true, siteKey: null }));
    await assert.rejects(
      () => fetchAuthConfig(),
      (error) => error instanceof AuthHttpError && error.code === 'INVALID_AUTH_CONFIG'
    );
  });

  it('surfaces a 503 as retryable unavailability', async () => {
    mockFetch(() => json({ error: 'AUTH_CONFIG_UNAVAILABLE' }, 503, { 'retry-after': '5' }));
    await assert.rejects(
      () => fetchAuthConfig(),
      (error) => error instanceof AuthHttpError && error.status === 503 && error.retryAfterMs === 5000
    );
  });
});

describe('OTP client', () => {
  it('treats the generic accepted response as success without invitation details', async () => {
    mockFetch(() => json({ status: 'accepted' }, 202));
    assert.deepEqual(await requestOtp('person@example.com', 'token'), { status: 'accepted' });
  });

  it('maps a failed challenge to a dedicated error', async () => {
    mockFetch(() => json({ error: 'CHALLENGE_FAILED' }, 403));
    await assert.rejects(
      () => requestOtp('person@example.com', 'token'),
      (error) => error instanceof AuthChallengeError
    );
  });

  it('maps 429 with Retry-After to a rate-limit error', async () => {
    mockFetch(() => json({ error: 'RATE_LIMITED' }, 429, { 'retry-after': '12' }));
    await assert.rejects(
      () => requestOtp('person@example.com'),
      (error) => error instanceof AuthRateLimitError && error.retryAfterMs === 12_000
    );
  });

  it('maps a wrong or expired code to an invalid-code error', async () => {
    mockFetch(() => json({ error: 'INVALID_CODE' }, 401));
    await assert.rejects(
      () => verifyOtp('person@example.com', '12345678'),
      (error) => error instanceof AuthInvalidCodeError
    );
  });

  it('returns the signed-in user on verify', async () => {
    mockFetch(() =>
      json({
        user: { id: 'user_1', email: 'person@example.com', name: 'Person' },
      })
    );
    assert.deepEqual(await verifyOtp('person@example.com', '12345678'), {
      id: 'user_1',
      email: 'person@example.com',
      name: 'Person',
    });
  });
});

describe('sessions client', () => {
  it('returns null for a clean unauthenticated /api/me', async () => {
    mockFetch(() => json({ error: 'UNAUTHORIZED' }, 401));
    assert.equal(await fetchMe(), null);
  });

  it('sends the expected owner on session and sign-out requests', async () => {
    const calls = mockFetch((url) => {
      if (url === '/api/sessions') {
        return json({ currentSessionId: 's1', sessions: [{ id: 's1' }] });
      }
      if (url === '/api/sessions/revoke') return new Response(null, { status: 204 });
      if (url === '/api/sessions/revoke-others') return json({ revoked: 2 });
      return new Response(null, { status: 204 });
    });

    await listSessions('user_1');
    await revokeSession('s2', 'user_1');
    await revokeOtherSessions('user_1');
    await signOut('user_1');

    for (const call of calls) {
      assert.equal(ownerHeader(call), 'user_1');
    }
  });

  it('does not report logout success on a retryable 503', async () => {
    mockFetch(() => json({ error: 'SIGN_OUT_UNAVAILABLE' }, 503, { 'retry-after': '5' }));
    await assert.rejects(
      () => signOut('user_1'),
      (error) => error instanceof AuthUnavailableError && error.retryAfterMs === 5000
    );
  });

  it('treats 401 on sign-out as already signed out', async () => {
    mockFetch(() => json({ error: 'UNAUTHORIZED' }, 401));
    await signOut('user_1');
  });
});
