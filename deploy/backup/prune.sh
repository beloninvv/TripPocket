#!/bin/bash
# Retention and integrity check. Uses the same lock as backup so prune never
# runs concurrently with a dump.
set -euo pipefail
umask 077

: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY is required}"
: "${RESTIC_PASSWORD:?RESTIC_PASSWORD is required}"
: "${RESTIC_BACKUP_HOST:=trippocket}"
: "${RESTIC_BACKUP_TAG:=trippocket-db-v1}"
: "${RESTIC_KEEP_DAILY:=7}"
: "${RESTIC_KEEP_WEEKLY:=4}"

STATE=/backup/state
mkdir -p "$STATE" /tmp/restic-cache
export RESTIC_CACHE_DIR=/tmp/restic-cache
export RESTIC_REPOSITORY
export RESTIC_PASSWORD

exec 9>"$STATE/backup.lock"
if ! flock -w 600 9; then
  echo "could not acquire backup lock within 10 minutes" >&2
  exit 75
fi

restic forget \
  --host "$RESTIC_BACKUP_HOST" \
  --tag "$RESTIC_BACKUP_TAG" \
  --path /trippocket.dump \
  --group-by host,paths \
  --keep-daily "$RESTIC_KEEP_DAILY" \
  --keep-weekly "$RESTIC_KEEP_WEEKLY" \
  --prune

# A small sampling check catches repository corruption without reading the
# whole repository every week on the small server.
restic check --read-data-subset=2%

date -u +%Y-%m-%dT%H:%M:%SZ > "$STATE/last-prune"
echo "retention and repository check completed" >&2
