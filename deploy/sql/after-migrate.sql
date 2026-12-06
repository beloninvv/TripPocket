-- Post-migration privileges for the least-privilege backup role.
-- Runs as trippocket_migrator, the owner of every application object.
\set ON_ERROR_STOP on

GRANT USAGE ON SCHEMA public TO trippocket_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO trippocket_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO trippocket_backup;

ALTER DEFAULT PRIVILEGES FOR ROLE trippocket_migrator IN SCHEMA public
  GRANT SELECT ON TABLES TO trippocket_backup;
ALTER DEFAULT PRIVILEGES FOR ROLE trippocket_migrator IN SCHEMA public
  GRANT SELECT ON SEQUENCES TO trippocket_backup;

-- The runtime role is intentionally not granted DELETE/UPDATE on append-only
-- sync history. Role attributes (NOSUPERUSER, NOBYPASSRLS, ...) are re-asserted
-- by sql/db-setup.sql on every boot as the PostgreSQL superuser, because the
-- migrator owns schema objects but must never be able to alter login roles.

SELECT 'backup grants applied' AS result;
