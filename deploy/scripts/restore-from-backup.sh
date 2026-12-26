#!/bin/sh
# Restore an encrypted restic snapshot into a NEW empty database.
#
# Safety:
#   * default target family is trippocket_restore_*; the live "trippocket"
#     database additionally requires RESTORE_ALLOW_PRODUCTION=YES_I_HAVE_A_VERIFIED_BACKUP;
#   * the target must be explicitly confirmed with RESTORE_CONFIRM=RESTORE_<target>;
#   * an existing target with tables is refused (no merge, no overwrite);
#   * the restored data is piped from restic into pg_restore, never left as a
#     plaintext dump on a host volume.
#
# Usage:
#   RESTORE_TARGET_DATABASE=trippocket_restore_20261204 \
#   RESTORE_CONFIRM=RESTORE_trippocket_restore_20261204 \
#     deploy/scripts/restore-from-backup.sh [--snapshot latest|ID] [--start-api]
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
DEPLOY_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
cd "$DEPLOY_DIR"

# Operator defaults. Tests override these to reuse the exact same restore path
# against a disposable project without touching deploy/.env.
COMPOSE_ENV_FILE="${COMPOSE_ENV_FILE:-compose.env}"
COMPOSE_FILE="${COMPOSE_FILE:-compose.yaml}"

dc() {
  if [ -n "${COMPOSE_EXTRA_FILE:-}" ]; then
    docker compose --env-file "$COMPOSE_ENV_FILE" -f "$COMPOSE_FILE" \
      -f "$COMPOSE_EXTRA_FILE" "$@"
  else
    docker compose --env-file "$COMPOSE_ENV_FILE" -f "$COMPOSE_FILE" "$@"
  fi
}

TARGET="${RESTORE_TARGET_DATABASE:-}"
CONFIRM="${RESTORE_CONFIRM:-}"
SNAPSHOT="${RESTORE_SNAPSHOT:-latest}"
START_API=0

while [ $# -gt 0 ]; do
  case "$1" in
    --snapshot) SNAPSHOT="${2:?--snapshot needs a value}"; shift 2 ;;
    --start-api) START_API=1; shift ;;
    --target) TARGET="${2:?--target needs a value}"; shift 2 ;;
    --confirm) CONFIRM="${2:?--confirm needs a value}"; shift 2 ;;
    * ) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

# Fail before creating a database or running migrations for an invalid selector.
if [ "$SNAPSHOT" != latest ]; then
  case "$SNAPSHOT" in
    *[!0-9a-f]*) echo "invalid snapshot ID" >&2; exit 2 ;;
  esac
  if [ "${#SNAPSHOT}" -lt 8 ] || [ "${#SNAPSHOT}" -gt 64 ]; then
    echo "snapshot ID must have 8 to 64 lowercase hex characters" >&2; exit 2
  fi
fi

if [ -z "$TARGET" ]; then
  echo "RESTORE_TARGET_DATABASE or --target is required" >&2
  exit 2
fi
if [ "$CONFIRM" != "RESTORE_$TARGET" ]; then
  echo "RESTORE_CONFIRM must equal RESTORE_$TARGET" >&2
  exit 2
fi

# Keep psql, Compose and the API on the same plain database identifier.
case "$TARGET" in
  *[!a-z0-9_]*|trippocket_restore_) echo "invalid database name" >&2; exit 2 ;;
esac
[ "${#TARGET}" -le 63 ] || { echo "database name too long" >&2; exit 2; }
case "$TARGET" in
  trippocket_restore_* ) ;;
  trippocket )
    if [ "${RESTORE_ALLOW_PRODUCTION:-}" != "YES_I_HAVE_A_VERIFIED_BACKUP" ]; then
      echo "refusing live target trippocket: set RESTORE_ALLOW_PRODUCTION=YES_I_HAVE_A_VERIFIED_BACKUP only after verifying the backup" >&2
      exit 2
    fi
    ;;
  * )
    echo "refusing target '$TARGET': use trippocket_restore_* or the explicit live trippocket with the production guard" >&2
    exit 2
    ;;
