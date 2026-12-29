import { flushWrites } from '../sync/db';
import type { SyncStatus } from '../sync/types';
import { withDeadline } from './requestDeadline';

const HOUR = 60 * 60_000;
const QUIET = 12_000;
const CHECK_VALIDITY = 30_000;
const LAST_RELOAD = 'trippocket:last-auto-update';
const TABS = new Set(['/', '/expenses', '/analytics', '/funds', '/trips', '/settings']);
const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable=false])';

// Startup, account opening and foreground events can arrive together. Share
// their in-flight request, including with an explicit check in the profile.
const checks = new WeakMap<ServiceWorkerRegistration, { at: number; work?: Promise<void> }>();
function checkRegistration(reg: ServiceWorkerRegistration, manual = false) {
  const previous = checks.get(reg);
  if (previous?.work) return previous.work;
  const at = performance.now();
  if (reg.installing || (!manual && previous && at - previous.at < 3000)) return Promise.resolve();
  const work = withDeadline(async () => { await reg.update(); }).then(() => {
    if (checks.get(reg)?.work === work) checks.set(reg, { at: performance.now() });
  }).catch(error => {
    if (checks.get(reg)?.work === work) checks.delete(reg);
    throw error;
  });
  checks.set(reg, { at, work });
  return work;
}

/** Check the existing public shell alongside /api/me. Registration and all
 * decisions about activation still belong to an open, owner-checked wallet. */
export async function checkInstalledUpdate(workers: ServiceWorkerContainer) {
  try {
    if (!workers.controller) return;
    const reg = await workers.ready;
    if (!document.hidden && navigator.onLine !== false) await checkRegistration(reg);
  } catch { /* Offline startup and restricted browsers need no recovery here. */ }
}

export function synchronized(status: SyncStatus | null) {
  return status?.state === 'success' && status.bootstrap === 'complete' &&
    status.pendingCount === 0 && status.inflightCount === 0 && status.conflictCount === 0;
}

type Blocker = 'editing' | 'offline' | 'sync' | 'conflict' | 'tabs' | 'incomplete' | 'unverified' | 'reopen';
export type UpdateState = 'idle' | 'checking' | 'current' | 'downloading' | 'failed' | 'waiting' | 'applying' | Blocker;
export type ProfileUpdate = { state: UpdateState; ready: boolean; checkNow(): void; updateNow(): void };
export function offersUpdate(state: UpdateState) {
  return ['waiting', 'applying', 'editing', 'offline', 'sync', 'conflict', 'tabs', 'incomplete', 'unverified'].includes(state);
}

type Attempt = {
  worker: ServiceWorker;
  manual: boolean;
  port?: MessagePort;
  timer?: ReturnType<typeof setTimeout>;
};

/** One watcher for the whole account, including the initial PIN screen and
 * subsequent locks. Downloading never needs permission to restart. */
