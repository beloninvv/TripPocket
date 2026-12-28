-- Read-only restore verification. Runs as the PostgreSQL superuser against the
-- target database. It fails closed on a missing migration, a table owner that
-- is not the migrator, a runtime role escape hatch, missing FORCE RLS, or a
-- grant that would let the runtime tamper with append-only sync history.
\set ON_ERROR_STOP on

\echo '== schema/migrations =='
DO $$
DECLARE
  expected text[] := ARRAY[
    '001_auth.sql', '002_security.sql', '003_business.sql',
    '004_runtime_grants.sql', '005_retention.sql', '006_sync.sql', '007_sync_protection.sql', '008_fund_entry_personal.sql',
    '009_transaction_payment_method.sql', '010_fund_archive.sql', '011_product_metrics.sql', '012_pilot_usage.sql', '013_registration.sql'
  ];
  missing text[];
BEGIN
  SELECT array_agg(v) INTO missing
  FROM unnest(expected) AS v
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations sm WHERE sm.version = v);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'missing migrations after restore: %', missing;
  END IF;
END
$$;

DO $$
DECLARE
  bad text[];
BEGIN
  SELECT array_agg(c.relname) INTO bad
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_roles r ON r.oid = c.relowner
  WHERE n.nspname = 'public'
    AND c.relkind = 'r'
    AND coalesce(r.rolname, '') <> 'trippocket_migrator';
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'application tables not owned by trippocket_migrator: %', bad;
  END IF;
END
$$;

\echo '== tenant FORCE RLS =='
DO $$
DECLARE
  expected text[] := ARRAY[
    'spheres','categories','trips','transactions','templates','rates',
    'funds','fund_entries','settings','sync_state','sync_records',
    'sync_journal','sync_operations','sync_owner_keys','sync_edges',
    'product_metrics_consent','product_metrics_days', 'product_metrics_events', 'account_metrics_exclusions'
  ];
  bad text[];
BEGIN
  SELECT array_agg(t) INTO bad
  FROM unnest(expected) AS t
  LEFT JOIN pg_class c ON c.relname = t AND c.relnamespace = 'public'::regnamespace
  WHERE c.oid IS NULL OR NOT c.relrowsecurity OR NOT c.relforcerowsecurity;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'missing or not-forced tenant RLS: %', bad;
  END IF;
END
$$;

\echo '== runtime and backup role boundaries =='
DO $$
DECLARE
  app pg_roles%ROWTYPE;
  backup pg_roles%ROWTYPE;
BEGIN
  SELECT * INTO app FROM pg_roles WHERE rolname = 'trippocket_app';
  SELECT * INTO backup FROM pg_roles WHERE rolname = 'trippocket_backup';
  IF app.rolname IS NULL OR backup.rolname IS NULL THEN
    RAISE EXCEPTION 'restore target is missing trippocket_app or trippocket_backup';
  END IF;
  IF app.rolsuper OR app.rolbypassrls OR app.rolcreatedb OR app.rolcreaterole THEN
    RAISE EXCEPTION 'trippocket_app has elevated role attributes';
  END IF;
  IF NOT backup.rolbypassrls OR backup.rolsuper OR backup.rolcreatedb OR backup.rolcreaterole THEN
    RAISE EXCEPTION 'trippocket_backup must be read-only, non-superuser and BYPASSRLS';
  END IF;
  IF has_schema_privilege('trippocket_app', 'public', 'CREATE') THEN
    RAISE EXCEPTION 'trippocket_app can create objects in public';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_roles r ON r.oid = c.relowner
    WHERE c.relnamespace = 'public'::regnamespace
      AND c.relkind = 'r'
      AND r.rolname = 'trippocket_app'
  ) THEN
    RAISE EXCEPTION 'trippocket_app owns application tables';
  END IF;
END
$$;

