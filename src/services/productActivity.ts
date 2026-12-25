import { serializedTransaction, unwrapDatabase, type SyncDatabase } from '../sync/db';

export type MetricsConsent = { consentId: string; since: string } | { consentId: null; since: null };
export type MetricsTransport = {
  consent(enabled?: boolean): Promise<MetricsConsent>;
  send(consentId: string, days: string[]): Promise<'ok' | 'revoked'>;
};
export type MetricsState = 'loading' | 'on' | 'off' | 'unavailable' | 'pending-off';

let moscow: Intl.DateTimeFormat | undefined;

export function moscowDay(now: number): string {
  moscow ??= new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const values = moscow.formatToParts(now);
  return ['year', 'month', 'day'].map(name => values.find(part => part.type === name)!.value).join('-');
}

const bindings = new WeakMap<SyncDatabase, ProductActivity>();

/** Called only at the two manual creation boundaries. Capture consent at the
 * time of the action and record only after its financial write has committed.
 * Native wallets and accounts without consent have no collector. */
export function prepareManualActivity(db: SyncDatabase) {
  return bindings.get(unwrapDatabase(db))?.prepare();
}

type Local = { consent: string | null; since: string | null; revoke: number };

/** A separate, best-effort queue. It cannot block a wallet on an HTTP error,
 * is absent from JSON exports and has no triggers or foreign keys to money. */
export class ProductActivity {
  private state: MetricsState = 'loading';
  private token: string | null = null;
  private since: string | null = null;
  private listeners = new Set<() => void>();
  private running: Promise<void> | null = null;
  private revision = 0;
  private stopped = true;
  private initialized = false;
  private pending = false;
  private readonly db: SyncDatabase;

  constructor(db: SyncDatabase, private api: MetricsTransport, private clock: () => number = Date.now) {
    this.db = unwrapDatabase(db);
  }

