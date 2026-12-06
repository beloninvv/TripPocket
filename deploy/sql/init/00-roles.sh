#!/bin/sh
# First-boot role and database bootstrap for the production-like stack.
# This runs exactly once, from the PostgreSQL image entrypoint, before the
# final server starts. db-setup.sql is idempotent and repeats the same role
# contract on every boot for existing volumes.
set -eu

: "${TRIPPOCKET_MIGRATOR_PASSWORD_FILE:?TRIPPOCKET_MIGRATOR_PASSWORD_FILE is required}"
: "${TRIPPOCKET_APP_PASSWORD_FILE:?TRIPPOCKET_APP_PASSWORD_FILE is required}"
: "${TRIPPOCKET_BACKUP_PASSWORD_FILE:?TRIPPOCKET_BACKUP_PASSWORD_FILE is required}"

MIGRATOR_PASSWORD="$(cat "$TRIPPOCKET_MIGRATOR_PASSWORD_FILE")"
APP_PASSWORD="$(cat "$TRIPPOCKET_APP_PASSWORD_FILE")"
BACKUP_PASSWORD="$(cat "$TRIPPOCKET_BACKUP_PASSWORD_FILE")"

psql \
  -v ON_ERROR_STOP=1 \
  -v migrator_password="$MIGRATOR_PASSWORD" \
  -v app_password="$APP_PASSWORD" \
  -v backup_password="$BACKUP_PASSWORD" \
  --username "$POSTGRES_USER" \
  --dbname postgres <<'EOSQL'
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

ALTER DATABASE trippocket OWNER TO trippocket_migrator;
REVOKE ALL ON DATABASE trippocket FROM PUBLIC;
GRANT CONNECT ON DATABASE trippocket TO trippocket_migrator, trippocket_app, trippocket_backup;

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
EOSQL

psql \
  -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname trippocket <<'EOSQL'
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO trippocket_migrator;
GRANT USAGE ON SCHEMA public TO trippocket_app, trippocket_backup;
EOSQL
