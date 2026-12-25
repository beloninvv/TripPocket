import { serializedTransaction, unwrapDatabase, type SyncDatabase } from '../sync/db';
import { usageLag, usagePlatform, type UsageEvent, type UsageKind } from './usage';

export type MetricsEnrollment = { generation: string; since: string; registeredAt: number | null }
  | { generation: null; since: null; registeredAt: null };
export type MetricsTransport = {
  start(): Promise<MetricsEnrollment>;
  send(consentId: string, days: string[]): Promise<'ok' | 'revoked'>;
  sendEvents(generation: string, events: UsageEvent[]): Promise<'ok' | 'revoked'>;
};
export type MetricsState = 'loading' | 'on' | 'off' | 'unavailable';

let moscow: Intl.DateTimeFormat | undefined;

export function moscowDay(now: number): string {
  moscow ??= new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const values = moscow.formatToParts(now);
  return ['year', 'month', 'day'].map(name => values.find(part => part.type === name)!.value).join('-');
}

const bindings = new WeakMap<SyncDatabase, ProductActivity>();

/** Capture the account before a manual action and enqueue only on commit.
 * Native wallets, sync, imports and failed writes never produce events. */
export function prepareUsage(db: SyncDatabase, kind: UsageKind) {
  return bindings.get(unwrapDatabase(db))?.prepare(kind);
}

type Local = { consent: string | null; since: string | null;
  excluded: number; dismissed: number; registered_at: number | null };

const clearQueue = 'DELETE FROM metrics_queue; DELETE FROM metrics_events;';

/** Best-effort, owner-local queue. No network request is awaited by a
 * financial write. Erasure and restores invalidate the previous generation. */
