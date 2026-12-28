import { applyPullPage, type PullSettingMatches } from './apply';
import { prepareBatch, type PreparedBatch } from './batch';
import { assertSameOwner, isBootstrapComplete, SyncAccountChangedError } from './bootstrap';
import { serializedTransaction, type SyncDatabase, withReadLock } from './db';
import { applyEntityDelete, applyEntityPut, readEntityRow, rowToWireData } from './mapping';
import { getMeta } from './schema';
import { sameSharedSetting } from './settingMatches';
import {
  clearDirtyIfGeneration,
  countOpenConflicts,
  countOutbox,
  countPendingChanges,
  deleteDirty,
  deleteOutbox,
  deleteShadow,
  getConflict,
  getDirty,
  getShadow,
  installCaptureGuard,
  listConflicts,
  listOutbox,
  markConflictResolved,
  markDirty,
  recordConflict,
  removeCaptureGuard,
  setOutboxStatus,
  upsertShadow,
} from './store';
import {
  SyncAuthError,
  SyncHttpError,
  SyncNetworkError,
  type SyncTransport,
} from './transport';
import type {
  JsonObject,
  SyncConflictRecord,
  SyncConflictResolution,
  SyncCycleResult,
  SyncEngineState,
  SyncEntity,
  SyncOutboxEntry,
  SyncStatus,
  WireOperation,
  WirePushResponse,
} from './types';
import { isSyncedSetting, SYNC_ENTITIES } from './types';
import { RequestTimeout } from '../lib/requestDeadline';
import { compareVersion, isVersionString } from './decimal';
import { ConflictChangedError } from './errors';
import { validateEntityData, validateEntityKey } from './validate';
import { SyncProtocolError, validatePullResponse, validatePushResponse } from './wire';
import { subscribeLocalChanges } from './localChanges';

const LOCAL_CHANGE_DELAY_MS = 1_500;

export type SyncEngineOptions = {
  db: SyncDatabase;
  serverUserId: string;
  transport: SyncTransport;
  now?: () => number;
  uuid?: () => string;
  lock?: <T>(name: string, task: () => Promise<T>) => Promise<T>;
  batchMaxOperations?: number;
  batchMaxBytes?: number;
  pullPageLimit?: number;
  pollIntervalMs?: number;
  maxBackoffMs?: number;
  /** An offline-resumed account starts paused until its first revalidation. */
  initialState?: SyncEngineState;
  initialError?: string | null;
};

type MutableStatus = {
  issue: SyncStatus['issue'];
  httpStatus: number | null;
  state: SyncEngineState;
  lastError: string | null;
  lastRunAt: number | null;
  lastSuccessAt: number | null;
  nextRetryAt: number | null;
};

type ParsedConflict = {
  operationId: string;
  entity: SyncEntity;
  key: string;
  currentVersion: string;
  deleted: boolean;
  data: JsonObject | null;
};

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseConflictBody(body: unknown, sent: WireOperation[]): ParsedConflict | null {
  if (!isObject(body) || body.error !== 'SYNC_CONFLICT') return null;
  if (
    typeof body.operationId !== 'string' ||
    typeof body.entity !== 'string' ||
    !(SYNC_ENTITIES as readonly string[]).includes(body.entity) ||
    typeof body.key !== 'string' ||
    body.key.length === 0 ||
    body.key.length > 255 ||
    !isVersionString(body.currentVersion) ||
    typeof body.deleted !== 'boolean'
  ) {
    return null;
  }
  const entity = body.entity as SyncEntity;
  const key = body.key;
  // The conflict must name exactly the operation that was sent, not merely an
  // id that exists somewhere in the batch.
  const operation = sent.find((item) => item.operationId === body.operationId);
  if (!operation || operation.entity !== entity || operation.key !== key) return null;
  if (entity === 'settings' && isSyncedSetting(key) && body.currentVersion !== '0' &&
      compareVersion(body.currentVersion, operation.baseVersion) <= 0) return null;

  try {
    validateEntityKey(entity, key);
  } catch {
    return null;
  }

  const data = body.data;
  if (body.currentVersion === '0') {
    // The canonical missing-record conflict: nothing exists, so only the safe
    // empty shape is legal.
    if (body.deleted || data !== null) return null;
  } else if (body.deleted) {
    if (data !== null) return null;
  } else {
    if (!isObject(data)) return null;
    try {
      validateEntityData(entity, key, data);
    } catch {
      return null;
    }
  }
  return {
    operationId: body.operationId,
    entity,
    key,
    currentVersion: body.currentVersion,
    deleted: body.deleted,
    data: data as JsonObject | null,
  };
}

