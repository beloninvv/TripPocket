import { flushWrites } from '../sync/db';
import type { SyncStatus } from '../sync/types';
import { withDeadline } from './requestDeadline';

const HOUR = 60 * 60_000;
const QUIET = 12_000;
const LAST_RELOAD = 'trippocket:last-auto-update';
const TABS = new Set(['/', '/expenses', '/analytics', '/funds', '/trips', '/settings']);

export function synchronized(status: SyncStatus | null) {
  return status?.state === 'success' && status.bootstrap === 'complete' &&
    status.pendingCount === 0 && status.inflightCount === 0 && status.conflictCount === 0;
}

/**
 * One watcher per unlocked wallet. Checking/downloading is independent of
 * permission to restart. In particular a draft can live on an inactive tab.
 */
export function watchUpdates(
  workers: ServiceWorkerContainer,
  holds: Set<symbol>,
  readStatus: () => Promise<SyncStatus | null>,
) {
  let registration: ServiceWorkerRegistration | undefined;
  let installing: ServiceWorker | null = null;
  let replacement: ServiceWorker | null = null;
  let replacementVersion = '';
  let attemptTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let checking = false;
  let lastCheck = -Infinity;
  let lastAction = performance.now();
  let restarting = false;
  const pointers = new Set<number>();
  const visible = () => !disposed && !document.hidden && navigator.onLine !== false;
  const quiet = () => visible() && !holds.size && !pointers.size &&
    performance.now() - lastAction >= QUIET && TABS.has(location.pathname) &&
    !document.activeElement?.matches('input, textarea, select, [contenteditable=true]') &&
    !document.querySelector('[aria-modal=true], dialog[open]');

  function schedule(delay = QUIET) {
    clearTimeout(attemptTimer);
    if (!visible() || restarting || !(registration?.waiting || replacement)) return;
    attemptTimer = setTimeout(tryUpdate, Math.max(delay, QUIET - (performance.now() - lastAction)));
  }

  async function safe() {
    if (!quiet()) return false;
    await flushWrites();
    return synchronized(await readStatus()) && quiet();
  }

  async function tryUpdate() {
    if (restarting || !visible()) return;
    try {
      if (!await safe()) return;
      if (replacement && replacement === workers.controller) {
        // The worker has confirmed the new cache. Re-read the wallet after
        // activation too: a user can start typing during the handshake.
        if (replacement.state !== 'activated') return;
        // A broken cache/proxy must never force an endless reload loop.
        if (sessionStorage.getItem(LAST_RELOAD) === replacementVersion) return;
        sessionStorage.setItem(LAST_RELOAD, replacementVersion);
        restarting = true;
        location.reload();
        return;
      }
      const waiting = registration?.waiting;
      if (!waiting || registration?.installing) return;
      // The worker asks again after checking its cache and sibling windows.
      // Only this particular waiting worker receives the single-use port.
      const channel = new MessageChannel();
      const expire = setTimeout(() => channel.port1.close(), 10_000);
      channel.port1.onmessage = async ({ data }) => {
        clearTimeout(expire);
        try {
          if (data === 'CONFIRM_UPDATE' && await safe() && waiting === registration?.waiting) {
            channel.port1.postMessage('APPLY_UPDATE');
          }
        } catch { /* No reply means keep the existing version. */ }
        finally { channel.port1.close(); }
      };
      waiting.postMessage({ type: 'REQUEST_UPDATE' }, [channel.port2]);
    } catch { /* A transient failure must never force a reload. */ }
    finally { schedule(); }
  }

  function action(event: Event) {
    lastAction = performance.now();
    if (event.type === 'pointerdown') pointers.add((event as PointerEvent).pointerId);
    if (event.type === 'pointerup' || event.type === 'pointercancel') pointers.delete((event as PointerEvent).pointerId);
  }
  function installed() {
    if (installing?.state === 'installed') schedule(0);
  }
  function track() {
    installing?.removeEventListener('statechange', installed);
    installing = registration?.installing ?? null;
    installing?.addEventListener('statechange', installed);
    schedule(0);
  }
  function check() {
    const reg = registration;
    if (!visible() || !reg || checking || reg.installing ||
        performance.now() - lastCheck < 3000) return;
    checking = true;
    lastCheck = performance.now();
    void withDeadline(() => reg.update()).catch(() => {
      // No network, or a failed download: the current cache stays usable.
      lastCheck = -Infinity;
    }).finally(() => { checking = false; });
  }
  function wake() {
    if (document.hidden) pointers.clear();
    check();
    // Let the resume sync start first. Time spent away also counts as idle.
    schedule(1500);
  }
  function activated() {
    if (replacement?.state === 'activated') schedule(0);
  }
  const actions = ['pointerdown', 'pointerup', 'pointercancel', 'keydown', 'input', 'change', 'click', 'scroll', 'wheel'];
  for (const name of actions) window.addEventListener(name, action, { capture: true, passive: true });
  const wakes = ['focus', 'pageshow', 'online'];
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
    currentReady(version: string) {
      // Only a matching document and controller prove that reload succeeded.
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
      clearInterval(hourly);
      clearTimeout(attemptTimer);
      installing?.removeEventListener('statechange', installed);
      replacement?.removeEventListener('statechange', activated);
      registration?.removeEventListener('updatefound', track);
      for (const name of actions) window.removeEventListener(name, action, true);
      for (const name of wakes) window.removeEventListener(name, wake);
      document.removeEventListener('visibilitychange', wake);
    },
  };
}
