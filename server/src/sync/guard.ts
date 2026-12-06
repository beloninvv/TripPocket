export type SyncGuardConfig = {
  windowMs: number;
  ownerLimit: number;
  globalLimit: number;
  maxInflightPerOwner: number;
  maxInflight: number;
  maxTrackedOwners: number;
};

export type SyncAdmissionAllowed = {
  allowed: true;
  release: () => void;
};

export type SyncAdmissionRejected = {
  allowed: false;
  status: 429 | 503;
  reason:
    | 'owner_rate'
    | 'global_rate'
    | 'owner_inflight'
    | 'global_inflight'
    | 'owner_capacity';
  retryAfterSeconds: number;
  /** True only for the first rejection of this bucket, to bound log volume. */
  log: boolean;
};

export type SyncAdmission = SyncAdmissionAllowed | SyncAdmissionRejected;

type OwnerEntry = {
  bucket: number;
  count: number;
  inflight: number;
  logged: boolean;
};

/**
 * Small in-process guard for authenticated sync work. It is keyed by the
 * session owner (not by a client-supplied value), bounds per-owner request
 * rate and in-flight work, and keeps a global in-flight ceiling for a small
 * single-instance server. The table is bounded: when full, stale buckets are
 * swept first, then new owners fail closed rather than evicting active ones.
 */
export class SyncGuard {
  private readonly owners = new Map<string, OwnerEntry>();
  private readonly now: () => number;
  private bucket = -1;
  private globalCount = 0;
  private globalLogged = false;
  private globalInflight = 0;
  private globalInflightLogged = false;
  private capacityLogged = false;

  constructor(
    private readonly config: SyncGuardConfig,
    options: { now?: () => number } = {}
  ) {
    if (config.windowMs <= 0) throw new Error('SyncGuard window must be positive');
    if (config.maxTrackedOwners < 1) throw new Error('SyncGuard owner capacity must be positive');
    this.now = options.now ?? Date.now;
  }

  admit(ownerId: string): SyncAdmission {
    const nowMs = this.now();
    const bucket = Math.floor(nowMs / this.config.windowMs);

    if (bucket !== this.bucket) {
      this.bucket = bucket;
      this.globalCount = 0;
      this.globalLogged = false;
      this.capacityLogged = false;
    }

    if (this.globalCount >= this.config.globalLimit) {
      const log = !this.globalLogged;
      this.globalLogged = true;
      return this.reject(429, 'global_rate', nowMs, log);
    }

    let entry = this.owners.get(ownerId);
    if (entry && entry.bucket !== bucket) {
      entry.bucket = bucket;
      entry.count = 0;
      entry.logged = false;
    }

    if (!entry) {
      if (this.owners.size >= this.config.maxTrackedOwners) {
        this.sweep(bucket);
        if (this.owners.size >= this.config.maxTrackedOwners) {
          const log = !this.capacityLogged;
          this.capacityLogged = true;
          return this.reject(429, 'owner_capacity', nowMs, log);
        }
      }
      entry = { bucket, count: 0, inflight: 0, logged: false };
    } else {
      // Keep Map iteration order close to LRU for stale sweeps.
      this.owners.delete(ownerId);
    }
    this.owners.set(ownerId, entry);

    if (entry.count >= this.config.ownerLimit) {
      const log = !entry.logged;
      entry.logged = true;
      return this.reject(429, 'owner_rate', nowMs, log);
    }

    // Accepted work consumes both rate budgets before the inflight checks, so
    // a burst of busy responses cannot itself be free.
    this.globalCount += 1;
    entry.count += 1;

    if (this.globalInflight >= this.config.maxInflight) {
      const log = !this.globalInflightLogged;
      this.globalInflightLogged = true;
      return this.reject(503, 'global_inflight', nowMs, log);
    }
    if (entry.inflight >= this.config.maxInflightPerOwner) {
      const log = !entry.logged;
      entry.logged = true;
      return this.reject(503, 'owner_inflight', nowMs, log);
    }

    this.globalInflight += 1;
    entry.inflight += 1;
    let released = false;
    return {
      allowed: true,
      release: () => {
        if (released) return;
        released = true;
        this.globalInflight = Math.max(0, this.globalInflight - 1);
        entry.inflight = Math.max(0, entry.inflight - 1);
        if (this.globalInflight === 0) this.globalInflightLogged = false;
        if (entry.inflight === 0) entry.logged = false;
      },
    };
  }

  /** Test/diagnostic helper. */
  trackedOwnerCount(): number {
    return this.owners.size;
  }

  private reject(
    status: 429 | 503,
    reason: SyncAdmissionRejected['reason'],
    nowMs: number,
    log: boolean
  ): SyncAdmissionRejected {
    const remainingMs = this.config.windowMs - (nowMs % this.config.windowMs);
    const retryAfterSeconds =
      reason === 'owner_inflight' || reason === 'global_inflight'
        ? 1
        : Math.max(1, Math.ceil(remainingMs / 1_000));
    return { allowed: false, status, reason, retryAfterSeconds, log };
  }

  private sweep(bucket: number): void {
    for (const [key, entry] of this.owners) {
      if (entry.bucket !== bucket && entry.inflight === 0) this.owners.delete(key);
    }
  }
}