/**
 * Single-account sync engine. Every cycle first revalidates `/api/me`, then
 * pushes immutable persisted operations and finally applies durable pull
 * pages. It never writes a push cursor into the pull cursor and never drops
 * the outbox on transport, auth or protocol errors.
 */
export class SyncEngine {
  private readonly db: SyncDatabase;
  private readonly serverUserId: string;
  private readonly transport: SyncTransport;
  private readonly now: () => number;
  private readonly uuid: () => string;
  private readonly lock?: <T>(name: string, task: () => Promise<T>) => Promise<T>;
  private readonly pollIntervalMs: number;
  private readonly maxBackoffMs: number;
  private readonly pullPageLimit: number;
  private readonly batchMaxOperations: number;
  private readonly batchMaxBytes: number;

  private running: Promise<SyncCycleResult> | null = null;
  private abort: AbortController | null = null;
  private stopped = true;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timerDueAt: number | null = null;
  private localChangeDueAt: number | null = null;
  private unsubscribeLocalChanges: (() => void) | null = null;
  private closed = false;
  private accountChanged = false;
  private failures = 0;
  private status: MutableStatus = {
    issue: null,
    httpStatus: null,
    state: 'idle',
    lastError: null,
    lastRunAt: null,
    lastSuccessAt: null,
    nextRetryAt: null,
  };

  constructor(options: SyncEngineOptions) {
    if (options.transport.expectedOwner !== options.serverUserId) {
      throw new Error('Sync transport is bound to a different account');
    }
    this.db = options.db;
    this.serverUserId = options.serverUserId;
    this.transport = options.transport;
    this.now = options.now ?? Date.now;
    this.uuid = options.uuid ?? (() => globalThis.crypto.randomUUID());
    this.lock = options.lock;
    this.pollIntervalMs = options.pollIntervalMs ?? 30_000;
    this.maxBackoffMs = options.maxBackoffMs ?? 5 * 60_000;
    this.pullPageLimit = options.pullPageLimit ?? 100;
    this.batchMaxOperations = options.batchMaxOperations ?? 100;
    this.batchMaxBytes = options.batchMaxBytes ?? 512 * 1024;
    if (options.initialState !== undefined) this.status.state = options.initialState;
    if (options.initialError !== undefined) this.status.lastError = options.initialError;
  }

  /** Starts the periodic loop. Safe to call repeatedly. */
  start(): void {
    if (!this.stopped || this.closed) return;
    this.stopped = false;
    this.accountChanged = false;
    this.unsubscribeLocalChanges = subscribeLocalChanges(this.db, () => this.onLocalChange());
    this.schedule(0);
  }

  /** Aborts HTTP work and waits for the current cycle to settle. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.unsubscribeLocalChanges?.();
    this.unsubscribeLocalChanges = null;
    this.localChangeDueAt = null;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.timerDueAt = null;
    this.abort?.abort();
    const running = this.running;
    if (running) {
      try {
        await running;
      } catch {
        // `runOnce` maps failures into a result.
      }
    }
  }

  /** Stops the loop and prevents any further cycle. */
  async close(): Promise<void> {
    await this.stop();
    this.closed = true;
  }

  /**
   * Best-effort departure flush. Only accelerates a pending local commit;
   * callers never await HTTP and an in-flight cycle keeps its single flight.
   */
  flushLocalChangeSoon(): void {
    if (!this.canScheduleLocalChange() || this.localChangeDueAt === null) return;
    this.localChangeDueAt = this.now();
    if (this.running) return;
    // A microtask avoids waiting for a background-throttled browser timer.
    // Recheck because stop/close or another trigger can run before it does.
    void Promise.resolve().then(() => {
      if (!this.canScheduleLocalChange() || this.localChangeDueAt === null || this.running) return;
      return this.runOnce();
    }).catch((error: unknown) => {
      if (!this.stopped && !this.closed) this.applyError(error);
    });
  }

