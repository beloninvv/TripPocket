import assert from 'node:assert/strict';
import { it, type TestContext } from 'node:test';
import { synchronized, watchUpdates } from '../../src/lib/pwaUpdates';
import type { SyncStatus } from '../../src/sync/types';

const clean: SyncStatus = {
  userId: 'owner', bootstrap: 'complete', state: 'success', issue: null, httpStatus: null,
  cursor: '1', pendingCount: 0, inflightCount: 0, conflictCount: 0, lastError: null,
  lastRunAt: 1, lastSuccessAt: 1, nextRetryAt: null,
};

it('only a clean, synchronized wallet may restart', () => {
  assert.ok(synchronized(clean));
  assert.equal(synchronized(null), false);
  for (const state of ['running', 'idle', 'offline', 'conflict', 'paused_auth', 'account_changed', 'error'] as const) {
    assert.equal(synchronized({ ...clean, state }), false, state);
  }
  for (const field of ['inflightCount', 'pendingCount', 'conflictCount']) {
    assert.equal(synchronized({ ...clean, [field]: 1 }), false, field);
  }
  assert.equal(synchronized({ ...clean, bootstrap: 'required' }), false);
});

const settle = () => new Promise<void>(resolve => setImmediate(resolve));

async function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: 1_700_000_000_000 });
  t.mock.method(performance, 'now', () => Date.now());
  const win = new EventTarget();
  let editing = false;
  const doc = Object.assign(new EventTarget(), {
    hidden: false, activeElement: { matches: () => editing }, querySelector: () => null,
  });
  const network = { onLine: true };
  const storage = new Map<string, string>();
  let reloads = 0;
  let checks = 0;
  const url = { pathname: '/', reload() { reloads++; } };
  const globals = {
    window: win, document: doc, location: url, navigator: network,
    sessionStorage: {
      getItem: (key: string) => storage.get(key), setItem: (k: string, v: string) => storage.set(k, v),
      removeItem: (key: string) => storage.delete(key),
    },
  };
  const watchers: ReturnType<typeof watchUpdates>[] = [];
  t.after(() => { for (const watcher of watchers) watcher.dispose(); });
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const controller = Object.assign(new EventTarget(), { state: 'activated' }) as ServiceWorker;
  type Waiting = { postMessage: (data: { type: string }, ports: MessagePort[]) => void };
  const registration = Object.assign(new EventTarget(), {
    installing: null, waiting: null as Waiting | null, update: async () => { checks++; },
  });
  const container = { controller, ready: Promise.resolve(registration) } as unknown as ServiceWorkerContainer;
  const holds = new Set<symbol>();
  let status: () => Promise<SyncStatus | null> = async () => clean;
  const attach = () => {
    const watcher = watchUpdates(container, holds, () => status());
    watchers.push(watcher);
    return watcher;
  };
  const watcher = attach();
  await settle();
  const advance = async (ms: number) => { t.mock.timers.tick(ms); await settle(); };
  return { win, doc, network, holds, watcher, controller, registration, url, attach, advance, checks: () => checks,
    reloads: () => reloads, edit: (value: boolean) => { editing = value; },
    status: (read: typeof status) => { status = read; } };
}

it('checks on mount, foreground, reconnect and hourly while visible, coalescing wake events', async t => {
  const b = await setup(t);
  assert.equal(b.checks(), 1);
  b.doc.hidden = true;
  await b.advance(3_600_000);
  assert.equal(b.checks(), 1);
  b.doc.hidden = false;
  b.doc.dispatchEvent(new Event('visibilitychange'));
  b.win.dispatchEvent(new Event('focus'));
  b.win.dispatchEvent(new Event('pageshow'));
  await settle();
  assert.equal(b.checks(), 2);
  await b.advance(3_600_000);
  assert.equal(b.checks(), 3);
  b.network.onLine = false;
  await b.advance(3_600_000);
  assert.equal(b.checks(), 3);
  b.network.onLine = true;
  b.win.dispatchEvent(new Event('online'));
  await settle();
  assert.equal(b.checks(), 4);
  b.watcher.dispose();
  await b.advance(3_600_000);
  b.win.dispatchEvent(new Event('focus'));
  assert.equal(b.checks(), 4);
});

