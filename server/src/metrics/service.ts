import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenant } from '../db/tenant.js';
import { HttpError } from '../http/errors.js';

export const consentSchema = z.strictObject({ enabled: z.boolean() });
export const activitySchema = z.strictObject({
  consentId: z.uuid(),
  days: z.array(z.iso.date()).min(1).max(90),
});

type Consent = { consentId: string; since: string };
const noConsent = { consentId: null, since: null };

// Serialize against revoke/re-enable even when no consent row exists yet.
// The lock key comes from the authenticated account, never the request body.
// This keeps activity writes insert-only without granting UPDATE for row locks.
async function lockConsent(client: PoolClient, owner: string) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('trippocket:metrics:' || $1, 0))", [owner]);
}

export function metricsConsent(pool: Pool, owner: string, enabled?: boolean) {
  return withTenant(pool, owner, async client => {
    if (enabled !== undefined) {
      await lockConsent(client, owner);
      if (!enabled) {
        await client.query('DELETE FROM product_metrics_consent WHERE owner_id = $1', [owner]);
        return noConsent;
      }
      await client.query(
        'INSERT INTO product_metrics_consent (owner_id) VALUES ($1) ON CONFLICT DO NOTHING',
        [owner]
      );
    }
    const result = await client.query<Consent>(
      `SELECT consent_id AS "consentId", to_char(since, 'YYYY-MM-DD') AS since
       FROM product_metrics_consent WHERE owner_id = $1`, [owner]
    );
    return result.rows[0] ?? noConsent;
  });
}

export function recordActivity(pool: Pool, owner: string, activity: z.infer<typeof activitySchema>) {
  return withTenant(pool, owner, async client => {
    await lockConsent(client, owner);
    // Use the same transaction-stable Moscow date as the table defaults and RLS.
    const result = await client.query<{ first: string; today: string }>(
      `WITH bounds AS (SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Moscow')::date AS today)
       SELECT to_char(greatest(since, today - 89), 'YYYY-MM-DD') AS first,
              to_char(today, 'YYYY-MM-DD') AS today
       FROM product_metrics_consent CROSS JOIN bounds
       WHERE owner_id = $1 AND consent_id = $2`, [owner, activity.consentId]
    );
    const bounds = result.rows[0];
    if (!bounds) throw new HttpError(409, 'METRICS_CONSENT_CHANGED');
    if (activity.days.some(day => day < bounds.first || day > bounds.today)) {
      throw new HttpError(400, 'INVALID_REQUEST');
    }
    await client.query(
      `INSERT INTO product_metrics_days (owner_id, day)
       SELECT $1, unnest($2::date[]) ON CONFLICT DO NOTHING`, [owner, activity.days]
    );
  });
}
