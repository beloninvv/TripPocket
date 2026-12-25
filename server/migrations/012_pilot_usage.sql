-- An operator exclusion after erasure is not an activity log. It is the only
-- analytics-related row included in new backups. The legacy name "consent"
-- now identifies an enabled generation, never a proof of affirmative consent.
CREATE TABLE account_metrics_exclusions (
  owner_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE
);
ALTER TABLE account_metrics_exclusions ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_metrics_exclusions FORCE ROW LEVEL SECURITY;
CREATE POLICY exclusion_owner ON account_metrics_exclusions TO trippocket_app
  USING (owner_id = nullif(current_setting('app.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('app.owner_id', true), ''));
CREATE POLICY exclusion_admin ON account_metrics_exclusions TO CURRENT_USER USING (true);
REVOKE ALL ON account_metrics_exclusions FROM PUBLIC, trippocket_app;
GRANT SELECT ON account_metrics_exclusions TO trippocket_app;
REVOKE DELETE ON product_metrics_consent FROM trippocket_app;

-- Existing accounts have no observable registration funnel. Never backfill
-- from the financial tables or count pre-upgrade days as observed zeroes.
ALTER TABLE product_metrics_consent
  ADD COLUMN measured_since date NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Moscow')::date,
  ADD COLUMN from_registration boolean NOT NULL DEFAULT false;
GRANT SELECT (measured_since, from_registration), INSERT (from_registration)
  ON product_metrics_consent TO trippocket_app;
DELETE FROM product_metrics_consent WHERE owner_id IN
  (SELECT id FROM "user" WHERE email = 'smoke@trippocket.test');
ALTER POLICY consent_owner ON product_metrics_consent WITH CHECK (
  owner_id = nullif(current_setting('app.owner_id', true), '')
  AND NOT EXISTS (SELECT 1 FROM public.account_metrics_exclusions o WHERE o.owner_id = product_metrics_consent.owner_id)
  AND NOT EXISTS (SELECT 1 FROM public."user" u WHERE u.id = product_metrics_consent.owner_id AND u.email = 'smoke@trippocket.test')
);

-- Existing invited accounts start today. Never synthesize old activity
-- from wallet contents. A restored database starts empty before data load.
INSERT INTO product_metrics_consent (owner_id)
SELECT u.id FROM "user" u JOIN allowed_emails a ON a.email = u.email
WHERE u.email <> 'smoke@trippocket.test' ON CONFLICT DO NOTHING;

-- One random delivery key per action. No session/device key, exact action
-- time, route parameters or wallet identifiers. Lag is a five-way bucket
-- relative to initial registration, only for manual financial entries.
CREATE TABLE product_metrics_events (
  owner_id text NOT NULL REFERENCES product_metrics_consent(owner_id) ON DELETE CASCADE,
  delivery uuid NOT NULL,
  day date NOT NULL,
  platform text NOT NULL CHECK (platform IN ('ios', 'android', 'other')),
  kind text NOT NULL CHECK (kind IN (
    'tab_add','tab_journal','tab_overview','tab_trips','tab_funds','profile',
    'income','expense','trip_expense','fund_expense','fund_other','fund_deposit','fund_return',
    'create_fund','create_trip'
  )),
  lag smallint CHECK (lag IS NULL OR lag BETWEEN 0 AND 4 AND kind IN ('income','expense','trip_expense','fund_expense')),
  PRIMARY KEY (owner_id, delivery)
);
CREATE INDEX product_metrics_events_expiry ON product_metrics_events(day);
ALTER TABLE product_metrics_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_metrics_events FORCE ROW LEVEL SECURITY;
CREATE POLICY event_owner ON product_metrics_events FOR INSERT TO trippocket_app
  WITH CHECK (
    owner_id = nullif(current_setting('app.owner_id', true), '')
    AND day BETWEEN (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Moscow')::date - 89
                AND (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Moscow')::date
    AND EXISTS (SELECT 1 FROM public.product_metrics_consent c
                WHERE c.owner_id = product_metrics_events.owner_id AND c.measured_since <= day
                  AND (lag IS NULL OR c.from_registration))
  );
CREATE POLICY event_admin ON product_metrics_events TO CURRENT_USER USING (true);
REVOKE ALL ON product_metrics_events FROM PUBLIC, trippocket_app;
GRANT INSERT ON product_metrics_events TO trippocket_app;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'trippocket_backup') THEN
    REVOKE ALL ON product_metrics_events FROM trippocket_backup;
  END IF;
END
$$;

-- An AFTER INSERT trigger runs only for new delivery keys, never for a
-- replay. Even a replay with a different day cannot manufacture another DAU.
CREATE FUNCTION trippocket_mark_manual_day() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO public.product_metrics_days(owner_id, day) VALUES (NEW.owner_id, NEW.day)
    ON CONFLICT DO NOTHING;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION trippocket_mark_manual_day() FROM PUBLIC, trippocket_app;
CREATE TRIGGER mark_manual_day AFTER INSERT ON product_metrics_events
  FOR EACH ROW WHEN (NEW.kind IN ('income','expense','trip_expense','fund_expense'))
  EXECUTE FUNCTION trippocket_mark_manual_day();

-- Do not join days and events before aggregating. Otherwise one manual
-- entry can be counted once per day in an account's history.
CREATE FUNCTION trippocket_pilot_report()
RETURNS TABLE (days text[], previously_active boolean, measured_since text,
               registration text, matured boolean, events json)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public AS $$
  WITH bounds AS (
    SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Moscow')::date AS today
  )
  SELECT coalesce(d.days, ARRAY[]::text[]), c.previously_active OR coalesce(d.older, false),
         to_char(greatest(c.measured_since, b.today - 89), 'YYYY-MM-DD'),
         CASE WHEN c.from_registration AND (u."createdAt" AT TIME ZONE 'Europe/Moscow')::date >= b.today - 89
              THEN to_char(u."createdAt" AT TIME ZONE 'Europe/Moscow', 'YYYY-MM-DD') END,
         c.from_registration AND u."createdAt" + interval '168 hours' <= CURRENT_TIMESTAMP,
         coalesce(e.events, '[]'::json)
  FROM public.product_metrics_consent c
  JOIN public."user" u ON u.id = c.owner_id
  CROSS JOIN bounds b
  LEFT JOIN LATERAL (
    SELECT array_agg(to_char(day, 'YYYY-MM-DD') ORDER BY day)
             FILTER (WHERE day BETWEEN b.today - 89 AND b.today) AS days,
           bool_or(day < b.today - 89) AS older
    FROM public.product_metrics_days WHERE owner_id = c.owner_id
  ) d ON true
  LEFT JOIN LATERAL (
    SELECT json_agg(g) AS events FROM (
      SELECT to_char(day, 'YYYY-MM-DD') AS day, platform, kind, min(lag) AS lag, count(*)::int AS n
      FROM public.product_metrics_events
      WHERE owner_id = c.owner_id AND day BETWEEN b.today - 89 AND b.today
      GROUP BY day, platform, kind
    ) g
  ) e ON true
  WHERE u.email <> 'smoke@trippocket.test'
    AND NOT EXISTS (SELECT 1 FROM public.account_metrics_exclusions o WHERE o.owner_id = c.owner_id)
$$;
REVOKE ALL ON FUNCTION trippocket_pilot_report() FROM PUBLIC, trippocket_app;

CREATE FUNCTION trippocket_prune_events(p_batch_limit integer DEFAULT 5000)
RETURNS bigint LANGUAGE sql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
  WITH expired AS (
    SELECT owner_id, delivery FROM public.product_metrics_events
    WHERE day < (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Moscow')::date - 89
    ORDER BY day LIMIT greatest(1, least(coalesce(p_batch_limit, 5000), 100000))
    FOR UPDATE SKIP LOCKED
  ), removed AS (
    DELETE FROM public.product_metrics_events e USING expired x
    WHERE e.owner_id = x.owner_id AND e.delivery = x.delivery RETURNING 1
  ) SELECT count(*) FROM removed
$$;
REVOKE ALL ON FUNCTION trippocket_prune_events(integer) FROM PUBLIC, trippocket_app;