export function watchUpdates(
  workers: ServiceWorkerContainer,
  holds: Set<symbol>,
  readStatus: () => Promise<SyncStatus | null>,
  onState: (state: UpdateState) => void = () => {},
  locked = false,
) {
  let state: UpdateState = 'idle';
  function report(next: UpdateState) {
    state = next;
    onState(next);
  }
  let registration: ServiceWorkerRegistration | undefined;
  let installing: ServiceWorker | null = null;
  let replacement: ServiceWorker | null = null;
  let replacementVersion = '';
  let probe = 0;
  let attemptTimer: ReturnType<typeof setTimeout> | undefined;
  let active: Attempt | undefined;
  let disposed = false;
  let lastAction = performance.now();
  let pristine = locked && !document.hidden;
  let pageHidden = false;
  let restarting = false;
  const pointers = new Set<number>();
  const visible = () => !disposed && !pageHidden && !document.hidden && navigator.onLine !== false;
  const candidate = () => {
    if (registration?.installing) return null;
    if (registration?.waiting) return registration.waiting;
    if (replacement && workers.controller === replacement) return replacement;
    return null;
  };
  const checked = () => {
    const latest = registration && checks.get(registration);
    return !!latest && !latest.work && performance.now() - latest.at < CHECK_VALIDITY;
  };
  const reportState = (fallback: UpdateState = 'idle') => {
    if (disposed) return;
    if (active?.manual) report('applying');
    else if (candidate()) report('waiting');
    else report(registration?.installing ? 'downloading' : fallback);
  };

  function schedule(delay = QUIET) {
    clearTimeout(attemptTimer);
    if (!visible() || restarting || active || !candidate() || (locked && !pristine)) return;
    const remaining = pristine ? 0 : QUIET - (performance.now() - lastAction);
    attemptTimer = setTimeout(() => void tryUpdate(false), Math.max(delay, remaining));
  }

  function finish(attempt: Attempt, reason?: Blocker, delay = QUIET) {
    if (active !== attempt) return;
    active = undefined;
    clearTimeout(attempt.timer);
    attempt.port?.close();
    if (!disposed && (attempt.manual || reason === 'reopen' || reason === 'incomplete' ||
        candidate() !== attempt.worker)) {
      if (reason && candidate() === attempt.worker) report(reason);
      else reportState();
    }
    if (reason !== 'reopen') schedule(delay);
  }

  function blocked(attempt: Attempt): Blocker | undefined {
    if (!visible()) return 'offline';
    if (active !== attempt || candidate() !== attempt.worker || holds.size || pointers.size ||
        (locked && (!pristine || attempt.manual)) ||
        (!pristine && !attempt.manual && performance.now() - lastAction < QUIET) ||
        !TABS.has(location.pathname) ||
        document.activeElement?.matches(EDITABLE) ||
        document.querySelector('[aria-modal=true], dialog[open]')) return 'editing';
    try {
      const lastReload = sessionStorage.getItem(LAST_RELOAD);
      if (attempt.worker === replacement && lastReload === replacementVersion) return 'reopen';
    } catch { return 'reopen'; }
  }

  async function safe(attempt: Attempt, phase: 'preflight' | 'apply' = 'apply') {
    const before = blocked(attempt);
    if (before) { finish(attempt, before); return false; }
    await flushWrites();
    const status = await readStatus().catch(() => null);
    const reason = blocked(attempt) ?? (phase === 'apply' && !checked() ? 'unverified' : undefined);
    if (reason || !synchronized(status)) {
      // The first sync starts alongside the lock screen. Never wait for it in
      // the UI, but give a running first cycle a chance to finish promptly.
      const starting = pristine && performance.now() - lastAction < QUIET &&
        (status?.state === 'idle' || status?.state === 'running');
      finish(attempt, reason ?? (status?.conflictCount ? 'conflict' : 'sync'), starting ? 500 : QUIET);
      return false;
    }
    return true;
  }

  async function reload(attempt: Attempt) {
    try {
      if (!await safe(attempt) || active !== attempt) return;
      if (replacement !== attempt.worker || replacement.state !== 'activated' ||
          workers.controller !== replacement) return finish(attempt, 'tabs');
      // A broken cache/proxy must never force an endless reload loop.
      sessionStorage.setItem(LAST_RELOAD, replacementVersion);
      restarting = true;
      location.reload();
    } catch { restarting = false; finish(attempt, 'reopen'); }
  }

  async function tryUpdate(manual: boolean) {
    const worker = candidate();
    if (disposed || restarting || active || !worker || !registration) return;
    const attempt: Attempt = { worker, manual };
    active = attempt;
    if (manual) report('applying');
    // A waiting B may have been withdrawn in favour of A. Join the actual
    // update() started before login, without ever delaying PIN or input.
    if (visible() && !checked()) {
      try {
        const previous = checks.get(registration);
        if (previous?.work) await previous.work;
        else if (previous || manual) {
          // A draft or a busy wallet can last minutes. Do not poll the server
          // while blocked. The normal guards below run again after the wait.
          if (!await safe(attempt, 'preflight') || active !== attempt) return;
          if (!checked()) await checkRegistration(registration);
        } else return finish(attempt, 'unverified');
      } catch { return finish(attempt, 'unverified'); }
      if (active !== attempt) return;
      if (candidate() !== worker) return finish(attempt, undefined, 0);
    }
    // Older workers silently decline when another tab vetoes the request.
    attempt.timer = setTimeout(() => finish(attempt, 'tabs'), 10_000);
    if (worker === replacement) return reload(attempt);
    try {
      if (!await safe(attempt) || active !== attempt) return;
      const channel = new MessageChannel();
      attempt.port = channel.port1;
      channel.port1.onmessage = async ({ data }) => {
        channel.port1.onmessage = null;
        try {
          if (data === 'UPDATE_INCOMPLETE') return finish(attempt, 'incomplete');
          if (data !== 'CONFIRM_UPDATE') return finish(attempt, 'tabs');
          if (!await safe(attempt) || active !== attempt) return;
          if (registration?.waiting !== worker || registration.installing) return finish(attempt, 'tabs');
          channel.port1.postMessage('APPLY_UPDATE');
          // Keep this intent for this worker alone until OFFLINE_STATUS
          // confirms the new controller. Any fresh input revokes it.
        } catch { finish(attempt, 'sync'); }
        finally { channel.port1.close(); }
      };
      worker.postMessage({ type: 'REQUEST_UPDATE' }, [channel.port2]);
    } catch { finish(attempt, 'sync'); }
  }

  function interrupt(reason: Blocker) {
    pristine = false;
    lastAction = performance.now();
    if (active) finish(active, reason);
  }
  function action(event: Event) {
    if (event.type === 'focusin' && !document.activeElement?.matches(EDITABLE)) return;
    interrupt('editing');
    if (event.type === 'pointerdown') pointers.add((event as PointerEvent).pointerId);
    if (event.type === 'pointerup' || event.type === 'pointercancel') pointers.delete((event as PointerEvent).pointerId);
  }
  function track() {
    const observed = installing;
    const failed = observed?.state === 'redundant';
    if (failed && registration) checks.delete(registration);
    installing?.removeEventListener('statechange', track);
    installing = registration?.installing ?? null;
    installing?.addEventListener('statechange', track);
    reportState(failed ? 'failed' : 'idle');
    schedule(0);
    if (observed && !failed && !installing && registration?.waiting && !checks.has(registration)) check();
  }
  function check(manual = false, verified?: Promise<boolean>) {
    const reg = registration;
    if (manual && (!visible() || !reg)) return reportState('failed');
    if (!visible() || !reg || reg.installing) return;
    if (manual) reportState('checking');
    const waiting = reg.waiting;
    const request = probe;
    void Promise.all([checkRegistration(reg, manual), verified]).then(([, cacheReady]) => {
      if (manual && probe === request) reportState(cacheReady === true && checked() ? 'current' : 'failed');
      else if (waiting !== reg.waiting) reportState();
    }).catch(() => {
      if (manual && probe === request) reportState('failed');
    });
  }
  function wake(event: Event) {
    if (event.type === 'pageshow' || event.type === 'pagehide') pageHidden = event.type === 'pagehide';
    if (document.hidden || event.type === 'pagehide' || event.type === 'offline') {
      if (document.hidden || pageHidden) pointers.clear();
      interrupt('offline');
      clearTimeout(attemptTimer);
      return;
    }
    check();
    schedule(pristine ? 0 : 1500);
  }
  function activated() {
    if (replacement?.state !== 'activated') return;
    if (active && active.worker === replacement) void reload(active);
    else {
      if (active) finish(active);
      reportState();
      schedule(0);
    }
  }
  function clearReplacement() {
    replacement?.removeEventListener('statechange', activated);
    replacement = null;
    replacementVersion = '';
  }
  const actions = ['pointerdown', 'pointerup', 'pointercancel', 'keydown', 'focusin', 'input', 'change',
    'click', 'scroll', 'wheel', 'storage'];
  for (const name of actions) window.addEventListener(name, action, { capture: true, passive: true });
  const wakes = ['focus', 'pageshow', 'pagehide', 'online', 'offline'];
  for (const name of wakes) window.addEventListener(name, wake);
  document.addEventListener('visibilitychange', wake);
  const hourly = setInterval(check, HOUR);
  const alreadyInstalled = !!workers.controller;
  // Embedded browsers can expose register() and still deny access to ready.
  void Promise.resolve().then(() => workers.ready).then(reg => {
    if (disposed) return;
    registration = reg;
    reg.addEventListener('updatefound', track);
    track();
    if (alreadyInstalled) check();
  }).catch(() => {});
  return {
    checkNow(verified: Promise<boolean>) { check(true, verified); },
    updateNow() { void tryUpdate(true); },
    setLocked(value: boolean) {
      if (locked === value) return;
      locked = value;
      interrupt('editing');
      schedule();
    },
    checkingController() {
      probe++;
      // A new probe invalidates an earlier positive result for the controller.
      // Keep any waiting-worker handshake until the fresh reply arrives.
      if (replacement) {
        if (active?.worker === replacement) finish(active);
        clearReplacement();
        reportState();
      } else if (state === 'current' || state === 'checking') reportState();
    },
    currentReady(version: string | null) {
      clearReplacement();
      // Rollback can replace A with the same A. There is no new document
      // to load, but a different worker may already be waiting its turn.
      if (active && active.worker !== registration?.waiting) finish(active);
      if (offersUpdate(state) && !registration?.waiting) reportState();
      if (!version) return;
      // Permit a future rollback and re-release of this same build.
      try {
        if (sessionStorage.getItem(LAST_RELOAD) === version) sessionStorage.removeItem(LAST_RELOAD);
      } catch { /* Without session storage we leave restarts to the user. */ }
    },
    replacementReady(worker: ServiceWorker, version: string) {
      replacement?.removeEventListener('statechange', activated);
      replacement = worker;
      replacementVersion = version;
      replacement.addEventListener('statechange', activated);
      activated();
    },
    dispose() {
      disposed = true;
      if (active) finish(active);
      clearInterval(hourly);
      clearTimeout(attemptTimer);
      installing?.removeEventListener('statechange', track);
      replacement?.removeEventListener('statechange', activated);
      registration?.removeEventListener('updatefound', track);
      for (const name of actions) window.removeEventListener(name, action, true);
      for (const name of wakes) window.removeEventListener(name, wake);
      document.removeEventListener('visibilitychange', wake);
    },
  };
}