  /**
   * Runs exactly one push+pull cycle. Concurrent callers share the in-flight
   * cycle, so two timers or two UI triggers cannot build duplicate batches.
   */
  runOnce(): Promise<SyncCycleResult> {
    if (this.running) return this.running;
    if (this.closed) {
      return Promise.resolve({
        state: 'idle',
        pushed: 0,
        pulled: 0,
        cursor: '0',
        error: 'engine closed',
      });
    }
    const retryAt = this.status.nextRetryAt;
    if (retryAt !== null && retryAt > this.now()) {
      const { state, lastError } = this.status;
      return getMeta(this.db, 'pull_cursor').then((cursor) => ({
        state, pushed: 0, pulled: 0, cursor: cursor ?? '0', error: lastError,
      }));
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.timerDueAt = null;
    // This cycle includes all commits made before it started. Later commits
    // retain a bounded follow-up, including ones arriving during pull.
    this.localChangeDueAt = null;
    this.running = this.withLock(() => this.cycle()).finally(() => {
      this.running = null;
      // An immediate retry after a network change also resets the periodic loop.
      if (this.stopped || this.closed || this.accountChanged || this.status.state === 'paused_auth') return;
      const retryAt = this.status.nextRetryAt;
      const delay = retryAt !== null && retryAt > this.now()
        ? retryAt - this.now()
        : this.backoffDelay(this.status.state);
      const localDueAt = this.localChangeDueAt;
      const localPending = localDueAt !== null &&
        (this.status.state === 'success' || this.status.state === 'conflict');
      if (!localPending) this.localChangeDueAt = null;
      if (localPending && localDueAt <= this.now()) {
        this.flushLocalChangeSoon();
        return;
      }
      this.schedule(localPending ? Math.min(delay, localDueAt - this.now()) : delay);
    });
    return this.running;
  }

  private withLock<T>(task: () => Promise<T>): Promise<T> {
    if (!this.lock) return task();
    return this.lock(`trippocket-sync:${this.serverUserId}`, task);
  }

  private canScheduleLocalChange(): boolean {
    if (this.stopped || this.closed || this.accountChanged ||
        this.status.state === 'paused_auth') return false;
    // Local writes cannot bypass an offline/server backoff or Retry-After.
    // The existing timer will drain the durable queue when retries are due.
    return this.status.state !== 'offline' && this.status.state !== 'error' &&
      (this.status.nextRetryAt === null || this.status.nextRetryAt <= this.now());
  }

  private onLocalChange(): void {
    if (!this.canScheduleLocalChange()) return;
    this.localChangeDueAt ??= this.now() + LOCAL_CHANGE_DELAY_MS;
    if (this.running) return;
    // Coalesce a burst without postponing startup, a poll, or the first save.
    if (this.timerDueAt === null || this.localChangeDueAt < this.timerDueAt) {
      this.schedule(Math.max(0, this.localChangeDueAt - this.now()));
    }
  }

  private schedule(delayMs: number): void {
    if (this.stopped || this.closed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timerDueAt = this.now() + delayMs;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.timerDueAt = null;
      const retryAt = this.status.nextRetryAt;
      if (retryAt !== null && retryAt > this.now()) {
        this.schedule(retryAt - this.now());
        return;
      }
      void this.runOnce().catch((error: unknown) => {
        if (!this.stopped && !this.closed) this.applyError(error);
      });
    }, Math.min(delayMs, 2_147_483_647));
  }

  private backoffDelay(state: SyncEngineState): number {
    if (state === 'success') {
      this.failures = 0;
      return this.pollIntervalMs;
    }
    this.failures = Math.min(this.failures + 1, 10);
    const base = Math.min(this.maxBackoffMs, 1_000 * 2 ** this.failures);
    const jitter = Math.floor(base * 0.2 * Math.random());
    return base + jitter;
  }

