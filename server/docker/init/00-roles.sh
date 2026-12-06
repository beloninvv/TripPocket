#!/bin/sh
set -eu

: "${TRIPPOCKET_MIGRATOR_PASSWORD:?TRIPPOCKET_MIGRATOR_PASSWORD is required}"
: "${TRIPPOCKET_APP_PASSWORD:?TRIPPOCKET_APP_PASSWORD is required}"

psql \
  -v ON_ERROR_STOP=1 \
  -v migrator_password="$TRIPPOCKET_MIGRATOR_PASSWORD" \
  -v app_password="$TRIPPOCKET_APP_PASSWORD" \
  --username "$POSTGRES_USER" \
  --dbname postgres <<'EOSQL'
SELECT format(
  'CREATE ROLE trippocket_migrator LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS',
  :'migrator_password'
)
\gexec

SELECT format(
  'CREATE ROLE trippocket_app LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT',
  :'app_password'
)
\gexec

CREATE DATABASE trippocket OWNER trippocket_migrator;
REVOKE ALL ON DATABASE trippocket FROM PUBLIC;
GRANT CONNECT ON DATABASE trippocket TO trippocket_migrator, trippocket_app;

-- Disposable database for integration tests. The test suite refuses to run
-- against anything whose name is not explicitly a test database.
CREATE DATABASE trippocket_test OWNER trippocket_migrator;
REVOKE ALL ON DATABASE trippocket_test FROM PUBLIC;
GRANT CONNECT ON DATABASE trippocket_test TO trippocket_migrator, trippocket_app;
EOSQL

psql \
  -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname trippocket <<'EOSQL'
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO trippocket_app;

ALTER ROLE trippocket_app SET statement_timeout = '10s';
ALTER ROLE trippocket_app SET idle_in_transaction_session_timeout = '15s';
ALTER ROLE trippocket_app SET lock_timeout = '5s';
ALTER ROLE trippocket_app SET search_path = public;
EOSQL

psql \
  -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname trippocket_test <<'EOSQL'
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO trippocket_app;
EOSQL
