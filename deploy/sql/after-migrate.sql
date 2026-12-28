-- Post-migration privileges for the least-privilege backup role.
-- Runs as trippocket_migrator, the owner of every application object.
\set ON_ERROR_STOP on

BEGIN;
GRANT USAGE ON SCHEMA public TO trippocket_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO trippocket_backup;
-- Only the operator exclusion after erasure survives a restore, never activity or enrollment.
REVOKE ALL ON product_metrics_consent, product_metrics_days, product_metrics_events FROM trippocket_backup;
REVOKE ALL ON registration_policy, signup_notices FROM trippocket_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO trippocket_backup;

ALTER DEFAULT PRIVILEGES FOR ROLE trippocket_migrator IN SCHEMA public
  GRANT SELECT ON TABLES TO trippocket_backup;
ALTER DEFAULT PRIVILEGES FOR ROLE trippocket_migrator IN SCHEMA public
  GRANT SELECT ON SEQUENCES TO trippocket_backup;

-- The runtime role is intentionally not granted DELETE/UPDATE on append-only
-- sync history. Role attributes (NOSUPERUSER, NOBYPASSRLS, ...) are re-asserted
-- by sql/db-setup.sql on every boot as the PostgreSQL superuser, because the
-- migrator owns schema objects but must never be able to alter login roles.

COMMIT;
SELECT 'backup grants applied' AS result;
