-- Idempotent role/database/schema contract for every boot.
-- Runs as the PostgreSQL superuser over TLS.
\set ON_ERROR_STOP on
\getenv app_password TRIPPOCKET_APP_PASSWORD
\getenv migrator_password TRIPPOCKET_MIGRATOR_PASSWORD
\getenv backup_password TRIPPOCKET_BACKUP_PASSWORD

SELECT format(
  'CREATE ROLE trippocket_migrator LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT',
  :'migrator_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'trippocket_migrator')
\gexec

SELECT format(
  'CREATE ROLE trippocket_app LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT',
  :'app_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'trippocket_app')
\gexec

SELECT format(
  'CREATE ROLE trippocket_backup LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS NOINHERIT',
  :'backup_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'trippocket_backup')
\gexec

ALTER ROLE trippocket_migrator PASSWORD :'migrator_password';
ALTER ROLE trippocket_app PASSWORD :'app_password';
ALTER ROLE trippocket_backup PASSWORD :'backup_password';

ALTER ROLE trippocket_migrator NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
ALTER ROLE trippocket_app NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
ALTER ROLE trippocket_backup NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS NOINHERIT;

ALTER DATABASE trippocket OWNER TO trippocket_migrator;
REVOKE ALL ON DATABASE trippocket FROM PUBLIC;
GRANT CONNECT ON DATABASE trippocket TO trippocket_migrator, trippocket_app, trippocket_backup;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO trippocket_migrator;
GRANT USAGE ON SCHEMA public TO trippocket_app, trippocket_backup;

ALTER ROLE trippocket_app SET statement_timeout = '10s';
ALTER ROLE trippocket_app SET idle_in_transaction_session_timeout = '15s';
ALTER ROLE trippocket_app SET lock_timeout = '5s';
ALTER ROLE trippocket_app SET search_path = public;

ALTER ROLE trippocket_migrator SET statement_timeout = '60s';
ALTER ROLE trippocket_migrator SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE trippocket_migrator SET lock_timeout = '10s';
ALTER ROLE trippocket_migrator SET search_path = public;

ALTER ROLE trippocket_backup SET statement_timeout = '0';
ALTER ROLE trippocket_backup SET idle_in_transaction_session_timeout = '0';
ALTER ROLE trippocket_backup SET lock_timeout = '10s';
ALTER ROLE trippocket_backup SET search_path = public;