  private async cycle(): Promise<SyncCycleResult> {
    this.status.issue = null;
    this.status.httpStatus = null;
    this.status.nextRetryAt = null;
    this.status.state = 'running';
    this.status.lastRunAt = this.now();
    this.abort = new AbortController();
    const signal = this.abort.signal;
    let pushed = 0;
    let pulled = 0;

    try {
      if (!(await isBootstrapComplete(this.db))) {
        throw new Error('account bootstrap is not complete');
      }
      await assertSameOwner(this.transport, this.serverUserId, signal);
      this.accountChanged = false;

      pushed = await this.pushLoop(signal);
      pulled = await this.pullLoop(signal);

      const conflicts = await countOpenConflicts(this.db);
      this.status.state = conflicts > 0 ? 'conflict' : 'success';
      this.status.lastError = conflicts > 0 ? 'unresolved sync conflict' : null;
      this.status.nextRetryAt = null;
      if (conflicts === 0) this.status.lastSuccessAt = this.now();
    } catch (error) {
      this.applyError(error);
    } finally {
      this.abort = null;
    }

    const cursor = (await getMeta(this.db, 'pull_cursor')) ?? '0';
    return {
      state: this.status.state,
      pushed,
      pulled,
      cursor,
      error: this.status.lastError,
    };
  }

  private applyError(error: unknown): void {
    this.status.httpStatus = error instanceof SyncHttpError ? error.status : null;
    this.status.issue = null;
    this.status.nextRetryAt = null;
    this.status.lastError = errorMessage(error);
    if (error instanceof SyncAuthError) {
      this.status.state = 'paused_auth';
      this.status.nextRetryAt = null;
      return;
    }
    if (error instanceof SyncAccountChangedError) {
      this.status.state = 'account_changed';
      this.accountChanged = true;
      return;
    }
    if (error instanceof SyncHttpError) {
      this.status.issue = error.status === 429 ? 'rateLimit' : error.status >= 500 ? 'server' : 'request';
      if (error.status === 429 || error.status === 503 || error.status >= 500) {
        this.status.state = 'offline';
        this.status.nextRetryAt =
          error.retryAfterMs !== null ? this.now() + error.retryAfterMs : null;
        return;
      }
      this.status.state = 'error';
      return;
    }
    if (error instanceof SyncNetworkError || isAbort(error)) {
      this.status.issue = error instanceof SyncNetworkError && error.cause instanceof RequestTimeout
        ? 'timeout' : 'network';
      this.status.state = isAbort(error) && this.stopped ? 'idle' : 'offline';
      return;
    }
    this.status.issue = error instanceof SyncProtocolError ? 'protocol' : 'local';
    this.status.state = 'error';
  }

  private async pushLoop(signal: AbortSignal): Promise<number> {
    let pushed = 0;
    for (;;) {
      const conflicted = await this.conflictedKeySet();
      const prepared = await prepareBatch({
        db: this.db,
        now: this.now(),
        uuid: this.uuid,
        maxOperations: this.batchMaxOperations,
        maxBytes: this.batchMaxBytes,
        conflictedKeys: conflicted,
      });
      if (!prepared) break;

      let raw: unknown;
      try {
        raw = await this.transport.push(prepared.operations, signal);
      } catch (error) {
        if (error instanceof SyncHttpError && error.status === 409) {
          const conflict = parseConflictBody(error.body, prepared.operations);
          if (conflict) {
            const converged = await this.recordPushConflict(prepared, conflict);
            // A 409 rolled back the rest of the batch. Retry its immutable
            // operations now instead of leaving a purchase waiting for a poll.
            if (converged) continue;
            break;
          }
        }
        await this.markBatchFailed(prepared, error);
        throw error;
      }

      let response: WirePushResponse;
      try {
        response = validatePushResponse(raw, prepared.operations);
      } catch (error) {
        await this.markBatchFailed(prepared, error);
        throw error;
      }

      await this.applyPushSuccess(prepared, response);
      pushed += prepared.operations.length;
    }
    return pushed;
  }

  private async markBatchFailed(prepared: PreparedBatch, error: unknown): Promise<void> {
    const message = errorMessage(error);
    await serializedTransaction(this.db, async (tx) => {
      for (const { entry } of prepared.entries) {
        await setOutboxStatus(
          tx,
          entry.operationId,
          'inflight',
          entry.attempts,
          message
        );
      }
    });
  }

