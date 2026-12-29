import assert from 'node:assert/strict';
import { it, type TestContext } from 'node:test';
import {
  checkInstalledUpdate, offersUpdate, synchronized, watchController, watchUpdates, type UpdateState,
} from '../../src/lib/pwaUpdates';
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

async function setup(t: TestContext, locked = false) {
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
  const watchers: { dispose(): void }[] = [];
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
  const container = Object.assign(new EventTarget(), { controller, ready: Promise.resolve(registration) }) as unknown as ServiceWorkerContainer;
  const holds = new Set<symbol>();
  let status: () => Promise<SyncStatus | null> = async () => clean;
  let state: UpdateState = 'idle';
  const attach = () => {
    const watcher = watchUpdates(container, holds, () => status(), next => { state = next; }, locked);
    watchers.push(watcher);
    return watcher;
  };
  const watcher = attach();
  const observe = (build: string, report: (status: string) => void) => {
    const observer = watchController(container, build, watcher, report);
    watchers.push(observer);
    return observer;
  };
  await settle();
  const advance = async (ms: number) => { t.mock.timers.tick(ms); await settle(); };
  return { win, doc, network, holds, watcher, controller, registration, url, attach, advance, container, observe,
    state: () => state, checks: () => checks,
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
  await settle();
  retry.currentReady('old');
  retry.replacementReady(b.controller, 'next');
  await b.advance(12_000);
  assert.equal(b.reloads(), 1, 'a stale document cannot cause a reload loop');
  retry.dispose();
  const updated = b.attach();
  updated.currentReady('next');
  updated.dispose();
  const later = b.attach();
  await settle();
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

it('checks an installed shell before opening a wallet, without requesting activation', async t => {
  const b = await setup(t);
  b.watcher.dispose();
  await b.advance(3000);
  let requested = false;
  b.registration.waiting = { postMessage() { requested = true; } };
  await checkInstalledUpdate(b.container);
  const watcher = b.attach();
  await settle();
  assert.equal(b.checks(), 2, 'account opening shares the early check');
  assert.equal(b.state(), 'waiting', 'an already installed worker is visible in the profile');
  assert.equal(requested, false);
  watcher.dispose();
  await b.advance(3000);
  b.network.onLine = false;
  await checkInstalledUpdate(b.container);
  assert.equal(b.checks(), 2);
});

// Allow the status read and both directions of the MessageChannel to settle.
async function exchange() {
  await settle();
  await settle();
  await settle();
}

function offer(t: TestContext, b: Awaited<ReturnType<typeof setup>>, beforeConfirm?: () => void) {
  const replies: string[] = [];
  const worker = Object.assign(new EventTarget(), {
    state: 'installed',
    postMessage(data: { type: string }, [port]: MessagePort[]) {
      assert.equal(data.type, 'REQUEST_UPDATE');
      t.after(() => port.close());
      port.onmessage = event => replies.push(event.data);
      beforeConfirm?.();
      port.postMessage('CONFIRM_UPDATE');
    },
  });
  b.registration.waiting = worker;
  b.registration.dispatchEvent(new Event('updatefound'));
  return {
    replies,
    async activate() {
      b.registration.waiting = null;
      worker.state = 'activated';
      Object.assign(b.container, { controller: worker });
      b.watcher.replacementReady(worker as unknown as ServiceWorker, 'next');
      await settle();
    },
  };
}

it('applies a ready build on the untouched first PIN screen as soon as the first sync succeeds', async t => {
  const b = await setup(t, true);
  let reads = 0;
  b.status(async () => ++reads === 1 ? { ...clean, state: 'running' } : clean);
  const update = offer(t, b);
  await b.advance(0);
  assert.deepEqual(update.replies, []);
  await b.advance(500);
  await settle();
  await settle();
  assert.deepEqual(update.replies, ['APPLY_UPDATE']);
  assert.equal(b.reloads(), 0);
  await update.activate();
  assert.equal(b.reloads(), 1);
  assert.equal(reads, 4, 'fresh wallet checks before the request, reply and restart');
});

it('a PIN or Face ID gesture revokes the fast path even after a long prompt or relock', async t => {
  const b = await setup(t, true);
  const update = offer(t, b, () => b.win.dispatchEvent(new Event('click')));
  await b.advance(0);
  await b.advance(60_000);
  assert.deepEqual(update.replies, []);
  b.watcher.setLocked(false);
  b.holds.add(Symbol());
  b.watcher.setLocked(true);
  b.holds.clear();
  await update.activate();
  await b.advance(60_000);
  assert.equal(b.reloads(), 0, 'unmounted draft holds must not make a relock pristine');
  b.watcher.setLocked(false);
  await b.advance(11_999);
  assert.equal(b.reloads(), 0);
  await b.advance(1);
  assert.equal(b.reloads(), 1);
});

it('a clean wallet without PIN or transactions can update immediately after the profile click', async t => {
  const b = await setup(t);
  b.url.pathname = '/settings';
  b.status(async () => ({ ...clean, cursor: '0' }));
  const update = offer(t, b);
  b.win.dispatchEvent(new Event('click'));
  b.watcher.updateNow();
  await exchange();
  assert.deepEqual(update.replies, ['APPLY_UPDATE']);
  assert.equal(b.state(), 'applying');
  await update.activate();
  assert.equal(b.reloads(), 1);
});

it('the manual action explains blockers and never waives them', async t => {
  const b = await setup(t);
  b.watcher.replacementReady(b.controller, 'next');
  const denied = async (reason: UpdateState) => {
    b.watcher.updateNow();
    await settle();
    assert.equal(b.reloads(), 0);
    assert.equal(b.state(), reason);
  };
  b.holds.add(Symbol());
  await denied('editing');
  b.holds.clear();
  b.url.pathname = '/transaction/new';
  await denied('editing');
  b.url.pathname = '/settings';
  b.edit(true);
  await denied('editing');
  b.edit(false);
  b.network.onLine = false;
  await denied('offline');
  b.network.onLine = true;
  b.doc.hidden = true;
  await denied('offline');
  b.doc.hidden = false;
  for (const field of ['pendingCount', 'inflightCount', 'conflictCount']) {
    b.status(async () => ({ ...clean, [field]: 1 }));
    await denied(field === 'conflictCount' ? 'conflict' : 'sync');
  }
  b.status(async () => ({ ...clean, state: 'paused_auth' }));
  await denied('sync');
});

it('a manual request expires on a sibling veto, and later input revokes permission to reload', async t => {
  const b = await setup(t);
  b.registration.waiting = { postMessage(_data, [port]) { port.close(); } };
  b.registration.dispatchEvent(new Event('updatefound'));
  b.watcher.updateNow();
  await settle();
  await b.advance(10_000);
  assert.equal(b.state(), 'tabs');
  const update = offer(t, b);
  b.watcher.updateNow();
  await exchange();
  assert.deepEqual(update.replies, ['APPLY_UPDATE']);
  b.win.dispatchEvent(new Event('input'));
  await update.activate();
  await b.advance(11_999);
  assert.equal(b.reloads(), 0);
});

it('a new pending write during manual confirmation prevents activation', async t => {
  const b = await setup(t);
  const update = offer(t, b, () => b.status(async () => ({ ...clean, pendingCount: 1 })));
  b.watcher.updateNow();
  await exchange();
  assert.deepEqual(update.replies, []);
  assert.equal(b.state(), 'sync');
  assert.equal(b.reloads(), 0);
});

it('even a brief PIN focus or a long background stay ends the untouched launch', async t => {
  const b = await setup(t, true);
  b.edit(true);
  b.win.dispatchEvent(new Event('focusin'));
  b.edit(false);
  b.watcher.replacementReady(b.controller, 'next');
  await b.advance(60_000);
  assert.equal(b.reloads(), 0);
  b.watcher.dispose();
  const next = b.attach();
  b.win.dispatchEvent(new Event('pagehide'));
  next.replacementReady(b.controller, 'next');
  await b.advance(60_000);
  b.win.dispatchEvent(new Event('pageshow'));
  await b.advance(60_000);
  assert.equal(b.reloads(), 0);
});

it('a manual click cannot bypass the reload loop guard', async t => {
  const b = await setup(t);
  b.watcher.replacementReady(b.controller, 'next');
  b.watcher.updateNow();
  await settle();
  assert.equal(b.reloads(), 1);
  b.watcher.dispose();
  const retry = b.attach();
  await settle();
  retry.replacementReady(b.controller, 'next');
  retry.updateNow();
  await settle();
  assert.equal(b.state(), 'reopen');
  await b.advance(60_000);
  assert.equal(b.reloads(), 1);
});

it('waits for the shared startup check and drops a withdrawn waiting worker', async t => {
  const b = await setup(t, true);
  b.watcher.dispose();
  await b.advance(3000);
  let release!: () => void;
  let checks = 0;
  b.registration.update = () => new Promise<void>(resolve => { checks++; release = resolve; });
  let requests = 0;
  b.registration.waiting = { postMessage(_data, [port]) { requests++; port.close(); } };
  const checking = checkInstalledUpdate(b.container);
  b.attach();
  await settle();
  await b.advance(0);
  assert.equal(checks, 1);
  assert.equal(requests, 0, 'must wait for the real update check, including the early one');
  b.registration.waiting = null;
  release();
  await checking;
  await b.advance(12_000);
  assert.equal(requests, 0);
  assert.equal(b.state(), 'idle');
});

it('does not apply the waiting release when the server check failed', async t => {
  const b = await setup(t, true);
  b.watcher.dispose();
  await b.advance(3000);
  b.registration.update = async () => { throw new Error('server unreachable'); };
  let requests = 0;
  b.registration.waiting = { postMessage(_data, [port]) { requests++; port.close(); } };
  const watcher = b.attach();
  await settle();
  await b.advance(0);
  await b.advance(12_000);
  assert.equal(requests, 0);
  watcher.setLocked(false);
  watcher.updateNow();
  await exchange();
  assert.equal(requests, 0);
  b.registration.update = async () => {};
  watcher.updateNow();
  await exchange();
  assert.equal(requests, 1);
});

it('retires a same-version activation without hiding a different waiting update', async t => {
  const b = await setup(t);
  const rollback = offer(t, b);
  b.watcher.updateNow();
  await exchange();
  assert.deepEqual(rollback.replies, ['APPLY_UPDATE']);
  b.registration.waiting = null;
  b.watcher.currentReady('original');
  assert.equal(b.state(), 'idle');
  const later = offer(t, b);
  b.watcher.currentReady('original');
  assert.equal(b.state(), 'waiting');
  b.watcher.updateNow();
  await exchange();
  assert.deepEqual(later.replies, ['APPLY_UPDATE']);
  assert.equal(b.reloads(), 0);
});

it('identifies an incomplete update and retries through all the normal safety checks', async t => {
  const b = await setup(t);
  let requests = 0;
  const replies: string[] = [];
  b.registration.waiting = {
    postMessage(_data, [port]) {
      t.after(() => port.close());
      port.onmessage = event => replies.push(event.data);
      port.postMessage(++requests === 1 ? 'UPDATE_INCOMPLETE' : 'CONFIRM_UPDATE');
    },
  };
  b.registration.dispatchEvent(new Event('updatefound'));
  b.watcher.updateNow();
  await exchange();
  assert.equal(b.state(), 'incomplete');
  assert.ok(offersUpdate(b.state()), 'the profile must keep the retry button');
  assert.deepEqual(replies, []);
  b.holds.add(Symbol());
  b.watcher.updateNow();
  await exchange();
  assert.equal(b.state(), 'editing');
  assert.equal(requests, 1);
  b.holds.clear();
  b.watcher.updateNow();
  await exchange();
  assert.deepEqual(replies, ['APPLY_UPDATE']);
  assert.equal(b.reloads(), 0);
});

it('rechecks a fallback controller online, manually and after a verified repair notice', async t => {
  const b = await setup(t);
  const build = 'a'.repeat(20);
  const version = 'trippocket-pilot-' + 'b'.repeat(20);
  let ready = false;
  let probes = 0;
  let status = '';
  Object.assign(b.controller, {
    postMessage(data: { type: string }, [port]: MessagePort[]) {
      assert.equal(data.type, 'OFFLINE_STATUS');
      probes++;
      port.postMessage({ version, ready });
      port.close();
    },
  });
  const observer = b.observe(build, next => { status = next; });
  await exchange();
  assert.equal(status, 'error');
  b.win.dispatchEvent(new Event('online'));
  await exchange();
  assert.equal(probes, 2);
  b.watcher.checkNow(observer.check());
  await exchange();
  assert.equal(probes, 3);
  assert.equal(b.state(), 'failed', 'a successful network check alone cannot claim the latest version');
  const notify = (source: unknown, advertised: string) => {
    b.container.dispatchEvent(Object.assign(new Event('message'), {
      source, data: { type: 'OFFLINE_REPAIRED', version: advertised },
    }));
  };
  notify({}, version);
  notify(b.controller, 'trippocket-pilot-' + build);
  await exchange();
  assert.equal(probes, 3);
  notify(b.controller, version);
  await exchange();
  assert.equal(probes, 4);
  assert.equal(status, 'error');
  assert.equal(b.reloads(), 0);
  ready = true;
  notify(b.controller, version);
  await exchange();
  assert.equal(probes, 5);
  assert.equal(status, 'reopen');
  assert.equal(b.state(), 'waiting');
  b.holds.add(Symbol());
  await b.advance(12_000);
  assert.equal(b.reloads(), 0);
  b.holds.clear();
  b.watcher.updateNow();
  await exchange();
  assert.equal(b.reloads(), 1);
});

it('only reports current for a matching, complete cache and an up-to-date registration', async t => {
  const b = await setup(t);
  const build = 'a'.repeat(20);
  let ready = true;
  Object.assign(b.controller, {
    postMessage(_data: unknown, [port]: MessagePort[]) {
      port.postMessage({ ready, version: 'trippocket-pilot-' + build });
      port.close();
    },
  });
  const observer = b.observe(build, () => {});
  await exchange();
  b.watcher.checkNow(observer.check());
  await exchange();
  assert.equal(b.state(), 'current');
  ready = false;
  b.watcher.checkNow(observer.check());
  await exchange();
  assert.equal(b.state(), 'failed');
  ready = true;
  b.registration.update = async () => { throw new Error('network error'); };
  b.watcher.checkNow(observer.check());
  await exchange();
  assert.equal(b.state(), 'failed');
});

it('a PIN gesture while update() is unresolved still vetoes fast activation', async t => {
  const b = await setup(t, true);
  b.watcher.dispose();
  await b.advance(3000);
  let release!: () => void;
  b.registration.update = () => new Promise(resolve => { release = resolve; });
  let requests = 0;
  b.registration.waiting = { postMessage(_data, [port]) { requests++; port.close(); } };
  b.attach();
  await settle();
  await b.advance(0);
  b.win.dispatchEvent(new Event('input'));
  release();
  await exchange();
  await b.advance(60_000);
  assert.equal(requests, 0);
  assert.equal(b.reloads(), 0);
});

it('a repair notice racing the incomplete reply still needs a fresh matching status', async t => {
  const b = await setup(t);
  const version = 'trippocket-pilot-' + 'b'.repeat(20);
  let probes = 0;
  let status = '';
  Object.assign(b.controller, {
    postMessage(_data: unknown, [port]: MessagePort[]) {
      port.postMessage({ ready: ++probes === 2, version });
      port.close();
      if (probes === 1) b.container.dispatchEvent(Object.assign(new Event('message'), {
        source: b.controller, data: { type: 'OFFLINE_REPAIRED', version },
      }));
    },
  });
  b.observe('a'.repeat(20), next => { status = next; });
  await exchange();
  assert.equal(probes, 2);
  assert.equal(status, 'reopen');
  assert.equal(b.state(), 'waiting');
  // A later probe can invalidate a previously verified replacement.
  b.win.dispatchEvent(new Event('online'));
  await exchange();
  assert.equal(status, 'error');
  assert.equal(b.state(), 'idle');
  await b.advance(12_000);
  assert.equal(b.reloads(), 0);
});

for (const mode of ['PIN', 'idle', 'manual'] as const) {
  it(`revalidates a long-waiting build before ${mode} activation and respects rollback`, async t => {
    const b = await setup(t, mode === 'PIN');
    const update = offer(t, b);
    if (mode === 'PIN') b.status(async () => ({ ...clean, state: 'running' }));
    else b.holds.add(Symbol());
    let checks = 0;
    b.registration.update = async () => {
      checks++;
      b.registration.waiting = null; // The server rolled back to the current document.
    };
    for (let i = 0; i < 5; i++) await b.advance(60_000);
    assert.equal(checks, 0, 'no registration polling while editing or syncing');
    b.holds.clear();
    b.status(async () => clean);
    if (mode === 'manual') b.watcher.updateNow();
    else await b.advance(12_000);
    await exchange();
    assert.deepEqual(update.replies, [], 'must not approve a withdrawn build');
    assert.equal(checks, 1);
    assert.equal(b.state(), 'idle');
    assert.equal(b.reloads(), 0);
  });
}

it('rechecks the wallet after refreshing a stale candidate and shares the fresh result', async t => {
  const b = await setup(t);
  await b.advance(60_000);
  const update = offer(t, b);
  let checks = 0;
  let queued = false;
  b.status(async () => ({ ...clean, pendingCount: queued ? 1 : 0 }));
  b.registration.update = async () => { checks++; queued = true; };
  b.watcher.updateNow();
  await exchange();
  assert.equal(b.state(), 'sync');
  assert.deepEqual(update.replies, []);
  queued = false;
  b.watcher.updateNow();
  await exchange();
  assert.deepEqual(update.replies, ['APPLY_UPDATE']);
  await update.activate();
  assert.equal(b.reloads(), 1);
  assert.equal(checks, 1, 'no extra network check at confirmation, retry or reload');
});

it('keeps the wallet open if the stale candidate cannot be verified', async t => {
  const b = await setup(t);
  await b.advance(60_000);
  const update = offer(t, b);
  b.registration.update = async () => { throw new Error('server unavailable'); };
  b.watcher.updateNow();
  await exchange();
  assert.equal(b.state(), 'unverified');
  assert.deepEqual(update.replies, []);
  assert.equal(b.reloads(), 0);
});

it('measures the 30 second validity window from completion of a slow update check', async t => {
  const b = await setup(t);
  await b.advance(4000);
  let release!: () => void;
  let checks = 0;
  b.registration.update = () => new Promise(resolve => { checks++; release = resolve; });
  const checking = checkInstalledUpdate(b.container);
  await settle();
  await b.advance(10_000);
  release();
  await checking;
  await b.advance(29_999);
  const update = offer(t, b);
  b.watcher.updateNow();
  await exchange();
  assert.equal(checks, 1);
  assert.deepEqual(update.replies, ['APPLY_UPDATE']);
});

it('cancels the manual retry if input starts during revalidation at the 30 second boundary', async t => {
  const b = await setup(t);
  await b.advance(30_000);
  const update = offer(t, b);
  let release!: () => void;
  b.registration.update = () => new Promise(resolve => { release = resolve; });
  b.watcher.updateNow();
  await exchange();
  assert.deepEqual(update.replies, []);
  b.win.dispatchEvent(new Event('input'));
  release();
  await exchange();
  assert.equal(b.state(), 'editing');
  assert.deepEqual(update.replies, []);
  assert.equal(b.reloads(), 0);
});
