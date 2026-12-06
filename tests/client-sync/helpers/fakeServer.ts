import {
  SyncAuthError,
  SyncHttpError,
  SyncNetworkError,
  type SyncTransport,
} from '../../../src/sync/transport';
import type {
  JsonObject,
  WireOperation,
  WirePullResponse,
  WirePushResponse,
  WirePushResult,
  SyncEntity,
} from '../../../src/sync/types';
import { canonicalJson } from '../../../src/sync/wire';

type StoredRecord = {
  version: bigint;
  deleted: boolean;
  data: JsonObject | null;
};

type JournalEntry = {
  seq: bigint;
  entity: SyncEntity;
  key: string;
  kind: 'put' | 'delete';
  version: bigint;
  data: JsonObject | null;
};

function recordKey(entity: SyncEntity, key: string): string {
  return `${entity}\u0000${key}`;
}

function clone<T>(value: T): T {
  return value === null || value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

/**
 * In-memory model of the real server contract: CAS versions, durable
 * idempotency, commit-ordered journal, pagination and explicit dependency
 * checks. Tests use it to drive the client core end to end without PostgreSQL.
 */
export class FakeSyncServer {
  sessionUserId = 'user_a';
  readonly ownerId = 'user_a';
  private records = new Map<string, StoredRecord>();
  private journal: JournalEntry[] = [];
  private operations = new Map<string, { fingerprint: string; result: WirePushResult }>();
  private seq = 0n;

  get cursor(): bigint {
    return this.seq;
  }

  reset(): void {
    this.records.clear();
    this.journal = [];
    this.operations.clear();
    this.seq = 0n;
  }

  me(): unknown {
    return { user: { id: this.sessionUserId } };
  }

  /** Seeds a record baseline and a journal entry as another device would. */
  seed(entity: SyncEntity, key: string, data: JsonObject): WirePushResult {
    const current = this.records.get(recordKey(entity, key));
    const version = (current?.version ?? 0n) + 1n;
    this.records.set(recordKey(entity, key), { version, deleted: false, data: clone(data) });
    this.seq += 1n;
    this.journal.push({ seq: this.seq, entity, key, kind: 'put', version, data: clone(data) });
    const result: WirePushResult = {
      operationId: `seed-${this.seq}`,
      entity,
      key,
      kind: 'put',
      version: version.toString(),
      replayed: false,
    };
    this.operations.set(result.operationId, {
      fingerprint: canonicalJson({ entity, key, kind: 'put', baseVersion: (version - 1n).toString(), data }),
      result,
    });
    return result;
  }

  record(entity: SyncEntity, key: string): StoredRecord | null {
    return this.records.get(recordKey(entity, key)) ?? null;
  }

  all(entity: SyncEntity): Array<{ key: string; record: StoredRecord }> {
    const result: Array<{ key: string; record: StoredRecord }> = [];
    for (const [composite, record] of this.records) {
      const [entryEntity, key] = composite.split('\u0000');
      if (entryEntity === entity) result.push({ key: key!, record });
    }
    return result;
  }

  push(operations: WireOperation[]): WirePushResponse {
    const recordsSnapshot = new Map(this.records);
    const operationsSnapshot = new Map(this.operations);
    const journalLength = this.journal.length;
    const seqSnapshot = this.seq;
    try {
      const results: WirePushResult[] = [];
      for (const operation of operations) {
        const fingerprint = canonicalJson({
          entity: operation.entity,
          key: operation.key,
          kind: operation.kind,
          baseVersion: operation.baseVersion,
          data: operation.data ?? null,
        });
        const existing = this.operations.get(operation.operationId);
        if (existing) {
          if (existing.fingerprint !== fingerprint) {
            throw new SyncHttpError(409, 'IDEMPOTENCY_CONFLICT', {
              error: 'IDEMPOTENCY_CONFLICT',
              operationId: operation.operationId,
            }, null);
          }
          results.push({ ...existing.result, replayed: true });
          continue;
        }

        const composite = recordKey(operation.entity, operation.key);
        const current = this.records.get(composite);
        const currentVersion = current?.version ?? 0n;
        if (BigInt(operation.baseVersion) !== currentVersion) {
          throw new SyncHttpError(
            409,
            'SYNC_CONFLICT',
            {
              error: 'SYNC_CONFLICT',
              operationId: operation.operationId,
              entity: operation.entity,
              key: operation.key,
              currentVersion: currentVersion.toString(),
              deleted: current?.deleted ?? false,
              data: clone(current?.data ?? null),
            },
            null
          );
        }
        if (operation.kind === 'delete' && !current) {
          throw new SyncHttpError(
            409,
            'SYNC_CONFLICT',
            {
              error: 'SYNC_CONFLICT',
              operationId: operation.operationId,
              entity: operation.entity,
              key: operation.key,
              currentVersion: '0',
              deleted: false,
              data: null,
            },
            null
          );
        }

        if (operation.kind === 'put') {
          this.assertParents(operation);
        } else {
          this.assertNoChildren(operation);
        }

        const version = currentVersion + 1n;
        const stored: StoredRecord =
          operation.kind === 'put'
            ? { version, deleted: false, data: clone(operation.data as JsonObject) }
            : { version, deleted: true, data: null };
        this.records.set(composite, stored);
        this.seq += 1n;
        this.journal.push({
          seq: this.seq,
          entity: operation.entity,
          key: operation.key,
          kind: operation.kind,
          version,
          data: stored.data,
        });

        const result: WirePushResult = {
          operationId: operation.operationId,
          entity: operation.entity,
          key: operation.key,
          kind: operation.kind,
          version: version.toString(),
          replayed: false,
        };
        this.operations.set(operation.operationId, { fingerprint, result });
        results.push(result);
      }
      return { results, cursor: this.seq.toString() };
    } catch (error) {
      this.records = recordsSnapshot;
      this.operations = operationsSnapshot;
      this.journal.length = journalLength;
      this.seq = seqSnapshot;
      throw error;
    }
  }

  pull(cursor: string, limit: number): WirePullResponse {
    const after = BigInt(cursor);
    const rows = this.journal.filter((entry) => entry.seq > after).slice(0, limit + 1);
    const page = rows.slice(0, limit);
    const hasMore = rows.length > limit;
    const nextCursor = page.length > 0 ? page[page.length - 1]!.seq.toString() : cursor;
    return {
      changes: page.map((entry) => ({
        cursor: entry.seq.toString(),
        entity: entry.entity,
        key: entry.key,
        kind: entry.kind,
        version: entry.version.toString(),
        data: clone(entry.data),
      })),
      nextCursor,
      hasMore,
    };
  }

  private assertParents(operation: WireOperation): void {
    const data = operation.data ?? {};
    const requireParent = (entity: SyncEntity, key: unknown): void => {
      if (key === null || key === undefined) return;
      const parent = this.records.get(recordKey(entity, String(key)));
      if (!parent || parent.deleted) {
        throw new SyncHttpError(409, 'DEPENDENCY_CONFLICT', {
          error: 'DEPENDENCY_CONFLICT',
          operationId: operation.operationId,
          entity: operation.entity,
          key: operation.key,
        }, null);
      }
    };
    if (operation.entity === 'categories') requireParent('spheres', data.sphere_id);
    if (operation.entity === 'transactions') {
      requireParent('categories', data.category_id);
      requireParent('spheres', data.sphere_id);
      requireParent('trips', data.trip_id);
    }
    if (operation.entity === 'templates') requireParent('categories', data.category_id);
    if (operation.entity === 'fund_entries') requireParent('funds', data.fund_id);
  }

  private assertNoChildren(operation: WireOperation): void {
    const children: Array<[SyncEntity, string]> = [];
    if (operation.entity === 'spheres') {
      children.push(['categories', 'sphere_id'], ['transactions', 'sphere_id']);
    } else if (operation.entity === 'categories') {
      children.push(['transactions', 'category_id'], ['templates', 'category_id']);
    } else if (operation.entity === 'trips') {
      children.push(['transactions', 'trip_id']);
    } else if (operation.entity === 'funds') {
      children.push(['fund_entries', 'fund_id']);
    }
    for (const [entity, field] of children) {
      for (const { record } of this.all(entity)) {
        if (record.deleted) continue;
        if (record.data && record.data[field] === operation.key) {
          throw new SyncHttpError(409, 'DEPENDENCY_CONFLICT', {
            error: 'DEPENDENCY_CONFLICT',
            operationId: operation.operationId,
            entity: operation.entity,
            key: operation.key,
          }, null);
        }
      }
    }
  }
}

export type TransportHooks = {
  me?: (call: number) => unknown | Promise<unknown>;
  onPush?: (operations: WireOperation[], call: number) => void | Promise<void>;
  afterPush?: (
    operations: WireOperation[],
    response: WirePushResponse,
    call: number
  ) => void | Promise<void>;
  /** Throw after the server applied the batch, simulating a lost response. */
  loseResponseOnce?: boolean;
  pushOverride?: (operations: WireOperation[], call: number) => unknown;
  pullOverride?: (cursor: string, limit: number, call: number) => unknown;
  onPull?: (cursor: string, limit: number, call: number) => void | Promise<void>;
};

export class FakeTransport implements SyncTransport {
  readonly expectedOwner: string;
  pushCalls: WireOperation[][] = [];
  pullCalls: Array<{ cursor: string; limit: number }> = [];
  meCalls = 0;
  hooks: TransportHooks;

  constructor(
    readonly server: FakeSyncServer,
    hooks: TransportHooks = {},
    expectedOwner: string = server.ownerId
  ) {
    this.hooks = hooks;
    this.expectedOwner = expectedOwner;
  }

  private checkAborted(signal?: AbortSignal): void {
    if (!signal?.aborted) return;
    const error = new Error('The operation was aborted');
    error.name = 'AbortError';
    throw error;
  }

  async me(signal?: AbortSignal): Promise<unknown> {
    this.checkAborted(signal);
    this.meCalls += 1;
    if (this.hooks.me) {
      const result = await this.hooks.me(this.meCalls);
      if (result !== undefined) return result;
    }
    return this.server.me();
  }

  async push(operations: WireOperation[], signal?: AbortSignal): Promise<unknown> {
    this.checkAborted(signal);
    const call = this.pushCalls.length + 1;
    this.pushCalls.push(clone(operations));
    await this.hooks.onPush?.(operations, call);
    this.checkAborted(signal);
    if (this.hooks.pushOverride) return this.hooks.pushOverride(operations, call);
    const response = this.server.push(operations);
    await this.hooks.afterPush?.(operations, response, call);
    this.checkAborted(signal);
    if (this.hooks.loseResponseOnce) {
      this.hooks.loseResponseOnce = false;
      throw new SyncNetworkError('simulated lost response');
    }
    return response;
  }

  async pull(cursor: string, limit: number, signal?: AbortSignal): Promise<unknown> {
    this.checkAborted(signal);
    const call = this.pullCalls.length + 1;
    this.pullCalls.push({ cursor, limit });
    await this.hooks.onPull?.(cursor, limit, call);
    this.checkAborted(signal);
    if (this.hooks.pullOverride) return this.hooks.pullOverride(cursor, limit, call);
    return this.server.pull(cursor, limit);
  }

  /** Convenience for auth tests. */
  static unauthorized(): SyncAuthError {
    return new SyncAuthError();
  }
}