it('defers a verified replacement across drafts, modal routes, active inputs and pending writes', async t => {
  const b = await setup(t);
  b.holds.add(Symbol());
  b.watcher.replacementReady(b.controller, 'next');
  await b.advance(12_000);
  b.holds.clear();
  b.url.pathname = '/fund/entry';
  await b.advance(12_000);
  b.url.pathname = '/settings';
  b.edit(true);
  await b.advance(12_000);
  b.edit(false);
  b.status(async () => ({ ...clean, pendingCount: 1 }));
  await b.advance(12_000);
  b.status(async () => { throw new Error('status unavailable'); });
  await b.advance(12_000);
  assert.equal(b.reloads(), 0);
  b.status(async () => clean);
  await b.advance(12_000);
  assert.equal(b.reloads(), 1);
  b.watcher.dispose();
  const retry = b.attach();
  retry.currentReady('old');
  retry.replacementReady(b.controller, 'next');
  await b.advance(12_000);
  assert.equal(b.reloads(), 1, 'a stale document cannot cause a reload loop');
  retry.dispose();
  const updated = b.attach();
  updated.currentReady('next');
  updated.dispose();
  const later = b.attach();
  later.replacementReady(b.controller, 'next');
  await b.advance(12_000);
  assert.equal(b.reloads(), 2, 'successful activation clears the guard for future rollbacks');
});

it('rechecks input and account lifetime after an asynchronous status read', async t => {
  const b = await setup(t);
  let release!: () => void;
  b.status(() => new Promise(resolve => { release = () => resolve(clean); }));
  b.watcher.replacementReady(b.controller, 'next');
  await b.advance(12_000);
  b.win.dispatchEvent(new Event('input'));
  release();
  await settle();
  assert.equal(b.reloads(), 0);
  await b.advance(12_000);
  b.watcher.dispose();
  release();
  await settle();
  await b.advance(60_000);
  assert.equal(b.reloads(), 0);
});

it('declines activation if typing resumes or the waiting worker changes during confirmation', async t => {
  const b = await setup(t);
  const replies: string[] = [];
  let action: () => void = () => b.win.dispatchEvent(new Event('input'));
  let attempts = 0;
  const pending = {
    postMessage(data: { type: string }, [port]: MessagePort[]) {
      assert.equal(data.type, 'REQUEST_UPDATE');
      attempts++;
      action();
      port.onmessage = event => replies.push(event.data);
      port.postMessage('CONFIRM_UPDATE');
      t.after(() => port.close());
    },
  };
  b.registration.waiting = pending;
  b.registration.dispatchEvent(new Event('updatefound'));
  const attempt = async () => {
    await b.advance(12_000);
    await settle();
    await settle();
  };
  await attempt();
  assert.equal(attempts, 1);
  assert.deepEqual(replies, []);
  action = () => { b.registration.waiting = { ...pending }; };
  await attempt();
  assert.equal(attempts, 2);
  assert.deepEqual(replies, []);
  action = () => {};
  await attempt();
  assert.equal(attempts, 3);
  assert.deepEqual(replies, ['APPLY_UPDATE']);
  assert.equal(b.reloads(), 0, 'wait for the actual new controller and its cache');
});

it('holds a new controller through a long press, offline period and hidden page', async t => {
  const b = await setup(t);
  b.win.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerId: 7 }));
  b.watcher.replacementReady(b.controller, 'next');
  await b.advance(60_000);
  assert.equal(b.reloads(), 0);
  b.win.dispatchEvent(Object.assign(new Event('pointerup'), { pointerId: 7 }));
  b.network.onLine = false;
  await b.advance(60_000);
  assert.equal(b.reloads(), 0);
  b.doc.hidden = true;
  b.network.onLine = true;
  b.win.dispatchEvent(new Event('online'));
  await b.advance(60_000);
  assert.equal(b.reloads(), 0);
  b.doc.hidden = false;
  b.doc.dispatchEvent(new Event('visibilitychange'));
  await b.advance(1499);
  assert.equal(b.reloads(), 0);
  await b.advance(1);
  assert.equal(b.reloads(), 1);
});