esac

# Create the database if it does not exist, then assert it has no tables.
dc exec -T postgres psql -v ON_ERROR_STOP=1 \
  -U postgres -d postgres -v target="$TARGET" <<'EOSQL'
SELECT format('CREATE DATABASE %I OWNER trippocket_migrator', :'target')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'target')
\gexec
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', :'target')
\gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO trippocket_migrator, trippocket_app, trippocket_backup', :'target')
\gexec
EOSQL

tables="$(dc exec -T postgres psql -U postgres -d "$TARGET" -tAc \
  "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p')")"
tables="$(printf '%s' "$tables" | tr -d '[:space:]')"
if [ "$tables" -ne 0 ]; then
  echo "refusing restore: target '$TARGET' already contains $tables table(s); use a new database name" >&2
  exit 3
fi

echo "step 1/4: applying reviewed migrations to $TARGET" >&2
RESTORE_TARGET_DATABASE="$TARGET" dc --profile restore \
  run --rm restore-migrate

echo "step 2/4: streaming encrypted snapshot into $TARGET" >&2
RESTORE_TARGET_DATABASE="$TARGET" RESTORE_CONFIRM="$CONFIRM" RESTORE_SNAPSHOT="$SNAPSHOT" \
  RESTORE_ALLOW_PRODUCTION="${RESTORE_ALLOW_PRODUCTION:-}" \
  dc --profile restore run --rm restore-data

echo "step 3/4: applying backup-role grants" >&2
dc run --rm --no-deps -e PGDATABASE="$TARGET" backup-grants

echo "step 4/4: verifying ownership, FORCE RLS and grants" >&2
RESTORE_TARGET_DATABASE="$TARGET" dc --profile restore \
  run --rm restore-verify

# A healthy HTTP process does not prove that historical entries are readable.
# Apply the key mount only to the API jobs, preserving the LAN/test override.
protected="$(dc exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d "$TARGET" -tAc \
  'SELECT EXISTS (SELECT FROM sync_protection)')"
COMPOSE_EXTRA_FILE="${COMPOSE_EXTRA_FILE:-}"
restore_api() {
  if [ "$protected" = t ] && [ "${COMPOSE_EXTRA_FILE##*/}" != compose.protected.yaml ]; then
    dc -f "$DEPLOY_DIR/compose.protected.yaml" --profile restore run "$@"
  else
    dc --profile restore run "$@"
  fi
}
case "$protected" in
  t)
    : "${TRIPPOCKET_KEY_PATH:?Protected snapshot requires a separate wrapping key file}"
    RESTORE_TARGET_DATABASE="$TARGET" restore_api --rm --no-deps --entrypoint node \
      restore-api dist/cli/verify-sync.js
    ;;
  f)
    if [ -n "${TRIPPOCKET_KEY_PATH:-}" ]; then
      echo "expected protected data but the snapshot is in legacy format" >&2
      exit 4
    fi
    ;;
  *) echo "could not determine storage mode" >&2; exit 4 ;;
esac

if [ "$START_API" -eq 1 ]; then
  container="${COMPOSE_PROJECT_NAME:-trippocket}-restore-api"
  echo "starting a temporary API against $TARGET" >&2
  RESTORE_TARGET_DATABASE="$TARGET" restore_api -d --no-deps --name "$container" restore-api

  ok=0
  i=0
  while [ "$i" -lt 40 ]; do
    if docker exec "$container" node -e \
      "fetch('http://127.0.0.1:8787/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" \
      >/dev/null 2>&1; then
      ok=1
      break
    fi
    i=$((i + 1))
    sleep 1
  done
  docker rm -f "$container" >/dev/null 2>&1 || true
  if [ "$ok" -ne 1 ]; then
    echo "restored API did not become ready" >&2
    exit 4
  fi
  echo "restored API readiness: ok" >&2
fi

echo "restore complete: $TARGET" >&2
echo "next: point runtime DATABASE_URL at the restored database only after retiring the old target" >&2