  private async applyPushSuccess(
    prepared: PreparedBatch,
    response: WirePushResponse
  ): Promise<void> {
    const byId = new Map(prepared.entries.map((item) => [item.entry.operationId, item.entry]));
    await serializedTransaction(this.db, async (tx) => {
      for (const result of response.results) {
        const entry = byId.get(result.operationId);
        if (!entry) throw new Error('Push response contained an unknown operation');
        await upsertShadow(
          tx,
          entry.entity,
          entry.key,
          result.version,
          result.kind === 'delete',
          entry.kind === 'put' ? entry.data : null,
          this.now()
        );
        // Only clear the dirty marker that this operation snapshotted. A local
        // edit made while the request was in flight keeps its newer generation.
        await clearDirtyIfGeneration(tx, entry.entity, entry.key, entry.generation);
        await deleteOutbox(tx, entry.operationId);
      }
    });
  }

  private async recordPushConflict(
    prepared: PreparedBatch,
    conflict: ParsedConflict
  ): Promise<boolean> {
    const entry = prepared.entries.find((item) => item.entry.operationId === conflict.operationId);
    if (!entry) {
      await this.markBatchFailed(prepared, new SyncProtocolError('Conflict names an unknown operation'));
      throw new SyncProtocolError('Conflict names an unknown operation');
    }
    return serializedTransaction(this.db, async (tx) => {
      for (const item of prepared.entries) {
        if (item.entry.operationId === conflict.operationId) {
          await deleteOutbox(tx, item.entry.operationId);
        } else {
          await setOutboxStatus(
            tx,
            item.entry.operationId,
            'inflight',
            item.entry.attempts,
            'SYNC_CONFLICT'
          );
        }
      }
      const shadow = await getShadow(tx, conflict.entity, conflict.key);
      const row = await readEntityRow(tx, conflict.entity, conflict.key);
      // Only a validated 409 naming this operation is authoritative. Compare
      // with the live setting, since the user can edit it during the request.
      if (conflict.entity === 'settings' &&
          conflict.currentVersion !== '0' &&
          (!shadow || compareVersion(conflict.currentVersion, shadow.version) > 0) &&
          sameSharedSetting(conflict.key, row?.value, conflict.data)) {
        await upsertShadow(tx, 'settings', conflict.key, conflict.currentVersion, false, conflict.data, this.now());
        const dirty = await getDirty(tx, 'settings', conflict.key);
        if (dirty) await clearDirtyIfGeneration(tx, 'settings', conflict.key, dirty.generation);
        return true;
      }
      let localData: JsonObject | null = null;
      if (row) {
        try {
          localData = rowToWireData(conflict.entity, row, shadow?.data ?? null);
        } catch {
          localData = null;
        }
      }
      await recordConflict(tx, {
        entity: conflict.entity,
        key: conflict.key,
        operationId: conflict.operationId,
        reason: 'push_remote_changed',
        localData,
        remoteVersion: conflict.currentVersion,
        remoteDeleted: conflict.deleted,
        remoteData: conflict.data,
        now: this.now(),
      });
      // Keep the shadow aligned with the server's current version. The local
      // dirty generation stays untouched and blocks automatic replay. Version
      // 0 means the row does not exist, so a stale local shadow must go away
      // as well; otherwise keep_local would retry with an impossible base.
      if (conflict.currentVersion !== '0') {
        await upsertShadow(
          tx,
          conflict.entity,
          conflict.key,
          conflict.currentVersion,
          conflict.deleted,
          conflict.data,
          this.now()
        );
      } else {
        await deleteShadow(tx, conflict.entity, conflict.key);
      }
      return false;
    });
  }

  private async conflictedKeySet(): Promise<Set<string>> {
    const conflicts = await listConflicts(this.db, true);
    return new Set(conflicts.map((conflict) => `${conflict.entity}\u0000${conflict.key}`));
  }

