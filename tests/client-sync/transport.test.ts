import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SyncAccountChangedError, SyncProtocolError } from '../../src/sync/errors';
import {
  createFetchTransport,
  SyncAuthError,
  SyncHttpError,
  SyncNetworkError,
  SYNC_OWNER_HEADER,
} from '../../src/sync/transport';

type Captured = {
  url: string;
  init: RequestInit;
};

function transportWith(
  responses: Array<Response | (() => never)>,
  captured: Captured[] = []
): ReturnType<typeof createFetchTransport> {
  let index = 0;
  return createFetchTransport({
    expectedOwner: 'user_a',
    basePath: '/api',
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
      captured.push({ url: String(input), init: init ?? {} });
      const next = responses[index++];
      if (typeof next === 'function') return next();
      if (!next) throw new Error('Unexpected fetch call');
      return next;
    }) as typeof fetch,
  });
}

describe('owner-bound fetch transport', () => {
  it('sends the immutable owner assertion on push and pull', async () => {
    const captured: Captured[] = [];
    const transport = transportWith(
      [
        new Response(JSON.stringify({ results: [], cursor: '0' }), { status: 200 }),
        new Response(JSON.stringify({ changes: [], nextCursor: '0', hasMore: false }), {
          status: 200,
        }),
      ],
      captured
    );

    await transport.push([], undefined);
    await transport.pull('0', 10, undefined);

    assert.equal(captured.length, 2);
    for (const call of captured) {
      assert.equal(new Headers(call.init.headers).get(SYNC_OWNER_HEADER), 'user_a');
      assert.equal(call.init.credentials, 'include');
      assert.equal(call.init.cache, 'no-store');
    }
    assert.equal(captured[0]!.url, '/api/sync/push');
    assert.equal(captured[0]!.init.method, 'POST');
    assert.deepEqual(JSON.parse(String(captured[0]!.init.body)), { operations: [] });
    assert.equal(captured[1]!.url, '/api/sync/pull?cursor=0&limit=10');
  });

  it('maps 401, ACCOUNT_CHANGED and 5xx to explicit typed failures', async () => {
    await assert.rejects(
      () => transportWith([new Response('not json', { status: 401 })]).me(),
      SyncAuthError
    );

    await assert.rejects(
      () =>
        transportWith([
          new Response(JSON.stringify({ error: 'ACCOUNT_CHANGED' }), { status: 409 }),
        ]).pull('0', 1),
      SyncAccountChangedError
    );

    await assert.rejects(
      () => transportWith([new Response('upstream down', { status: 503 })]).pull('0', 1),
      (error: unknown) => error instanceof SyncHttpError && error.status === 503
    );

    await assert.rejects(
      () =>
        transportWith([
          () => {
            throw new TypeError('network down');
          },
        ]).me(),
      SyncNetworkError
    );
  });

  it('treats malformed successful JSON as a protocol error, not offline', async () => {
    await assert.rejects(
      () => transportWith([new Response('<html>', { status: 200 })]).me(),
      SyncProtocolError
    );
  });
});
