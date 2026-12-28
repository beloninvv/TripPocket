import { LOCAL_USER_ID } from '../db/migrations';
import { runSerialized, serializedTransaction, type SyncDatabase } from '../sync/db';
import { settleMatchingSettings } from '../sync/settingMatches';
import { isSyncedSetting, type SettingKey } from '../sync/types';

/**
 * Multi-statement business mutations kept free of Expo imports so they can be
 * exercised with a real node:sqlite database in tests. Each function runs in a
 * serialized transaction, so its row changes and sync-capture triggers are
 * atomic with respect to remote apply and other writes.
 */

/** In the PWA a new local choice may itself settle an earlier conflict offline. */
export async function writeSetting(
  db: SyncDatabase, key: SettingKey, value: string, accountMode: boolean
): Promise<void> {
  const sql = `INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
    WHERE settings.value IS NOT excluded.value`;
  if (!accountMode || !isSyncedSetting(key)) {
    await runSerialized(db, sql, [key, value]);
    return;
  }
  await serializedTransaction(db, async tx => {
    const result = await tx.runAsync(sql, [key, value]);
    if (result.changes) await settleMatchingSettings(tx, Date.now(), key);
  });
}

/** Deletes a trip and all of its journal entries, then repairs active trip. */
export async function deleteTripRows(db: SyncDatabase, id: string): Promise<void> {
  await serializedTransaction(db, async (tx) => {
    const db = tx;
    await db.runAsync('DELETE FROM transactions WHERE trip_id = ?', [id]);
    await db.runAsync('DELETE FROM trips WHERE id = ?', [id]);
    const active = await db.getFirstAsync<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'active_trip_id'",
      []
    );
    if (active?.value === id) {
      const next = await db.getFirstAsync<{ id: string }>(
        'SELECT id FROM trips WHERE user_id = ? ORDER BY created_at DESC LIMIT 1',
        [LOCAL_USER_ID]
      );
      await db.runAsync(
        `INSERT INTO settings (key, value) VALUES ('active_trip_id', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        [next?.id ?? '']
      );
    }
  });
}

/** The settings screen must never silently reclassify history or templates. */
export function deleteUnusedGroup(db: SyncDatabase, kind: 'sphere' | 'category', id: string): Promise<boolean> {
  return serializedTransaction(db, async tx => {
    const sql = kind === 'sphere'
      ? `DELETE FROM spheres WHERE id = ? AND is_default = 0
         AND NOT EXISTS (SELECT 1 FROM categories WHERE sphere_id = spheres.id)
         AND NOT EXISTS (SELECT 1 FROM transactions WHERE sphere_id = spheres.id)`
      : `DELETE FROM categories WHERE id = ?
         AND NOT EXISTS (SELECT 1 FROM templates WHERE category_id = categories.id)
         AND NOT EXISTS (SELECT 1 FROM transactions WHERE category_id = categories.id)`;
    if (!(await tx.runAsync(sql, [id])).changes) return false;
    await tx.runAsync("UPDATE settings SET value = '' WHERE key = ? AND value = ?", ['last_' + kind, id]);
    return true;
  });
}

/** Deletes a sphere and clears it from categories and journal entries. */
export async function deleteSphereRows(db: SyncDatabase, id: string): Promise<void> {
  await serializedTransaction(db, async (tx) => {
    const db = tx;
    await db.runAsync('UPDATE transactions SET sphere_id = NULL WHERE sphere_id = ?', [id]);
    await db.runAsync('UPDATE categories SET sphere_id = NULL WHERE sphere_id = ?', [id]);
    await db.runAsync('DELETE FROM spheres WHERE id = ?', [id]);
  });
}

/** Deletes a fund and its entries. */
export async function deleteFundRows(db: SyncDatabase, id: string): Promise<void> {
  await serializedTransaction(db, async (tx) => {
    const db = tx;
    await db.runAsync('DELETE FROM fund_entries WHERE fund_id = ?', [id]);
    await db.runAsync('DELETE FROM funds WHERE id = ?', [id]);
  });
}