/** Only a fresh reply from the controller of this document proves readiness.
 * A repair notification prompts a new probe, never a reload by itself. */
export function watchController(
  workers: ServiceWorkerContainer,
  build: string | undefined,
  updates: ReturnType<typeof watchUpdates>,
  report: (status: 'loading' | 'ready' | 'error' | 'reopen') => void,
) {
  let cancel: (() => void) | undefined;
  let incomplete: string | undefined;
  let notice: string | undefined;
  let disposed = false;

  function check(): Promise<boolean> {
    cancel?.();
    notice = undefined;
    const worker = workers.controller;
    if (disposed || !worker || !build) {
      if (!disposed) report('error');
      return Promise.resolve(false);
    }
    updates.checkingController();
    report('loading');
    return new Promise(resolve => {
      let port: MessagePort | undefined;
      const close = () => {
        clearTimeout(timer);
        port?.close();
        cancel = undefined;
      };
      const stop = () => { close(); resolve(false); };
      const fail = () => {
        stop();
        updates.currentReady(null);
        report('error');
      };
      const timer = setTimeout(fail, 10_000);
      cancel = stop;
      try {
        const channel = new MessageChannel();
        port = channel.port1;
        port.onmessage = ({ data }) => {
          if (cancel !== stop || workers.controller !== worker) return;
          if (typeof data?.version !== 'string' || !/^trippocket-pilot-[a-f0-9]{20}$/.test(data.version)) return fail();
          if (data.ready !== true) {
            incomplete = data.version;
            fail();
            // The MessagePort and the worker's message event are separate
            // queues. A fast repair notice can arrive before this reply.
            if (notice === incomplete) void check();
            return;
          }
          close();
          incomplete = undefined;
          const matches = data.version === 'trippocket-pilot-' + build;
          if (matches) updates.currentReady(data.version);
          else updates.replacementReady(worker, data.version);
          report(matches ? 'ready' : 'reopen');
          resolve(matches);
        };
        worker.postMessage({ type: 'OFFLINE_STATUS' }, [channel.port2]);
      } catch { fail(); }
    });
  }

  function changed() {
    incomplete = undefined;
    void check();
  }
  function repaired(event: MessageEvent) {
    if (!workers.controller || event.source !== workers.controller ||
        event.data?.type !== 'OFFLINE_REPAIRED' || typeof event.data.version !== 'string') return;
    if (cancel) notice = event.data.version;
    else if (event.data.version === incomplete) void check();
  }
  function online() {
    if (workers.controller) void check();
  }
  workers.addEventListener('controllerchange', changed);
  workers.addEventListener('message', repaired);
  window.addEventListener('online', online);
  if (workers.controller) void check();
  return {
    check,
    dispose() {
      disposed = true;
      cancel?.();
      workers.removeEventListener('controllerchange', changed);
      workers.removeEventListener('message', repaired);
      window.removeEventListener('online', online);
    },
  };
}
