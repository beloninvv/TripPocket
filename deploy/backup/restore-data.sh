#!/bin/bash
# Restore encrypted data into an already migrated, empty target database.
# scripts/restore-from-backup.sh enforces the target and confirmation guards
# before this script is allowed to run.
set -euo pipefail
umask 077

: "${RESTORE_TARGET_DATABASE:?RESTORE_TARGET_DATABASE is required}"
: "${RESTORE_CONFIRM:?RESTORE_CONFIRM is required}"
: "${POSTGRES_ADMIN_PASSWORD:?admin database password is required}"
: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY is required}"
: "${RESTIC_PASSWORD:?RESTIC_PASSWORD is required}"
: "${RESTIC_BACKUP_HOST:=trippocket}"
: "${RESTIC_BACKUP_TAG:=trippocket-db-v1}"

expected="RESTORE_${RESTORE_TARGET_DATABASE}"
if [ "$RESTORE_CONFIRM" != "$expected" ]; then
  echo "confirmation mismatch: expected RESTORE_<target database>" >&2
  exit 2
fi

case "$RESTORE_TARGET_DATABASE" in
  trippocket_restore_*) ;;
  trippocket)
    if [ "${RESTORE_ALLOW_PRODUCTION:-}" != "YES_I_HAVE_A_VERIFIED_BACKUP" ]; then
      echo "refusing to restore into the live trippocket database without RESTORE_ALLOW_PRODUCTION=YES_I_HAVE_A_VERIFIED_BACKUP" >&2
      exit 2
    fi
    ;;
  *)
    echo "refusing target '$RESTORE_TARGET_DATABASE': use a trippocket_restore_* disposable database or explicit trippocket" >&2
    exit 2
    ;;
esac

export PGPASSWORD="$POSTGRES_ADMIN_PASSWORD"
export PGHOST="${PGHOST:-postgres}"
export PGPORT="${PGPORT:-5432}"
export PGDATABASE="$RESTORE_TARGET_DATABASE"
export PGSSLMODE="${PGSSLMODE:-verify-full}"
export PGSSLROOTCERT="${PGSSLROOTCERT:-/run/secrets/database_ca}"
export PGAPPNAME=trippocket-restore
export RESTIC_CACHE_DIR=/tmp/restic-cache
export RESTIC_REPOSITORY
export RESTIC_PASSWORD

# Require migrations first and refuse a target that already has account data.
migrations="$(psql -tAc "SELECT count(*) FROM schema_migrations")"
if [ "$migrations" -ne 12 ]; then
  echo "target has $migrations migrations, expected 12; run restore-migrate first" >&2
  exit 3
fi
existing_users="$(psql -tAc 'SELECT count(*) FROM "user"')"
if [ "$existing_users" -ne 0 ] && [ "${RESTORE_ALLOW_NONEMPTY:-}" != "YES_I_HAVE_A_VERIFIED_BACKUP" ]; then
  echo "target already contains $existing_users user rows; refusing to merge" >&2
  exit 3
fi

snapshot="${RESTORE_SNAPSHOT:-latest}"
dump_path="/trippocket.dump"
# restic rejects an explicit ID together with host, tag or path filters.
# Resolve the ID within our filtered list, including older snapshots by request.
limit=()
if [[ "$snapshot" == latest ]]; then
  limit=(--latest 1)
elif [[ ! "$snapshot" =~ ^[0-9a-f]{8,64}$ ]]; then
  echo 'expected latest or a snapshot ID of 8 to 64 lowercase hex characters' >&2
  exit 2
fi
snapshot_id="$(restic snapshots --host "$RESTIC_BACKUP_HOST" \
  --tag "$RESTIC_BACKUP_TAG" --path "$dump_path" "${limit[@]}" --json \
  | jq -er --arg selector "$snapshot" '
      map(select($selector == "latest" or (.id | startswith($selector))))
      | if length == 1 then .[0].id else error("No unique matching backup") end')"

echo "restoring snapshot $snapshot_id ($dump_path) into $RESTORE_TARGET_DATABASE" >&2
# restic dump fails closed if the snapshot does not contain the expected file.
# The stream is decrypted in memory and piped into pg_restore. No plaintext
# dump file is created on the host or a mounted volume.
restic dump "$snapshot_id" "$dump_path" \
  | pg_restore \
      --data-only \
      --no-owner \
      --no-privileges \
      --exit-on-error \
      --single-transaction \
      --dbname "$PGDATABASE"

echo "restore data load completed" >&2
