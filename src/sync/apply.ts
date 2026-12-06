import { compareVersion } from './decimal';
import { serializedTransaction, type SyncDatabase } from './db';
import { applyEntityDelete, applyEntityPut, readEntityRow, rowToWireData } from './mapping';
import { setMeta } from './schema';
import {
  getDirty,
  getOutboxByKey,
  getShadow,
  installCaptureGuard,
  recordConflict,
  removeCaptureGuard,
  upsertShadow,
} from './store';
import type { JsonObject, WireChange } from './types';
import { validateEntityData, validateEntityKey } from './validate';

export type ApplyPageResult = {
  applied: number;
  conflicts: number;
};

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
 * committed. A pull page therefore never deletes an outbox operation or a
 * dirty generation; only a verified push response does that by operation id.
 * A stale echo cannot rewind the shadow, and a genuinely newer remote version
 * while a local operation is still queued is left for the next push, whose
 * CAS conflict carries the authoritative current version.
 */
export async function applyPullPage(
  db: SyncDatabase,
  changes: WireChange[],
  nextCursor: string,
  now: number
): Promise<ApplyPageResult> {
  // Validate every change in the page before opening the write transaction.
  // A caller that bypasses `validatePullResponse` still cannot write a single
  // row, shadow or cursor from a malformed page. Engine pulls validate the
  // whole response even earlier.
  for (const change of changes) {
    validateEntityKey(change.entity, change.key);
    if (change.kind === 'put') {
      if (!change.data) throw new Error('Validated put change has no data');
      validateEntityData(change.entity, change.key, change.data);
    } else if (change.data !== null) {
      throw new Error('Validated delete change carries data');
    }
  }

  return serializedTransaction(db, async (tx) => {
    const db = tx;
    await installCaptureGuard(db, 'remote_apply');
    let applied = 0;
    let conflicts = 0;
    try {
      for (const change of changes) {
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
          await upsertShadow(
            db,
            change.entity,
            change.key,
            change.version,
            change.kind === 'delete',
            change.data,
            now
          );
          conflicts += 1;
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
      await setMeta(db, 'pull_cursor', nextCursor);
    } finally {
      await removeCaptureGuard(db);
    }
    return { applied, conflicts };
  });
}