\echo '== least-privilege grants =='
DO $$
BEGIN
  IF NOT has_table_privilege('trippocket_app', 'spheres', 'SELECT,INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'trippocket_app lacks business-table DML';
  END IF;
  IF has_table_privilege('trippocket_app', 'sync_protection', 'INSERT,UPDATE,DELETE')
      OR has_table_privilege('trippocket_app', 'sync_owner_keys', 'UPDATE,DELETE') THEN
    RAISE EXCEPTION 'runtime may alter storage mode or replace keys';
  END IF;
  IF NOT has_table_privilege('trippocket_app', 'sync_state', 'SELECT,INSERT,UPDATE') THEN
    RAISE EXCEPTION 'trippocket_app lacks sync_state DML';
  END IF;
  IF has_table_privilege('trippocket_app', 'sync_journal', 'DELETE') THEN
    RAISE EXCEPTION 'trippocket_app can delete sync_journal';
  END IF;
  IF has_table_privilege('trippocket_app', 'sync_operations', 'DELETE') THEN
    RAISE EXCEPTION 'trippocket_app can delete sync_operations';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['registration_policy', 'blocked_emails', 'signup_notices']) t
             WHERE has_table_privilege('trippocket_app', t, 'SELECT,INSERT,UPDATE,DELETE'))
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.session'::regclass
                    AND tgname = 'signup_after_verified_session' AND tgenabled = 'O') THEN
    RAISE EXCEPTION 'registration protections missing';
  END IF;
  IF has_table_privilege('trippocket_app', 'allowed_emails', 'SELECT') THEN
    RAISE EXCEPTION 'trippocket_app can read allowed_emails';
  END IF;
  IF has_table_privilege('trippocket_backup', 'registration_policy', 'SELECT')
      OR has_table_privilege('trippocket_backup', 'signup_notices', 'SELECT')
      OR NOT has_table_privilege('trippocket_backup', 'blocked_emails', 'SELECT')
      OR EXISTS (SELECT FROM registration_policy WHERE enabled)
      OR EXISTS (SELECT FROM signup_notices WHERE state IN ('pending','sending')) THEN
    RAISE EXCEPTION 'restored signup policy, mail queue or backup privileges are unsafe';
  END IF;
  IF has_table_privilege('trippocket_backup', 'product_metrics_consent', 'SELECT')
      OR has_table_privilege('trippocket_backup', 'product_metrics_days', 'SELECT')
      OR has_table_privilege('trippocket_backup', 'product_metrics_events', 'SELECT')
      OR NOT has_table_privilege('trippocket_backup', 'account_metrics_exclusions', 'SELECT')
      OR has_function_privilege('trippocket_app', 'trippocket_pilot_report()', 'EXECUTE')
      OR has_function_privilege('trippocket_backup', 'trippocket_pilot_report()', 'EXECUTE')
      OR has_function_privilege('trippocket_app', 'trippocket_metrics_report()', 'EXECUTE')
      OR has_function_privilege('trippocket_backup', 'trippocket_metrics_report()', 'EXECUTE') THEN
    RAISE EXCEPTION 'metrics are accessible outside their intended roles';
  END IF;
  IF NOT has_table_privilege('trippocket_backup', 'spheres', 'SELECT') THEN
    RAISE EXCEPTION 'trippocket_backup cannot read business tables';
  END IF;
  IF has_table_privilege('trippocket_backup', 'spheres', 'INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'trippocket_backup has write privileges';
  END IF;
END
$$;

\echo '== protected sync consistency =='
DO $$
BEGIN
  IF EXISTS (SELECT FROM sync_protection) THEN
    IF EXISTS (SELECT FROM sync_state s LEFT JOIN sync_owner_keys k USING (owner_id)
               WHERE k.owner_id IS NULL)
        OR EXISTS (SELECT FROM sync_records WHERE NOT deleted AND jsonb_typeof(data) <> 'string')
        OR EXISTS (SELECT FROM sync_journal WHERE kind = 'put' AND jsonb_typeof(data) <> 'string')
        OR EXISTS (SELECT FROM spheres UNION ALL SELECT FROM categories UNION ALL SELECT FROM trips
          UNION ALL SELECT FROM transactions UNION ALL SELECT FROM templates UNION ALL SELECT FROM rates
          UNION ALL SELECT FROM funds UNION ALL SELECT FROM fund_entries UNION ALL SELECT FROM settings)
    THEN RAISE EXCEPTION 'inconsistent protected sync restore';
    END IF;
  ELSIF EXISTS (SELECT FROM sync_records WHERE jsonb_typeof(data) = 'string')
     OR EXISTS (SELECT FROM sync_journal WHERE jsonb_typeof(data) = 'string') THEN
    RAISE EXCEPTION 'protected records without storage marker';
  END IF;
END
$$;

\echo '== restored row counts =='
SELECT 'user' AS table_name, count(*)::text AS rows FROM "user"
UNION ALL SELECT 'session', count(*)::text FROM "session"
UNION ALL SELECT 'account', count(*)::text FROM account
UNION ALL SELECT 'verification', count(*)::text FROM verification
UNION ALL SELECT 'rateLimit', count(*)::text FROM "rateLimit"
UNION ALL SELECT 'allowed_emails', count(*)::text FROM allowed_emails
UNION ALL SELECT 'otp_send_events', count(*)::text FROM otp_send_events
UNION ALL SELECT 'otp_verify_events', count(*)::text FROM otp_verify_events
UNION ALL SELECT 'spheres', count(*)::text FROM spheres
UNION ALL SELECT 'categories', count(*)::text FROM categories
UNION ALL SELECT 'trips', count(*)::text FROM trips
UNION ALL SELECT 'transactions', count(*)::text FROM transactions
UNION ALL SELECT 'templates', count(*)::text FROM templates
UNION ALL SELECT 'rates', count(*)::text FROM rates
UNION ALL SELECT 'funds', count(*)::text FROM funds
UNION ALL SELECT 'fund_entries', count(*)::text FROM fund_entries
UNION ALL SELECT 'settings', count(*)::text FROM settings
UNION ALL SELECT 'sync_state', count(*)::text FROM sync_state
UNION ALL SELECT 'sync_records', count(*)::text FROM sync_records
UNION ALL SELECT 'sync_journal', count(*)::text FROM sync_journal
UNION ALL SELECT 'sync_operations', count(*)::text FROM sync_operations
ORDER BY table_name;

\echo 'restore verification ok'
