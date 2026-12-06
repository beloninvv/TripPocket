import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FastifyRequest } from 'fastify';
import { assertTrustedBrowserOrigin } from '../../src/http/csrf.js';
import { HttpError } from '../../src/http/errors.js';

function request(
  method: string,
  headers: Record<string, string>
): FastifyRequest {
  return { method, headers } as unknown as FastifyRequest;
}

const ORIGIN = 'https://trippocket.example';

describe('CSRF origin policy', () => {
  it('does not require an Origin for safe methods', () => {
    assert.doesNotThrow(() =>
      assertTrustedBrowserOrigin(request('GET', {}), ORIGIN)
    );
    assert.doesNotThrow(() =>
      assertTrustedBrowserOrigin(request('HEAD', {}), ORIGIN)
    );
  });

  it('accepts an exact same-origin mutation', () => {
    assert.doesNotThrow(() =>
      assertTrustedBrowserOrigin(
        request('POST', { origin: ORIGIN, 'sec-fetch-site': 'same-origin' }),
        ORIGIN
      )
    );
  });

  it('rejects a missing Origin on a mutation', () => {
    assert.throws(
      () => assertTrustedBrowserOrigin(request('POST', {}), ORIGIN),
      (error: unknown) => error instanceof HttpError && error.statusCode === 403
    );
  });

  it('rejects a different Origin on a mutation', () => {
    assert.throws(
      () =>
        assertTrustedBrowserOrigin(
          request('POST', { origin: 'https://evil.example' }),
          ORIGIN
        ),
      (error: unknown) => error instanceof HttpError && error.statusCode === 403
    );
  });

  it('rejects cross-site Fetch Metadata on a mutation', () => {
    assert.throws(
      () =>
        assertTrustedBrowserOrigin(
          request('POST', { origin: ORIGIN, 'sec-fetch-site': 'cross-site' }),
          ORIGIN
        ),
      (error: unknown) => error instanceof HttpError && error.statusCode === 403
    );
  });
});
