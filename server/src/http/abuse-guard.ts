import { normalizeIpKey } from '../lib/ip.js';

export type AbuseGuardConfig = {
  windowMs: number;
  ipLimit: number;
  globalLimit: number;
  maxInflight: number;
  maxTrackedIps: number;
  ipv6SubnetBits?: number;
};

export type AdmissionAllowed = {
  allowed: true;
  release: () => void;
};

export type AdmissionRejected = {
  allowed: false;
  status: 429 | 503;
  reason: 'ip_rate' | 'global_rate' | 'ip_capacity' | 'inflight';
  retryAfterSeconds: number;
  /** True only for the first rejection of this bucket, so logging is bounded. */
  log: boolean;
};

export type Admission = AdmissionAllowed | AdmissionRejected;

type IpEntry = {
  bucket: number;
  count: number;
  logged: boolean;
};

/**
 * Bounded, in-process admission control for expensive authentication work.
 *
 * It is deliberately not a replacement for the persistent PostgreSQL budgets:
 * those still enforce per-email/global delivery windows across processes. This
 * guard is the cheap front door that keeps unauthenticated or malformed
 * traffic from reaching Turnstile, SMTP and the database at all.
 *
 * Memory is bounded by maxTrackedIps. When the table is full, stale buckets are
 * swept first; if every tracked key is still active, new keys are rejected
 * rather than evicting active counters (which would let an attacker rotate
 * keys and bypass the per-client limit). IPv6 clients are keyed by subnet.
 */
export class AbuseGuard {
  private readonly entries = new Map<string, IpEntry>();
  private readonly now: () => number;
  private readonly ipv6SubnetBits: number;
  private globalBucket = -1;
  private globalCount = 0;
  private globalLogged = false;
  private capacityLogged = false;
  private inflight = 0;
  private inflightLogged = false;

  constructor(
    private readonly config: AbuseGuardConfig,
    options: { now?: () => number } = {}
  ) {
    if (config.windowMs <= 0) throw new Error('AbuseGuard window must be positive');
    this.now = options.now ?? Date.now;
    this.ipv6SubnetBits = config.ipv6SubnetBits ?? 64;
  }

  admit(rawIp: string): Admission {
    const nowMs = this.now();
    const windowMs = this.config.windowMs;
    const bucket = Math.floor(nowMs / windowMs);

    if (bucket !== this.globalBucket) {
      this.globalBucket = bucket;
      this.globalCount = 0;
      this.globalLogged = false;
      this.capacityLogged = false;
    }

    if (this.globalCount >= this.config.globalLimit) {
      const log = !this.globalLogged;
      this.globalLogged = true;
      return this.reject(429, 'global_rate', nowMs, log);
    }

    const key = normalizeIpKey(rawIp, this.ipv6SubnetBits) ?? 'invalid';
    let entry = this.entries.get(key);

    if (entry && entry.bucket !== bucket) {
      this.entries.delete(key);
      entry = undefined;
    }

    if (!entry) {
      if (this.entries.size >= this.config.maxTrackedIps) {
        this.sweep(bucket);
        if (this.entries.size >= this.config.maxTrackedIps) {
          const log = !this.capacityLogged;
          this.capacityLogged = true;
          return this.reject(429, 'ip_capacity', nowMs, log);
        }
      }
      entry = { bucket, count: 0, logged: false };
    } else {
      // Re-insert to keep Map iteration order close to LRU for sweeps.
      this.entries.delete(key);
    }
    this.entries.set(key, entry);

    if (entry.count >= this.config.ipLimit) {
      const log = !entry.logged;
      entry.logged = true;
      return this.reject(429, 'ip_rate', nowMs, log);
    }

    // Accepted work consumes both budgets before the inflight check so that a
    // burst of busy responses cannot itself be free.
    this.globalCount += 1;
    entry.count += 1;

    if (this.inflight >= this.config.maxInflight) {
      const log = !this.inflightLogged;
      this.inflightLogged = true;
      return {
        allowed: false,
        status: 503,
        reason: 'inflight',
        retryAfterSeconds: 1,
        log,
      };
    }

    this.inflight += 1;
    let released = false;
    return {
      allowed: true,
      release: () => {
        if (released) return;
        released = true;
        this.inflight = Math.max(0, this.inflight - 1);
        if (this.inflight === 0) this.inflightLogged = false;
      },
    };
  }

  /** Test/diagnostic helper; not used by request handling. */
  inflightCount(): number {
    return this.inflight;
  }

  /** Test/diagnostic helper; not used by request handling. */
  trackedIpCount(): number {
    return this.entries.size;
  }

  private reject(
    status: 429 | 503,
    reason: AdmissionRejected['reason'],
    nowMs: number,
    log: boolean
  ): AdmissionRejected {
    const remainingMs = this.config.windowMs - (nowMs % this.config.windowMs);
    const retryAfterSeconds =
      reason === 'inflight' ? 1 : Math.max(1, Math.ceil(remainingMs / 1_000));
    return {
      allowed: false,
      status,
      reason,
      retryAfterSeconds,
      log,
    };
  }

  private sweep(bucket: number): void {
    for (const [key, entry] of this.entries) {
      if (entry.bucket !== bucket) this.entries.delete(key);
    }
  }
}
