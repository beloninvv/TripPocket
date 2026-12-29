import assert from 'node:assert/strict';
import { it } from 'node:test';
import { RequestTimeout } from '../../src/lib/requestDeadline';
import {
  AuthHttpError, AuthNetworkError, fetchAuthConfig, fetchMe, listSessions, metricsApi, requestOtp,
  revokeOtherSessions, revokeSession, signOut, verifyOtp,
} from '../../src/providers/auth/authApi';
import { SyncAccountChangedError, SyncProtocolError } from '../../src/sync/errors';
import {
  createFetchTransport, SyncAuthError, SyncHttpError, SyncNetworkError, SYNC_OWNER_HEADER,
} from '../../src/sync/transport';

const settle = () => new Promise<void>(resolve => setImmediate(resolve));
const stalled = () => new Promise<Response>(() => {});
const unavailable = () => { throw new TypeError('Fetch failed'); };
const owner = 'user_a';

it('retries auth config and /me once on connection loss, without changing credentials', async t => {
  const config = { challengeRequired: true, siteKey: 'key', action: 'otp' };
  const user = { id: owner, email: 'person@example.com', name: 'Person' };
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    calls.push(path);
    assert.equal(init.method, 'GET');
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.cache, 'no-store');
    if (calls.length % 2) unavailable();
    return Response.json(path === '/api/me' ? { user } : config);
  });
  assert.deepEqual(await fetchAuthConfig(), config);
  assert.deepEqual(await fetchMe(), user);
  assert.deepEqual(calls, ['/api/auth-config', '/api/auth-config', '/api/me', '/api/me']);
});

it('retries a stalled sync GET before the deadline with the same owner and cursor', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const signals: AbortSignal[] = [];
  const page = { changes: [], nextCursor: '12', hasMore: false };
  const transport = createFetchTransport({
    expectedOwner: owner,
    fetchImpl: async (url, init) => {
      assert.equal(url, '/api/sync/pull?cursor=12&limit=10');
      assert.equal(new Headers(init?.headers).get(SYNC_OWNER_HEADER), owner);
      signals.push(init!.signal!);
      return signals.length === 1 ? stalled() : Response.json(page);
    },
  });
  const reading = transport.pull('12', 10);
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(signals.length, 2);
  assert.equal(signals[0]?.aborted, true);
  assert.equal(signals[1]?.aborted, false);
  assert.deepEqual(await reading, page);
});

it('retains the owner assertion on session reads and surfaces a changed account', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/sessions');
    assert.equal(new Headers(init.headers).get(SYNC_OWNER_HEADER), owner);
    if (++calls === 1) unavailable();
    return Response.json({ error: 'ACCOUNT_CHANGED' }, { status: 409 });
  });
  await assert.rejects(listSessions(owner), error =>
    error instanceof AuthHttpError && error.status === 409 && error.code === 'ACCOUNT_CHANGED');
  assert.equal(calls, 2);
});

it('keeps waiting for a confirmed HTTP response body after the connection cutoff', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => new Response(body, {
    status: 429, headers: { 'Retry-After': '8' },
  }));
  const reading = fetchMe();
  await settle();
  t.mock.timers.tick(5000);
  await settle();
  stream.close();
  await assert.rejects(reading, error =>
    error instanceof AuthHttpError && error.status === 429 && error.retryAfterMs === 8000);
  assert.equal(fetchMock.mock.callCount(), 1);
});

it('bounds both attempts and the second response body by the original deadline', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const signals: AbortSignal[] = [];
  t.mock.method(globalThis, 'fetch', async (_: string, init: RequestInit) => {
    signals.push(init.signal!);
    return signals.length === 1 ? stalled() : new Response(new ReadableStream());
  });
  const done = assert.rejects(fetchMe(), error =>
    error instanceof AuthNetworkError && error.cause instanceof RequestTimeout);
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(signals.length, 2);
  t.mock.timers.tick(9999);
  await settle();
  assert.equal(signals[1]?.aborted, false);
  t.mock.timers.tick(1);
  await done;
  assert.ok(signals.every(signal => signal.aborted));
});

