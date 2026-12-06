import { isVersionString } from './decimal';
import { SyncProtocolError } from './errors';
import {
  SYNC_ENTITIES,
  type JsonObject,
  type SyncEntity,
  type WireChange,
  type WireOperation,
  type WirePullResponse,
  type WirePushResponse,
  type WirePushResult,
} from './types';
import { validateEntityData, validateEntityKey } from './validate';

export { SyncProtocolError };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readVersion(value: unknown, label: string): string {
  if (!isVersionString(value)) {
    throw new SyncProtocolError(`${label} must be a non-negative int64 decimal string`);
  }
  return value;
}

function readEntity(value: unknown): SyncEntity {
  if (typeof value !== 'string' || !(SYNC_ENTITIES as readonly string[]).includes(value)) {
    throw new SyncProtocolError('Unknown sync entity');
  }
  return value as SyncEntity;
}

function readKey(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 255 || value.includes('\0')) {
    throw new SyncProtocolError('Invalid sync key');
  }
  return value;
}

function readKind(value: unknown): 'put' | 'delete' {
  if (value !== 'put' && value !== 'delete') throw new SyncProtocolError('Invalid sync kind');
  return value;
}

function readData(value: unknown): JsonObject | null {
  if (value === null) return null;
  if (!isObject(value)) throw new SyncProtocolError('Sync data must be an object or null');
  return value as JsonObject;
}

/** Validates `/api/me` and extracts the authoritative owner id. */
export function validateMeResponse(value: unknown): string {
  if (!isObject(value) || !isObject(value.user) || typeof value.user.id !== 'string' || value.user.id.length === 0) {
    throw new SyncProtocolError('Malformed /api/me response');
  }
  return value.user.id;
}

/**
 * Validates a push response against the exact batch that was sent. A result
 * may not change entity/key/kind, and its version must advance past the base
 * version the operation used.
 */
export function validatePushResponse(
  value: unknown,
  sent: WireOperation[]
): WirePushResponse {
  if (!isObject(value) || !Array.isArray(value.results)) {
    throw new SyncProtocolError('Malformed push response');
  }
  const cursor = readVersion(value.cursor, 'push cursor');
  const byId = new Map(sent.map((operation) => [operation.operationId, operation]));
  if (value.results.length !== sent.length) {
    throw new SyncProtocolError('Push response does not match the sent batch');
  }

  const results: WirePushResult[] = [];
  const seen = new Set<string>();
  for (const raw of value.results) {
    if (!isObject(raw)) throw new SyncProtocolError('Malformed push result');
    if (typeof raw.operationId !== 'string') throw new SyncProtocolError('Malformed push result id');
    const operation = byId.get(raw.operationId);
    if (!operation || seen.has(raw.operationId)) {
      throw new SyncProtocolError('Push response contains an unexpected operation');
    }
    seen.add(raw.operationId);
    const entity = readEntity(raw.entity);
    const key = readKey(raw.key);
    const kind = readKind(raw.kind);
    if (entity !== operation.entity || key !== operation.key || kind !== operation.kind) {
      throw new SyncProtocolError('Push result does not match the sent operation');
    }
    const version = readVersion(raw.version, 'result version');
    if (BigInt(version) <= BigInt(operation.baseVersion)) {
      throw new SyncProtocolError('Push result version did not advance');
    }
    if (typeof raw.replayed !== 'boolean') throw new SyncProtocolError('Malformed replay flag');
    results.push({ operationId: raw.operationId, entity, key, kind, version, replayed: raw.replayed });
  }
  return { results, cursor };
}

/**
 * Validates one pull page. Cursors are strictly increasing and `nextCursor`
 * must point at the last applied change (or echo the request cursor for an
 * empty page), so a malformed response can never advance the local cursor.
 */
export function validatePullResponse(
  value: unknown,
  requestCursor: string
): WirePullResponse {
  if (!isObject(value) || !Array.isArray(value.changes)) {
    throw new SyncProtocolError('Malformed pull response');
  }
  const nextCursor = readVersion(value.nextCursor, 'pull nextCursor');
  if (typeof value.hasMore !== 'boolean') throw new SyncProtocolError('Malformed hasMore flag');
  if (BigInt(requestCursor) > BigInt(nextCursor)) {
    throw new SyncProtocolError('Pull cursor moved backwards');
  }

  const changes: WireChange[] = [];
  let previous = BigInt(requestCursor);
  for (const raw of value.changes) {
    if (!isObject(raw)) throw new SyncProtocolError('Malformed pull change');
    const cursor = readVersion(raw.cursor, 'change cursor');
    if (BigInt(cursor) <= previous) {
      throw new SyncProtocolError('Pull change cursors are not strictly increasing');
    }
    previous = BigInt(cursor);
    const entity = readEntity(raw.entity);
    const key = readKey(raw.key);
    const kind = readKind(raw.kind);
    const version = readVersion(raw.version, 'change version');
    // Server record versions start at 1. A zero or older version in a pull
    // page is malformed and must not be able to move the cursor.
    if (BigInt(version) < 1n) throw new SyncProtocolError('Pull change version must be positive');
    const data = readData(raw.data);
    if (kind === 'put' && data === null) throw new SyncProtocolError('Put change is missing data');
    if (kind === 'delete' && data !== null) throw new SyncProtocolError('Delete change carries data');
    // Validate the exact entity payload/key before any page is applied. This
    // also covers the dirty/conflict path: a malformed remote record can never
    // be stored in a shadow row or advance the cursor.
    validateEntityKey(entity, key);
    if (kind === 'put') validateEntityData(entity, key, data);
    changes.push({ cursor, entity, key, kind, version, data });
  }

  if (changes.length === 0) {
    if (BigInt(nextCursor) !== BigInt(requestCursor)) {
      throw new SyncProtocolError('Empty pull page moved the cursor');
    }
    if (value.hasMore) throw new SyncProtocolError('Empty pull page claims more changes');
  } else {
    const last = changes[changes.length - 1]!.cursor;
    if (BigInt(nextCursor) !== BigInt(last)) {
      throw new SyncProtocolError('nextCursor does not match the last change');
    }
  }

  return { changes, nextCursor, hasMore: value.hasMore };
}

/** Firebase-style canonical JSON used only to compare an echo with our own op. */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return 'null';
}

export function sameData(a: JsonObject | null, b: JsonObject | null): boolean {
  return canonicalJson(a) === canonicalJson(b);
}
