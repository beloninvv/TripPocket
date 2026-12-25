import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenant } from '../db/tenant.js';
import { HttpError } from '../http/errors.js';
import type { eventsSchema } from './events.js';

export const activitySchema = z.strictObject({
  consentId: z.uuid(),
  days: z.array(z.iso.date()).min(1).max(90),
});

export const serviceAccount = 'smoke@trippocket.test';
type Consent = { consentId: string; since: string; registeredAt: number | null };
const noConsent = { consentId: null, since: null };

// Serialize enrollment, operator erasure and deliveries. A stale browser
// must never re-enroll an erased account on startup.
async function lockConsent(client: PoolClient, owner: string) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('trippocket:metrics:' || $1, 0))", [owner]);
}

export function enrollment(pool: Pool, owner: string, action?: 'start' | 'signup') {
  return withTenant(pool, owner, async client => {
    if (action !== undefined) {
      await lockConsent(client, owner);
      await client.query(
        `INSERT INTO product_metrics_consent (owner_id, from_registration)
         SELECT $1::text, $2::boolean
         WHERE NOT EXISTS (SELECT 1 FROM account_metrics_exclusions WHERE owner_id = $1)
         ON CONFLICT DO NOTHING`, [owner, action === 'signup']
      );
    }
    const result = await client.query<Consent>(
      `SELECT consent_id AS "consentId", to_char(since, 'YYYY-MM-DD') AS since,
              CASE WHEN c.from_registration
                THEN floor(extract(epoch FROM u."createdAt") * 1000)::float8 END AS "registeredAt"
       FROM product_metrics_consent c JOIN "user" u ON u.id = c.owner_id
       WHERE c.owner_id = $1`, [owner]
    );
    const value = result.rows[0];
    if (action === 'start') {
      return { generation: value?.consentId ?? null, since: value?.since ?? null, registeredAt: value?.registeredAt ?? null };
    }
    // Read-only compatibility with older installed PWAs.
    return value ? { consentId: value.consentId, since: value.since } : noConsent;
  });
}

/** Operator-only operation. No public endpoint and no wallet mutation.
 * A new login must not immediately recreate the history just erased. */
export async function eraseUsage(pool: Pool, email: string) {
  const account = await pool.query<{ id: string }>('SELECT id FROM "user" WHERE email = $1', [email]);
  const owner = account.rows[0]?.id;
  if (!owner || email === serviceAccount) return false;
  return withTenant(pool, owner, async client => {
    await lockConsent(client, owner);
    await client.query('INSERT INTO account_metrics_exclusions (owner_id) VALUES ($1) ON CONFLICT DO NOTHING', [owner]);
    await client.query('DELETE FROM product_metrics_consent WHERE owner_id = $1', [owner]);
    return true;
  });
}

async function windowFor(client: PoolClient, owner: string, generation: string) {
  await lockConsent(client, owner);
  const result = await client.query<{ first: string; measured: string; today: string; registered: boolean }>(
    `WITH bounds AS (SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Moscow')::date AS today)
     SELECT to_char(greatest(since, today - 89), 'YYYY-MM-DD') AS first,
            to_char(greatest(measured_since, since, today - 89), 'YYYY-MM-DD') AS measured,
            to_char(today, 'YYYY-MM-DD') AS today, from_registration AS registered
     FROM product_metrics_consent CROSS JOIN bounds
     WHERE owner_id = $1 AND consent_id = $2`, [owner, generation]
  );
  if (!result.rows[0]) throw new HttpError(409, 'METRICS_CONSENT_CHANGED');
  return result.rows[0];
}

// Legacy daily uploads are used only by old clients and queues. One such
// day does not tell us how many manual entries the user created.
export function recordActivity(pool: Pool, owner: string, activity: z.infer<typeof activitySchema>) {
  return withTenant(pool, owner, async client => {
    const bounds = await windowFor(client, owner, activity.consentId);
    if (activity.days.some(day => day < bounds.first || day > bounds.today)) {
      throw new HttpError(400, 'INVALID_REQUEST');
    }
    await client.query(
      `INSERT INTO product_metrics_days (owner_id, day)
       SELECT $1, unnest($2::date[]) ON CONFLICT DO NOTHING`, [owner, activity.days]
    );
  });
}

export function recordEvents(pool: Pool, owner: string, data: z.infer<typeof eventsSchema>) {
  return withTenant(pool, owner, async client => {
    const bounds = await windowFor(client, owner, data.generation);
    if (data.events.some(event => event.day < bounds.measured || event.day > bounds.today ||
        (event.lag !== null && !bounds.registered))) {
      throw new HttpError(400, 'INVALID_REQUEST');
    }
    await client.query(
      `INSERT INTO product_metrics_events (owner_id, delivery, day, platform, kind, lag)
       SELECT $1, e.delivery, e.day, e.platform, e.kind, e.lag
       FROM jsonb_to_recordset($2::jsonb) AS e(delivery uuid, day date, platform text, kind text, lag smallint)
       ON CONFLICT DO NOTHING`, [owner, JSON.stringify(data.events)]
    );
  });
}
