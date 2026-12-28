import type { SyncDatabase } from './db';
import { isVersionString } from './decimal';
import { clearDirtyIfGeneration, markConflictResolved } from './store';
import { isSyncedSetting, type JsonObject, type SyncedSettingKey } from './types';
import { validateEntityData } from './validate';

/** Match raw stored values only. A missing row, a tombstone and '' are distinct. */
export function sameSharedSetting(
  key: string, local: unknown, remote: JsonObject | null
): boolean {
  return isSyncedSetting(key)
    && typeof local === 'string' && local === remote?.value;
}

/**
 * An old client could leave an explicit choice between two identical values.
 * Also check the live row when a user changes a preference during a review.
 * Only settle a conflict backed by the same, latest validated server snapshot.
 * A queued operation still needs its own push response.
 * Caller holds the transaction on the owner-bound file.
 */
export async function settleMatchingSettings(
  db: SyncDatabase, now: number, onlyKey?: SyncedSettingKey
): Promise<void> {
  const rows = await db.getAllAsync<{
    id: number; key: string; value: string; generation: number; version: string; data: string;
  }>(
    `SELECT c.id, c.key, s.value, d.generation, h.version, h.data
       FROM sync_conflicts c
       JOIN settings s ON s.key = c.key
       JOIN sync_dirty d ON d.entity = c.entity AND d.key = c.key
       JOIN sync_shadow h ON h.entity = c.entity AND h.key = c.key
         AND h.version = c.remote_version AND h.data = c.remote_data
      WHERE c.entity = 'settings' AND c.resolved_at IS NULL
        AND (? IS NULL OR c.key = ?)
        AND c.remote_deleted = 0 AND h.deleted = 0
        AND NOT EXISTS (SELECT 1 FROM sync_outbox o WHERE o.entity = c.entity AND o.key = c.key)`,
    [onlyKey ?? null, onlyKey ?? null]
  );
  for (const row of rows) {
    if (!isVersionString(row.version) || row.version === '0') continue;
    let remote: JsonObject;
    try {
      remote = JSON.parse(row.data);
      validateEntityData('settings', row.key, remote);
    } catch {
      // Corrupt local metadata never authorizes discarding an edit.
      continue;
    }
    if (!sameSharedSetting(row.key, row.value, remote)) continue;
    await clearDirtyIfGeneration(db, 'settings', row.key, row.generation);
    await markConflictResolved(db, row.id, now);
  }
}
