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

describe('request deadlines', () => {
  for (const phase of ['fetch', 'body']) {
    it(`aborts a stalled ${phase} and returns an offline error even without abort support`, async () => {
      let requestSignal: AbortSignal | undefined;
      const transport = createFetchTransport({
        expectedOwner: 'user_a',
        timeoutMs: 20,
        fetchImpl: async (_, init) => {
          requestSignal = init?.signal ?? undefined;
          if (phase === 'fetch') return new Promise<Response>(() => {});
          return new Response(new ReadableStream());
        },
      });
      await assert.rejects(transport.me(), (error) =>
        error instanceof SyncNetworkError && error.cause instanceof Error && error.cause.name === 'RequestTimeout');
      assert.ok(requestSignal?.aborted);
    });
  }

  it('respects caller cancellation and a confirmed 401 even when its body stalls', async () => {
    const controller = new AbortController();
    controller.abort();
    const transport = transportWith([new Response(new ReadableStream(), { status: 401 })]);
    await assert.rejects(transport.me(controller.signal), { name: 'AbortError' });
    await assert.rejects(transport.me(), SyncAuthError);
  });
});