  private async pullLoop(signal: AbortSignal): Promise<number> {
    let cursor = (await getMeta(this.db, 'pull_cursor')) ?? '0';
    let pulled = 0;
    const matches: PullSettingMatches = new Map();
    for (;;) {
      const raw = await this.transport.pull(cursor, this.pullPageLimit, signal);
      const page = validatePullResponse(raw, cursor);
      await applyPullPage(this.db, page.changes, page.nextCursor, this.now(), { hasMore: page.hasMore, matches });
      pulled += page.changes.length;
      cursor = page.nextCursor;
      if (!page.hasMore) break;
    }
    return pulled;
  }

  async getStatus(): Promise<SyncStatus> {
    const [cursor, pending, inflight, conflicts, bootstrap] = await Promise.all([
      getMeta(this.db, 'pull_cursor'),
      countPendingChanges(this.db),
      countOutbox(this.db, 'inflight'),
      countOpenConflicts(this.db),
      isBootstrapComplete(this.db),
    ]);
    return {
      state: this.status.state,
      userId: this.serverUserId,
      issue: this.status.issue,
      httpStatus: this.status.httpStatus,
      bootstrap: bootstrap ? 'complete' : 'required',
      cursor: cursor ?? '0',
      pendingCount: pending,
      conflictCount: conflicts,
      inflightCount: inflight,
      lastError: this.status.lastError,
      lastRunAt: this.status.lastRunAt,
      lastSuccessAt: this.status.lastSuccessAt,
      nextRetryAt: this.status.nextRetryAt,
    };
  }

  async getPendingOperations(): Promise<SyncOutboxEntry[]> {
    return listOutbox(this.db);
  }

  async getConflicts(openOnly = true): Promise<SyncConflictRecord[]> {
    return withReadLock(() => listConflicts(this.db, openOnly));
  }

  /**
   * Interactive callers pass the reviewed snapshot. Numeric IDs are retained
   * for callers that intentionally resolve the latest stored version.
   *
   * `keep_local` keeps the local row and schedules a new versioned put using
   * the remote version as base. `use_remote` discards the local dirty state and
   * applies the remote snapshot. Neither is automatic.
   */
  async resolveConflict(target: number | SyncConflictRecord, resolution: SyncConflictResolution): Promise<void> {
    const id = typeof target === 'number' ? target : target.id;
    await serializedTransaction(this.db, async (tx) => {
      const conflict = await getConflict(tx, id);
      if (!conflict || conflict.resolvedAt !== null) throw new ConflictChangedError();
      // Pull can update an existing conflict in place. Never apply a choice
      // about a different snapshot, including a newer local preference.
      if (typeof target !== 'number' && (
        target.entity !== conflict.entity || target.key !== conflict.key ||
        target.remoteVersion !== conflict.remoteVersion || target.remoteDeleted !== conflict.remoteDeleted ||
        target.createdAt !== conflict.createdAt || target.operationId !== conflict.operationId ||
        (conflict.entity === 'settings' && (target.localData?.value !== conflict.localData?.value ||
          target.remoteData?.value !== conflict.remoteData?.value))
      )) throw new ConflictChangedError();

      if (resolution === 'keep_local') {
        await markDirty(tx, conflict.entity, conflict.key);
        await markConflictResolved(tx, id, this.now());
        return;
      }
      await installCaptureGuard(tx, 'conflict_resolution');
      try {
        // Version "0" means the server has no such row (for example a queued
        // delete of a record that only existed locally). Using the remote
        // snapshot therefore means deleting the local row.
        if (conflict.remoteVersion === '0' || conflict.remoteDeleted) {
          await applyEntityDelete(tx, conflict.entity, conflict.key);
        } else if (conflict.remoteData) {
          await applyEntityPut(tx, conflict.entity, conflict.key, conflict.remoteData);
        }
        if (conflict.remoteVersion && conflict.remoteVersion !== '0') {
          await upsertShadow(
            tx,
            conflict.entity,
            conflict.key,
            conflict.remoteVersion,
            conflict.remoteDeleted === true,
            conflict.remoteData,
            this.now()
          );
        } else {
          // The server has no row; any local shadow is stale.
          await deleteShadow(tx, conflict.entity, conflict.key);
        }
        await deleteDirty(tx, conflict.entity, conflict.key);
      } finally {
        await removeCaptureGuard(tx);
      }
      await markConflictResolved(tx, id, this.now());
    });
  }
}

export { SyncAccountChangedError } from './bootstrap';
