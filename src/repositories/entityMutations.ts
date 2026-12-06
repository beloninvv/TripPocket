import { LOCAL_USER_ID } from '../db/migrations';
import { serializedTransaction, type SyncDatabase } from '../sync/db';

/**
 * Multi-statement business mutations kept free of Expo imports so they can be
 * exercised with a real node:sqlite database in tests. Each function runs in a
 * serialized transaction, so its row changes and sync-capture triggers are
 * atomic with respect to remote apply and other writes.
 */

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
