import { prepareUsage } from '../services/productActivity';
import { getDb } from '../db';
import { LOCAL_USER_ID } from '../db/migrations';
import type { TripRow } from '../db/types';
import { uuid } from '../lib/id';
import { getSetting, setSetting } from './settingsRepo';
import { deleteTripRows } from './entityMutations';
import { runSerialized, serializedTransaction } from '../sync/db';

export type NewTrip = {
  name: string;
  baseCurrency: string;
  budget?: number | null;
  startDate?: number | null;
  endDate?: number | null;
};

export async function listTrips(): Promise<TripRow[]> {
  return getDb().getAllAsync<TripRow>(
    'SELECT * FROM trips WHERE user_id = ? ORDER BY created_at DESC',
    [LOCAL_USER_ID]
  );
}

export async function getTrip(id: string): Promise<TripRow | null> {
  const row = await getDb().getFirstAsync<TripRow>('SELECT * FROM trips WHERE id = ?', [id]);
  return row ?? null;
}

export async function createTrip(data: NewTrip): Promise<string> {
  const id = uuid();
  const db = getDb();
  const record = prepareUsage(db, 'create_trip');
  await serializedTransaction(db, async (tx) => {
    const db = tx;
    await db.runAsync(
      `INSERT INTO trips (id, user_id, name, base_currency, budget, start_date, end_date, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        LOCAL_USER_ID,
        data.name.trim(),
        data.baseCurrency,
        data.budget ?? null,
        data.startDate ?? null,
        data.endDate ?? null,
        Date.now(),
      ]
    );
    // Первая созданная поездка становится активной автоматически.
    const active = await db.getFirstAsync<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'active_trip_id'",
      []
    );
    if (!active?.value) {
      await db.runAsync(
        `INSERT INTO settings (key, value) VALUES ('active_trip_id', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        [id]
      );
    }
  });
  await record?.();
  return id;
}

export async function updateTrip(id: string, data: Partial<NewTrip>): Promise<void> {
  const fields: string[] = [];
  const values: (string | number | null)[] = [];
  if (data.name !== undefined) { fields.push('name = ?'); values.push(data.name.trim()); }
  if (data.baseCurrency !== undefined) { fields.push('base_currency = ?'); values.push(data.baseCurrency); }
  if (data.budget !== undefined) { fields.push('budget = ?'); values.push(data.budget); }
  if (data.startDate !== undefined) { fields.push('start_date = ?'); values.push(data.startDate); }
  if (data.endDate !== undefined) { fields.push('end_date = ?'); values.push(data.endDate); }
  if (fields.length === 0) return;
  values.push(id);
  await runSerialized(getDb(), `UPDATE trips SET ${fields.join(', ')} WHERE id = ?`, values);
}

/** Удаляет поездку вместе со всеми её тратами из актуального журнала. */
export async function deleteTrip(id: string): Promise<void> {
  await deleteTripRows(getDb(), id);
}

export async function getActiveTripId(): Promise<string | null> {
  const id = await getSetting('active_trip_id');
  return id && id.length > 0 ? id : null;
}

export async function getActiveTrip(): Promise<TripRow | null> {
  const id = await getActiveTripId();
  return id ? getTrip(id) : null;
}

export async function setActiveTrip(id: string): Promise<void> {
  await setSetting('active_trip_id', id);
}
