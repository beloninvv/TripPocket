import { LOCAL_USER_ID } from '../db/migrations';
import type { SyncDatabase } from '../sync/db';

/** Navigation is wallet-wide, independent of the visible month and its filters.
 * Mirror the unfiltered journal: purchases and the owner's transfers, never
 * another contributor's deposits or future trip/goal dates. */
export async function lastJournalDate(db: SyncDatabase): Promise<number | null> {
  const row = await db.getFirstAsync<{ latest: number | null }>(
    `SELECT MAX(last_date) AS latest FROM (
       SELECT MAX(spent_at) AS last_date FROM transactions WHERE user_id = ?
       UNION ALL
       SELECT MAX(spent_at) FROM fund_entries
       WHERE user_id = ? AND ((type = 'expense' AND is_return = 0) OR source = 'me')
     )`, [LOCAL_USER_ID, LOCAL_USER_ID]);
  return row?.latest ?? null;
}