export class ProductActivity {
  private state: MetricsState = 'loading';
  private token: string | null = null;
  private since: string | null = null;
  private registered: number | null = null;
  private dismissed = false;
  private listeners = new Set<() => void>();
  private running: Promise<void> | null = null;
  private revision = 0;
  private stopped = true;
  private initialized = false;
  private pending = false;
  private initial: { kind: UsageKind; at: number }[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly db: SyncDatabase;

  constructor(db: SyncDatabase, private api: MetricsTransport, private clock: () => number = Date.now) {
    this.db = unwrapDatabase(db);
  }

  snapshot = () => this.state;
  notice = () => !this.dismissed && this.state === 'on';
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  private publish(state: MetricsState) {
    this.state = state;
    if (state !== 'loading') {
      const initial = this.initial.splice(0);
      if (state === 'on') for (const { kind, at } of initial) void this.prepare(kind, at)?.();
    }
    this.listeners.forEach(fn => fn());
  }

  dismissNotice() {
    this.dismissed = true;
    this.publish(this.state);
    const generation = this.revision;
    void serializedTransaction(this.db, async tx => {
      if (this.active(generation)) await tx.execAsync('UPDATE metrics_preferences SET dismissed=1 WHERE id=1');
    }).catch(() => undefined);
  }

  async start() {
    this.stopped = false;
    this.initialized = false;
    this.publish('loading');
    const generation = ++this.revision;
    bindings.set(this.db, this);
    try {
      const current = await serializedTransaction(this.db, async tx => {
        await this.trim(tx);
        return tx.getFirstAsync<Local>(`SELECT p.*, l.consent, l.since
          FROM metrics_preferences p LEFT JOIN metrics_local l ON p.id=l.id WHERE p.id=1`, []);
      });
      if (!this.active(generation)) return;
      this.token = current?.consent ?? null;
      this.since = current?.since ?? null;
      this.registered = current?.registered_at ?? null;
      this.dismissed = !!current?.dismissed;
      this.initialized = true;
      this.publish(this.token ? 'on' : current?.excluded ? 'off' : 'loading');
      await this.runRefresh();
    } catch { if (this.active(generation)) this.publish('unavailable'); }
  }

  stop() {
    this.stopped = true;
    this.revision++;
    this.initial = [];
    this.cancelTimer();
    this.running = null;
    this.token = this.since = this.registered = null;
    if (bindings.get(this.db) === this) bindings.delete(this.db);
  }

  private active(revision: number) {
    return !this.stopped && revision === this.revision && bindings.get(this.db) === this;
  }

  private async trim(tx: SyncDatabase) {
    const today = moscowDay(this.clock());
    const first = new Date(Date.parse(today + 'T00:00:00Z') - 89 * 86_400_000).toISOString().slice(0, 10);
    await tx.runAsync('DELETE FROM metrics_queue WHERE day < ? OR day > ? OR sent=1', [first, today]);
    await tx.runAsync('DELETE FROM metrics_events WHERE day < ? OR day > ?', [first, today]);
  }

  prepare(kind: UsageKind, at = this.clock()): (() => Promise<void>) | undefined {
    const generation = this.revision;
    // The first save can finish before the startup request. Hold only its
    // kind and clock reading in memory until the account is confirmed.
    if (this.state === 'loading' && !this.stopped) {
      return async () => {
        if (!this.active(generation)) return;
        if (this.state === 'on') return this.prepare(kind, at)?.();
        if (this.state === 'loading' && this.initial.length < 50) this.initial.push({ kind, at });
      };
    }
    const token = this.token;
    if (!token || !this.since || this.state !== 'on') return;
    let event: UsageEvent;
    try {
      const day = moscowDay(at);
      if (day < this.since) return;
      event = { delivery: globalThis.crypto.randomUUID(), kind, day,
        platform: usagePlatform(globalThis.navigator?.userAgent ?? ''), lag: usageLag(kind, at, this.registered) };
    } catch { return; }
    return async () => {
      if (!this.active(generation) || token !== this.token) return;
      try {
        const queued = await serializedTransaction(this.db, async tx => {
          if (!this.active(generation) || token !== this.token) return false;
          const result = await tx.runAsync(
            `INSERT INTO metrics_events(delivery, day, kind, platform, lag)
             SELECT ?,?,?,?,? FROM metrics_local WHERE id=1 AND consent=? AND revoke=0`,
            [event.delivery, event.day, event.kind, event.platform, event.lag, token]);
          return result.changes > 0;
        });
        if (queued && this.active(generation)) {
          this.pending = true;
          if (!this.timer) this.timer = setTimeout(() => {
            this.timer = null;
            if (this.active(generation) && this.pending) void this.runRefresh(false);
          }, 800);
        }
      } catch {
        // Metrics failure cannot make a committed purchase look unsuccessful.
      }
    };
  }

  private cancelTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  retryPending() {
    if (this.pending || this.state === 'unavailable') void this.refresh();
  }

  refresh() {
    if (this.stopped) return Promise.resolve();
    if (this.state === 'loading') return this.running ?? Promise.resolve();
    if (!this.initialized) return this.start();
    return this.runRefresh();
  }

  private runRefresh(check = true) {
    if (this.running) return this.running;
    const generation = this.revision;
    const work = this.reconcile(generation, check).finally(() => {
      if (this.running === work) this.running = null;
    });
    this.running = work;
    return work;
  }

  private async reconcile(generation: number, check: boolean) {
    try {
      if (check) await this.apply(await this.api.start(), generation);
      const token = this.token;
      if (!token || !this.active(generation)) return;
      const days = await serializedTransaction(this.db, async tx => {
        await this.trim(tx);
        return tx.getAllAsync<{ day: string }>('SELECT day FROM metrics_queue ORDER BY day', []);
      });
      if (!this.active(generation)) return;
      if (days.length) {
        if (await this.api.send(token, days.map(row => row.day)) === 'revoked') {
          return await this.apply({ generation: null, since: null, registeredAt: null }, generation);
        }
        await serializedTransaction(this.db, async tx => {
          if (this.active(generation)) await tx.execAsync('DELETE FROM metrics_queue');
        });
      }
      while (this.active(generation)) {
        const events = await serializedTransaction(this.db, async tx => {
          const batch = await tx.getAllAsync<UsageEvent>(
            'SELECT delivery, day, platform, kind, lag FROM metrics_events ORDER BY rowid LIMIT 50', []);
          // A concurrent enqueue runs after this transaction and sets it again.
          if (this.active(generation)) this.pending = batch.length > 0;
          return batch;
        });
        if (!events.length || !this.active(generation)) return;
        if (await this.api.sendEvents(token, events) === 'revoked') {
          return await this.apply({ generation: null, since: null, registeredAt: null }, generation);
        }
        if (!this.active(generation)) return;
        await serializedTransaction(this.db, async tx => {
          if (this.active(generation)) await tx.runAsync(
            `DELETE FROM metrics_events WHERE delivery IN (${events.map(() => '?').join(',')})`,
            events.map(event => event.delivery));
        });
      }
    } catch {
      if (this.active(generation)) {
        this.pending = true;
        this.publish(this.token ? 'on' : this.state === 'off' ? 'off' : 'unavailable');
      }
    }
  }

  private async apply(enrollment: MetricsEnrollment, generation: number) {
    if (!this.active(generation)) return;
    const registered = enrollment.registeredAt;
    await serializedTransaction(this.db, async tx => {
      if (!this.active(generation)) return;
      if (this.token !== enrollment.generation || !enrollment.generation) await tx.execAsync(clearQueue);
      if (enrollment.generation) {
        await tx.runAsync('INSERT OR REPLACE INTO metrics_local(id, consent, since, revoke) VALUES(1,?,?,0)',
          [enrollment.generation, enrollment.since]);
      } else {
        await tx.execAsync('DELETE FROM metrics_local');
      }
      await tx.runAsync('UPDATE metrics_preferences SET registered_at=?,excluded=? WHERE id=1',
        [registered, enrollment.generation ? 0 : 1]);
    });
    if (!this.active(generation)) return;
    this.token = enrollment.generation;
    this.since = enrollment.since;
    this.registered = registered;
    if (!this.token) this.pending = false;
    this.publish(this.token ? 'on' : 'off');
  }
}
