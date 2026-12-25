-- Optional pilot metrics stay outside the wallet, sync history and its backups.
-- Revocation deletes the entire consent generation, including all activity.
CREATE TABLE product_metrics_consent (
  owner_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  consent_id uuid NOT NULL DEFAULT gen_random_uuid(),
  since date NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Moscow')::date,
  previously_active boolean NOT NULL DEFAULT false
);

CREATE TABLE product_metrics_days (
  owner_id text NOT NULL REFERENCES product_metrics_consent(owner_id) ON DELETE CASCADE,
  day date NOT NULL,
  PRIMARY KEY (owner_id, day)
);
CREATE INDEX product_metrics_expiry ON product_metrics_days(day);

ALTER TABLE product_metrics_consent ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_metrics_consent FORCE ROW LEVEL SECURITY;
ALTER TABLE product_metrics_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_metrics_days FORCE ROW LEVEL SECURITY;

CREATE POLICY consent_owner ON product_metrics_consent FOR ALL TO trippocket_app
  USING (owner_id = nullif(current_setting('app.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('app.owner_id', true), ''));

CREATE POLICY activity_owner ON product_metrics_days FOR INSERT TO trippocket_app
  WITH CHECK (
    owner_id = nullif(current_setting('app.owner_id', true), '')
    AND day BETWEEN (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Moscow')::date - 89
                AND (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Moscow')::date
    AND EXISTS (
      SELECT 1 FROM public.product_metrics_consent c
      WHERE c.owner_id = product_metrics_days.owner_id AND c.since <= day
    )
  );

-- Resolve CURRENT_USER at migration time. Only the migration role may read
-- across tenants, maintain retention or invoke either administrative function.
CREATE POLICY consent_admin ON product_metrics_consent TO CURRENT_USER USING (true);
CREATE POLICY activity_admin ON product_metrics_days TO CURRENT_USER USING (true);

REVOKE ALL ON product_metrics_consent, product_metrics_days FROM PUBLIC, trippocket_app;
-- Existing installations may have a blanket default SELECT grant for the
-- backup role. A fresh development database need not have this role at all.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'trippocket_backup') THEN
    REVOKE ALL ON product_metrics_consent, product_metrics_days FROM trippocket_backup;
  END IF;
END
$$;
GRANT SELECT (owner_id, consent_id, since), INSERT (owner_id), DELETE
  ON product_metrics_consent TO trippocket_app;
GRANT INSERT ON product_metrics_days TO trippocket_app;

-- A delayed maintenance run must never extend the reporting window. Preserve
-- the older-cohort distinction without exposing even a single older date.
CREATE FUNCTION trippocket_metrics_report()
RETURNS TABLE (days text[], previously_active boolean)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
  WITH bounds AS (
    SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Moscow')::date AS today
  )
  SELECT coalesce(
           array_agg(to_char(d.day, 'YYYY-MM-DD') ORDER BY d.day)
             FILTER (WHERE d.day BETWEEN b.today - 89 AND b.today),
           ARRAY[]::text[]
         ),
         c.previously_active OR coalesce(bool_or(d.day < b.today - 89), false)
  FROM public.product_metrics_consent c
  CROSS JOIN bounds b
  LEFT JOIN public.product_metrics_days d ON d.owner_id = c.owner_id
  GROUP BY c.owner_id, c.previously_active
$$;
REVOKE ALL ON FUNCTION trippocket_metrics_report() FROM PUBLIC, trippocket_app;

-- Lock the parent first so a concurrent revoke/re-enable cannot inherit a
-- previous generation's flag. Removal and the single retained bit are atomic.
CREATE FUNCTION trippocket_prune_metrics(p_batch_limit integer DEFAULT 5000)
RETURNS bigint
LANGUAGE sql SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
  WITH expired AS (
    SELECT d.owner_id, d.day
    FROM public.product_metrics_days d
    JOIN public.product_metrics_consent c USING (owner_id)
    WHERE d.day < (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Moscow')::date - 89
    ORDER BY d.day, d.owner_id
    LIMIT greatest(1, least(coalesce(p_batch_limit, 5000), 100000))
    FOR UPDATE OF c SKIP LOCKED
  ), removed AS (
    DELETE FROM public.product_metrics_days d USING expired e
    WHERE d.owner_id = e.owner_id AND d.day = e.day
    RETURNING d.owner_id
  ), marked AS (
    UPDATE public.product_metrics_consent
    SET previously_active = true
    WHERE NOT previously_active AND owner_id IN (SELECT owner_id FROM removed)
  )
  SELECT count(*) FROM removed
$$;
REVOKE ALL ON FUNCTION trippocket_prune_metrics(integer) FROM PUBLIC, trippocket_app;
