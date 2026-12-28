import { compareVersion, isVersionString } from './decimal';
import { serializedTransaction, type SyncDatabase } from './db';
import { SyncProtocolError } from './errors';
import { applyEntityDelete, applyEntityPut, readEntityRow, rowToWireData } from './mapping';
import { setMeta } from './schema';
import { sameSharedSetting, settleMatchingSettings } from './settingMatches';
import {
  getDirty,
  getOutboxByKey,
  getShadow,
  installCaptureGuard,
  recordConflict,
  removeCaptureGuard,
  upsertShadow,
} from './store';
import { isDeviceSetting, isSyncedSetting, type JsonObject, type WireChange } from './types';
import { validateEntityData, validateEntityKey } from './validate';

export type ApplyPageResult = {
  applied: number;
  conflicts: number;
};

// Shared across the pages of one pull. Losing this set on interruption is
// safe: the dirty row remains and the next push will perform a version check.
export type PullSettingMatches = Map<string, { generation: number; version: string; value: string }>;

function localWireData(row: Record<string, unknown> | null, entity: WireChange['entity'], shadowData: JsonObject | null): JsonObject | null {
  if (!row) return null;
  try {
    return rowToWireData(entity, row, shadowData);
  } catch {
    return null;
  }
}

/**
 * Applies one validated pull page and advances the pull cursor in the same
 * serialized transaction. Pull cursors are completely separate from push
 * acknowledgements: a push response cursor is never written here.
 *
 * Matching content is never proof that a specific queued `operationId`
 * committed. Pull never acknowledges a queued operation. Only an unqueued
 * shared preference may converge by value, after seeing the entire journal.
 * A stale echo cannot rewind the shadow, and a genuinely newer remote version
 * while a local operation is still queued is left for the next push, whose
 * CAS conflict carries the authoritative current version.
 */
export async function applyPullPage(
  db: SyncDatabase,
  changes: WireChange[],
  nextCursor: string,
  now: number,
  page?: { hasMore: boolean; matches: PullSettingMatches }
): Promise<ApplyPageResult> {
  // Validate every change in the page before opening the write transaction.
  // A caller that bypasses `validatePullResponse` still cannot write a single
  // row, shadow or cursor from a malformed page. Engine pulls validate the
  // whole response even earlier.
  for (const change of changes) {
    validateEntityKey(change.entity, change.key);
    if (!isVersionString(change.version) || change.version === '0') {
      throw new SyncProtocolError('Pull change version must be positive');
    }
    if (change.kind === 'put') {
      if (!change.data) throw new Error('Validated put change has no data');
      validateEntityData(change.entity, change.key, change.data);
    } else if (change.data !== null) {
      throw new Error('Validated delete change carries data');
    }
  }

  return serializedTransaction(db, async (tx) => {
    const db = tx;
    const matches: PullSettingMatches = page?.matches ?? new Map();
    if (changes.length) await installCaptureGuard(db, 'remote_apply');
    let applied = 0;
    let conflicts = 0;
    const settingConflicts = new Set<string>();
    try {
      for (const change of changes) {
        // Old clients may keep sending these. Validate them with the rest of
        // the page, then consume their cursors without changing this device.
        if (change.entity === 'settings' && isDeviceSetting(change.key)) continue;
        const shadow = await getShadow(db, change.entity, change.key);
        const dirty = await getDirty(db, change.entity, change.key);
        const outbox = await getOutboxByKey(db, change.entity, change.key);

        if (dirty) {
          if (shadow && compareVersion(change.version, shadow.version) <= 0) {
            // An older/equal echo cannot overwrite local data, move the shadow
            // back, or acknowledge a queued operation.
            continue;
          }
          if (outbox) {
            // The queue owns this key. The next push retries the immutable
            // operation id; a real server conflict is reported there with the
            // authoritative current version. Pull must not silently drop it.
            continue;
          }

          const row = await readEntityRow(db, change.entity, change.key);
          await upsertShadow(
            db, change.entity, change.key, change.version, change.kind === 'delete', change.data, now
          );
          if (change.entity === 'settings') {
            if (typeof row?.value === 'string' && sameSharedSetting(change.key, row.value, change.data)) {
              // A newer change in this or the next page can still diverge.
              // Keep the dirty generation until the final page.
              matches.set(change.key, { generation: dirty.generation, version: change.version, value: row.value });
              await db.runAsync(
                "UPDATE sync_conflicts SET resolved_at = ? WHERE entity = 'settings' AND key = ? AND resolved_at IS NULL",
                [now, change.key]
              );
              settingConflicts.delete(change.key);
              continue;
            }
            matches.delete(change.key);
            settingConflicts.add(change.key);
          } else {
            conflicts += 1;
          }
          await recordConflict(db, {
            entity: change.entity,
            key: change.key,
            operationId: null,
            reason: 'pull_remote_changed',
            localData: localWireData(row, change.entity, shadow?.data ?? null),
            remoteVersion: change.version,
            remoteDeleted: change.kind === 'delete',
            remoteData: change.data,
            now,
          });
          continue;
        }

        if (shadow && compareVersion(change.version, shadow.version) <= 0) {
          // Duplicate or stale page; page replay is safe.
          continue;
        }

        if (change.kind === 'put') {
          if (!change.data) throw new Error('Validated put change has no data');
          await applyEntityPut(db, change.entity, change.key, change.data);
        } else {
          await applyEntityDelete(db, change.entity, change.key);
        }
        await upsertShadow(
          db,
          change.entity,
          change.key,
          change.version,
          change.kind === 'delete',
          change.data,
          now
        );
        applied += 1;
      }
      if (!page?.hasMore) {
        for (const [key, { generation, version, value }] of matches) {
          if (!isSyncedSetting(key)) continue;
          await db.runAsync(
            `DELETE FROM sync_dirty WHERE entity = 'settings' AND key = ? AND generation = ?
               AND EXISTS (SELECT 1 FROM settings WHERE key = ? AND value = ?)
               AND EXISTS (SELECT 1 FROM sync_shadow WHERE entity = 'settings' AND key = ? AND version = ? AND deleted = 0)
               AND NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'settings' AND key = ?)`,
            [key, generation, key, value, key, version, key]
          );
        }
        await settleMatchingSettings(db, now);
      }
      await setMeta(db, 'pull_cursor', nextCursor);
    } finally {
      if (changes.length) await removeCaptureGuard(db);
    }
    return { applied, conflicts: conflicts + settingConflicts.size };
  });
}
