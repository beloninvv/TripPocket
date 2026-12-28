#!/bin/bash
# Consistent, encrypted pg_dump stream. No plaintext dump is written to disk.
set -euo pipefail
umask 077

: "${PGHOST:?PGHOST is required}"
: "${PGDATABASE:?PGDATABASE is required}"
: "${PGUSER:?PGUSER is required}"
: "${TRIPPOCKET_BACKUP_PASSWORD:?backup database password is required}"
: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY is required}"
: "${RESTIC_PASSWORD:?RESTIC_PASSWORD is required}"
: "${RESTIC_BACKUP_HOST:=trippocket}"
: "${RESTIC_BACKUP_TAG:=trippocket-db-v1}"

STATE=/backup/state
mkdir -p "$STATE" /tmp/restic-cache
export PGPASSWORD="$TRIPPOCKET_BACKUP_PASSWORD"
export PGSSLMODE="${PGSSLMODE:-verify-full}"
export PGSSLROOTCERT="${PGSSLROOTCERT:-/run/secrets/database_ca}"
export PGAPPNAME=trippocket-backup
export RESTIC_CACHE_DIR=/tmp/restic-cache
export RESTIC_REPOSITORY
export RESTIC_PASSWORD

on_error() {
  code=$?
  date -u +%Y-%m-%dT%H:%M:%SZ > "$STATE/last-failure" || true
  echo "backup failed (exit $code); no plaintext dump was written" >&2
  exit "$code"
}
trap on_error ERR

# A single lock shared with prune prevents overlapping backup/prune jobs.
exec 9>"$STATE/backup.lock"
if ! flock -n 9; then
  echo "another backup or prune is running; skipping" >&2
  exit 75
fi

if ! restic cat config >/dev/null 2>&1; then
  echo "initializing encrypted restic repository" >&2
  restic init >/dev/null
fi

timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
echo "starting backup $timestamp" >&2

# pg_dump runs in one consistent snapshot. Data-only keeps the restore path
# tied to reviewed migrations and avoids dumping/duplicating the schema ACLs.
# schema_migrations is excluded because the restore replays migrations.
# Keep operator exclusions. Never restore enrollment tokens or usage history.
# Restore members and blocks, but never reopen signup or replay a mail queue.
# Exclude the tables entirely so the backup role never needs to lock them.
restic backup \
  --stdin-from-command \
  --stdin-filename trippocket.dump \
  --tag "$RESTIC_BACKUP_TAG" \
  --host "$RESTIC_BACKUP_HOST" \
  -- pg_dump \
  --format=custom \
  --data-only \
  --no-owner \
  --no-privileges \
  --exclude-table='public.product_metrics_*' \
  --exclude-table=public.registration_policy \
  --exclude-table=public.signup_notices \
  --exclude-table-data=public.schema_migrations \
  --compress=zstd:3 \
  "$PGDATABASE"

date -u +%Y-%m-%dT%H:%M:%SZ > "$STATE/last-success"
date -u +%s > "$STATE/last-success-epoch"
rm -f "$STATE/last-failure"
echo "backup $timestamp completed" >&2
