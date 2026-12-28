/**
 * Client-side wire types for the TripPocket sync protocol.
 *
 * These types intentionally mirror the server contract in
 * `server/src/sync/entities.ts`, but the client never imports server code.
 * Versions and cursors stay decimal strings; they are never coerced to JS
 * numbers.
 */

export const SYNC_ENTITIES = [
  'spheres',
  'categories',
  'trips',
  'transactions',
  'templates',
  'rates',
  'funds',
  'fund_entries',
  'settings',
] as const;

export type SyncEntity = (typeof SYNC_ENTITIES)[number];

export const SETTINGS_KEYS = [
  'language',
  'base_currency',
  'active_trip_id',
  'last_currency',
  'last_sphere',
  'last_category',
  'last_in_trip',
  'theme',
] as const;

export type SettingKey = (typeof SETTINGS_KEYS)[number];

// Older clients and backups still use all eight keys on the wire.
export const DEVICE_SETTING_KEYS = ['theme', 'language', 'last_category'] as const satisfies readonly SettingKey[];
type DeviceSettingKey = (typeof DEVICE_SETTING_KEYS)[number];
export type SyncedSettingKey = Exclude<SettingKey, DeviceSettingKey>;

export function isDeviceSetting(key: string): key is DeviceSettingKey {
  return DEVICE_SETTING_KEYS.some((deviceKey) => deviceKey === key);
}

export const SYNCED_SETTING_KEYS: readonly SyncedSettingKey[] = SETTINGS_KEYS.filter(
  (key): key is SyncedSettingKey => !isDeviceSetting(key)
);

export function isSyncedSetting(key: string): key is SyncedSettingKey {
  return SYNCED_SETTING_KEYS.some((name) => name === key);
}

/** A JSON-safe wire value. */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

export type WireOperation = {
  operationId: string;
  entity: SyncEntity;
  key: string;
  kind: 'put' | 'delete';
  baseVersion: string;
  data?: JsonObject;
};

export type WirePushResult = {
  operationId: string;
  entity: SyncEntity;
  key: string;
  kind: 'put' | 'delete';
  version: string;
  replayed: boolean;
};

export type WirePushResponse = {
  results: WirePushResult[];
  cursor: string;
};

export type WireChange = {
  cursor: string;
  entity: SyncEntity;
  key: string;
  kind: 'put' | 'delete';
  version: string;
  data: JsonObject | null;
};

export type WirePullResponse = {
  changes: WireChange[];
  nextCursor: string;
  hasMore: boolean;
};

export type SyncConflictReason =
  | 'push_remote_changed'
  | 'pull_remote_changed'
  | 'idempotency_conflict'
  | 'dependency_conflict';

export type SyncConflictRecord = {
  id: number;
  entity: SyncEntity;
  key: string;
  operationId: string | null;
  reason: SyncConflictReason;
  localData: JsonObject | null;
  remoteVersion: string | null;
  remoteDeleted: boolean | null;
  remoteData: JsonObject | null;
  createdAt: number;
  resolvedAt: number | null;
};

export type SyncConflictResolution = 'keep_local' | 'use_remote';

export type SyncOutboxEntry = {
  operationId: string;
  entity: SyncEntity;
  key: string;
  kind: 'put' | 'delete';
  baseVersion: string;
  data: JsonObject | null;
  generation: number;
  status: 'pending' | 'inflight';
  attempts: number;
  lastError: string | null;
  createdAt: number;
};

export type SyncEngineState =
  | 'idle'
  | 'running'
  | 'success'
  | 'offline'
  | 'paused_auth'
  | 'account_changed'
  | 'conflict'
  | 'error';

export type SyncStatus = {
  issue: 'network' | 'timeout' | 'rateLimit' | 'server' | 'protocol' | 'local' | 'request' | null;
  httpStatus: number | null;
  state: SyncEngineState;
  userId: string | null;
  bootstrap: 'required' | 'complete';
  cursor: string;
  pendingCount: number;
  conflictCount: number;
  inflightCount: number;
  lastError: string | null;
  lastRunAt: number | null;
  lastSuccessAt: number | null;
  nextRetryAt: number | null;
};

export type SyncCycleResult = {
  state: SyncEngineState;
  pushed: number;
  pulled: number;
  cursor: string;
  error: string | null;
};