it('does not retry after cancellation, an expired deadline or the short startup budget', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const controller = new AbortController();
  const fetchMock = t.mock.method(globalThis, 'fetch', stalled);
  const transport = createFetchTransport({ expectedOwner: owner });
  const cancelled = transport.me(controller.signal);
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.equal(fetchMock.mock.callCount(), 1);
  const expired = fetchMe();
  t.mock.timers.tick(15_000);
  await assert.rejects(expired, AuthNetworkError);
  assert.equal(fetchMock.mock.callCount(), 2);
  fetchMock.mock.mockImplementation(async () => unavailable());
  await assert.rejects(fetchMe({ timeoutMs: 1500 }), AuthNetworkError);
  assert.equal(fetchMock.mock.callCount(), 3);
});

it('does not retry offline, on a fetch abort or after receiving HTTP headers', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')!;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
  t.after(() => { Object.defineProperty(globalThis, 'navigator', original); });
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => unavailable());
  await assert.rejects(fetchMe(), AuthNetworkError);
  assert.equal(fetchMock.mock.callCount(), 1);
  Object.defineProperty(globalThis, 'navigator', original);
  fetchMock.mock.mockImplementation(async () => { throw new DOMException('Cancel', 'AbortError'); });
  await assert.rejects(fetchMe(), AuthNetworkError);
  assert.equal(fetchMock.mock.callCount(), 2);
  for (const status of [200, 401, 403, 409, 429, 500, 503]) {
    const response = new Response('invalid', { status, headers: { 'Retry-After': '8' } });
    const once = t.mock.method(globalThis, 'fetch', async () => response);
    if (status === 401) assert.equal(await fetchMe(), null);
    else await assert.rejects(fetchMe(), AuthHttpError);
    assert.equal(once.mock.callCount(), 1);
    once.mock.restore();
  }
});

it('keeps sync session, owner, HTTP backoff, protocol and body errors final', async () => {
  for (const [response, expected] of [
    [new Response(null, { status: 401 }), SyncAuthError],
    [Response.json({ error: 'ACCOUNT_CHANGED' }, { status: 409 }), SyncAccountChangedError],
    [new Response('{'), SyncProtocolError],
    [new Response(new ReadableStream({ start(c) { c.error(new TypeError('broken body')); } })), SyncNetworkError],
    ...[429, 503].map(status => [new Response(null, { status, headers: { 'Retry-After': '7' } }), SyncHttpError] as const),
  ] as const) {
    let calls = 0;
    const transport = createFetchTransport({ expectedOwner: owner, fetchImpl: async () => {
      calls++;
      return response;
    } });
    await assert.rejects(transport.me(), error => error instanceof expected &&
      (!(error instanceof SyncHttpError) || error.retryAfterMs === 7000));
    assert.equal(calls, 1);
  }
});

it('stops after two failed reads and never replays any writes', async t => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => unavailable());
  const transport = createFetchTransport({ expectedOwner: owner });
  await assert.rejects(transport.me(), SyncNetworkError);
  assert.equal(fetchMock.mock.callCount(), 2);
  await assert.rejects(transport.push([]), SyncNetworkError);
  assert.equal(fetchMock.mock.callCount(), 3);
  const metrics = metricsApi(owner, () => {});
  for (const write of [
    () => requestOtp('person@example.com'), () => verifyOtp('person@example.com', '12345678'),
    () => signOut(owner), () => revokeSession('s', owner), () => revokeOtherSessions(owner),
    () => metrics.start(), () => metrics.send('generation', []), () => metrics.sendEvents('generation', []),
  ]) {
    const before = fetchMock.mock.callCount();
    await assert.rejects(write(), AuthNetworkError);
    assert.equal(fetchMock.mock.callCount(), before + 1);
  }
});