  snapshot = () => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  private publish(state: MetricsState) {
    this.state = state;
    this.listeners.forEach(fn => fn());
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
        return tx.getFirstAsync<Local>('SELECT * FROM metrics_local WHERE id=1', []);
      });
      if (!this.active(generation)) return;
      this.token = current?.consent ?? null;
      this.since = current?.since ?? null;
      this.initialized = true;
      this.publish(current?.revoke ? 'pending-off' : this.token ? 'on' : 'loading');
      await this.runRefresh();
    } catch { if (this.active(generation)) this.publish('unavailable'); }
  }

  stop() {
    this.stopped = true;
    this.revision++;
    this.running = null;
    this.token = this.since = null;
    if (bindings.get(this.db) === this) bindings.delete(this.db);
  }

  private active(revision: number) {
    return !this.stopped && revision === this.revision && bindings.get(this.db) === this;
  }

  private async trim(tx: SyncDatabase) {
    const today = moscowDay(this.clock());
    const first = new Date(Date.parse(today + 'T00:00:00Z') - 89 * 86_400_000).toISOString().slice(0, 10);
    await tx.runAsync('DELETE FROM metrics_queue WHERE day < ? OR day > ? OR (sent=1 AND day<>?)',
      [first, today, today]);
  }

  prepare() {
    const generation = this.revision;
    const token = this.token;
    if (!token || !this.since || this.state !== 'on') return;
    let day: string;
    try { day = moscowDay(this.clock()); } catch { return; }
    if (day < this.since) return;
    return async () => {
      if (!this.active(generation) || token !== this.token) return;
      try {
        const queued = await serializedTransaction(this.db, async tx => {
          if (!this.active(generation) || token !== this.token) return false;
          await this.trim(tx);
          const result = await tx.runAsync(
            'INSERT OR IGNORE INTO metrics_queue(day) SELECT ? FROM metrics_local WHERE id=1 AND consent=? AND revoke=0',
            [day, token]);
          return result.changes > 0;
        });
        if (queued && this.active(generation)) {
          this.pending = true;
          void this.refresh();
        }
      } catch {
        // Metrics failure cannot make a committed purchase look unsuccessful.
      }
    };
  }

  /** Called after a successful wallet sync. A new financial change never waits
   * for an activity request and normal sync polling does not send telemetry. */
  retryPending() {
    if (this.pending || this.state === 'pending-off' || this.state === 'unavailable') void this.refresh();
  }

  refresh() {
    if (this.stopped) return Promise.resolve();
    // A visibility event must not race the initial read of a persisted
    // withdrawal, a consent POST or the local withdrawal transaction.
    if (this.state === 'loading') return this.running ?? Promise.resolve();
    if (!this.initialized) return this.start();
    return this.runRefresh();
  }

  private runRefresh() {
    if (this.running) return this.running;
    const generation = this.revision;
    const work = this.reconcile(generation).finally(() => {
      if (this.running === work) this.running = null;
    });
    this.running = work;
    return work;
  }

  private async reconcile(generation: number) {
    const withdrawing = this.state === 'pending-off';
    try {
      const consent = await this.api.consent(withdrawing ? false : undefined);
      if (!this.active(generation)) return;
      if (withdrawing && consent.consentId !== null) throw new Error();
      await this.apply(consent, generation);
      if (!consent.consentId || !this.active(generation)) return;
      const days = await serializedTransaction(this.db, async tx => {
        await this.trim(tx);
        return tx.getAllAsync<{ day: string }>('SELECT day FROM metrics_queue WHERE sent=0 ORDER BY day', []);
      });
      if (!this.active(generation)) return;
      if (!days.length) { this.pending = false; return; }
      this.pending = true;
      const result = await this.api.send(consent.consentId, days.map(row => row.day));
      if (!this.active(generation)) return;
      if (result === 'revoked') {
        await this.apply({ consentId: null, since: null }, generation);
        return;
      }
      this.pending = await serializedTransaction(this.db, async tx => {
        if (!this.active(generation)) return false;
        await tx.runAsync(`UPDATE metrics_queue SET sent=1 WHERE day IN (${days.map(() => '?').join(',')})`,
          days.map(row => row.day));
        await this.trim(tx);
        return !!await tx.getFirstAsync('SELECT 1 FROM metrics_queue WHERE sent=0 LIMIT 1', []);
      });
    } catch {
      if (this.active(generation)) {
        this.pending = true;
        this.publish(withdrawing ? 'pending-off' : this.token ? 'on' : 'unavailable');
      }
    }
  }

  private async apply(consent: MetricsConsent, generation: number) {
    if (!this.active(generation)) return;
    await serializedTransaction(this.db, async tx => {
      if (!this.active(generation)) return;
      if (this.token !== consent.consentId || !consent.consentId) await tx.execAsync('DELETE FROM metrics_queue');
      if (consent.consentId) {
        await tx.runAsync('INSERT OR REPLACE INTO metrics_local(id, consent, since, revoke) VALUES(1,?,?,0)',
          [consent.consentId, consent.since]);
      } else {
        await tx.execAsync('DELETE FROM metrics_local');
      }
    });
    if (!this.active(generation)) return;
    this.token = consent.consentId;
    this.since = consent.since;
    if (!this.token) this.pending = false;
    this.publish(this.token ? 'on' : 'off');
  }

  async setEnabled(enabled: boolean) {
    if (this.stopped || this.state !== (enabled ? 'off' : 'on')) return;
    const generation = ++this.revision;
    this.running = null;
    this.token = this.since = null;
    this.publish('loading');
    try {
      if (!enabled) {
        // Offline withdrawal stops collecting first. Persist the request before
        // attempting HTTP, including across reloads and a lost server reply.
        await serializedTransaction(this.db, async tx => {
          if (this.active(generation)) await tx.execAsync(`
            DELETE FROM metrics_queue;
            INSERT OR REPLACE INTO metrics_local(id, consent, since, revoke) VALUES(1,NULL,NULL,1);
          `);
        });
        if (this.active(generation)) {
          this.publish('pending-off');
          await this.refresh();
        }
      } else {
        const response = await this.api.consent(true);
        if (!response.consentId) throw new Error();
        await this.apply(response, generation);
      }
    } catch {
      if (this.active(generation)) this.publish(enabled ? 'unavailable' : 'pending-off');
    }
  }
}
