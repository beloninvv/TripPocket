import { withDeadline } from '../lib/requestDeadline';
import { SyncAccountChangedError, SyncProtocolError } from './errors';
import type { WireOperation } from './types';

/** Header that binds an HTTP sync request to the account file it came from. */
export const SYNC_OWNER_HEADER = 'x-trippocket-owner';

/** Server rejected the session. The engine pauses without dropping the queue. */
export class SyncAuthError extends Error {
  readonly code = 'UNAUTHORIZED';
  constructor() {
    super('Sync session is not authorized');
    this.name = 'SyncAuthError';
  }
}

/** Non-2xx response that is not an auth failure. */
export class SyncHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly body: unknown,
    readonly retryAfterMs: number | null
  ) {
    super(`Sync HTTP ${status} ${code}`);
    this.name = 'SyncHttpError';
  }
}

/** Transport-level failure (offline, DNS, aborted response). */
export class SyncNetworkError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = 'SyncNetworkError';
  }
}

export type SyncTransport = {
  /**
   * Account this transport is irrevocably bound to. It is not a mutable global:
   * every request carries this owner as an assertion and the server compares it
   * with the authenticated session before doing any sync work. The session
   * remains the only source of truth for the actual owner.
   */
  readonly expectedOwner: string;
  /** Returns the raw `/api/me` JSON. The engine validates the owner id. */
  me(signal?: AbortSignal): Promise<unknown>;
  push(operations: WireOperation[], signal?: AbortSignal): Promise<unknown>;
  pull(cursor: string, limit: number, signal?: AbortSignal): Promise<unknown>;
};

export type FetchTransportOptions = {
  /** Owner-bound account this transport is created for. Required. */
  expectedOwner: string;
  /** Defaults to same-origin relative `/api`. */
  basePath?: string;
  fetchImpl?: typeof fetch;
  credentials?: RequestCredentials;
  timeoutMs?: number;
};

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return null;
}

async function readJson(response: Response): Promise<{ body: unknown; malformed: boolean }> {
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new SyncNetworkError('Sync response body could not be read', error);
  }
  if (text.length === 0) return { body: null, malformed: false };
  try {
    return { body: JSON.parse(text) as unknown, malformed: false };
  } catch {
    return { body: null, malformed: true };
  }
}

function errorCode(body: unknown, fallback: string): string {
  if (typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string') {
    return (body as { error: string }).error;
  }
  return fallback;
}

/**
 * Browser/PWA transport. It only uses same-origin relative URLs and the
 * session cookie; it never reads or writes tokens in localStorage and imports
 * no Node or server modules.
 *
 * The expected owner is fixed when the transport is created for one account.
 * Push and pull send it in `X-TripPocket-Owner`; the server atomically compares
 * it with the authenticated session. A `409 ACCOUNT_CHANGED` response becomes
 * a `SyncAccountChangedError`, which pauses the engine without dropping the
 * queue.
 */
export function createFetchTransport(options: FetchTransportOptions): SyncTransport {
  const expectedOwner = options.expectedOwner;
  if (typeof expectedOwner !== 'string' || expectedOwner.length === 0) {
    throw new Error('Sync transport requires an expected owner');
  }
  const basePath = options.basePath ?? '/api';
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const credentials = options.credentials ?? 'include';

  function ownerHeaders(): Record<string, string> {
    return { [SYNC_OWNER_HEADER]: expectedOwner };
  }

  async function request(
    path: string,
    init: RequestInit,
    signal?: AbortSignal
  ): Promise<{ status: number; ok: boolean; body: unknown; retryAfterMs: number | null }> {
    let response: Response;
    let parsed: Awaited<ReturnType<typeof readJson>>;
    try {
      ({ response, parsed } = await withDeadline(async (requestSignal) => {
        const response = await fetchImpl(`${basePath}${path}`, {
          ...init, credentials, cache: 'no-store', signal: requestSignal,
        });
        if (response.status === 401) throw new SyncAuthError();
        return { response, parsed: await readJson(response) };
      }, signal, options.timeoutMs));
    } catch (error) {
      if (error instanceof SyncAuthError || error instanceof SyncNetworkError) throw error;
      if (error instanceof Error && error.name === 'AbortError') throw error;
      throw new SyncNetworkError('Sync request failed', error);
    }
    if (response.status === 409 && errorCode(parsed.body, '') === 'ACCOUNT_CHANGED') {
      throw new SyncAccountChangedError(expectedOwner, null);
    }
    // A malformed 2xx payload is a protocol failure, not offline. Error
    // statuses still surface their HTTP code when the body is unparseable.
    if (parsed.malformed && response.ok) {
      throw new SyncProtocolError('Sync response was not valid JSON');
    }
    return {
      status: response.status,
      ok: response.ok,
      body: parsed.body,
      retryAfterMs: parseRetryAfter(response.headers.get('retry-after')),
    };
  }

  return {
    expectedOwner,

    async me(signal) {
      const result = await request('/me', { method: 'GET', headers: { accept: 'application/json' } }, signal);
      if (!result.ok) {
        throw new SyncHttpError(result.status, errorCode(result.body, 'HTTP_ERROR'), result.body, result.retryAfterMs);
      }
      return result.body;
    },

    async push(operations, signal) {
      const result = await request(
        '/sync/push',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            ...ownerHeaders(),
          },
          body: JSON.stringify({ operations }),
        },
        signal
      );
      if (!result.ok) {
        throw new SyncHttpError(result.status, errorCode(result.body, 'HTTP_ERROR'), result.body, result.retryAfterMs);
      }
      return result.body;
    },

    async pull(cursor, limit, signal) {
      const query = `?cursor=${encodeURIComponent(cursor)}&limit=${encodeURIComponent(String(limit))}`;
      const result = await request(
        '/sync/pull' + query,
        { method: 'GET', headers: { accept: 'application/json', ...ownerHeaders() } },
        signal
      );
      if (!result.ok) {
        throw new SyncHttpError(result.status, errorCode(result.body, 'HTTP_ERROR'), result.body, result.retryAfterMs);
      }
      return result.body;
    },
  };
}
