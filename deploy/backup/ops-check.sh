#!/bin/bash
# Lightweight operator checks. No paid service or external dependency.
set -euo pipefail

: "${PGHOST:?PGHOST is required}"
: "${PGDATABASE:?PGDATABASE is required}"
: "${PGUSER:?PGUSER is required}"
: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY is required}"
: "${RESTIC_PASSWORD:?RESTIC_PASSWORD is required}"
: "${RESTIC_BACKUP_HOST:=trippocket}"
: "${RESTIC_BACKUP_TAG:=trippocket-db-v1}"

export PGPASSWORD="${TRIPPOCKET_BACKUP_PASSWORD:-}"
export PGSSLMODE="${PGSSLMODE:-verify-full}"
export PGSSLROOTCERT="${PGSSLROOTCERT:-/run/secrets/database_ca}"
export RESTIC_CACHE_DIR=/tmp/restic-cache
export RESTIC_REPOSITORY
export RESTIC_PASSWORD

fail=0

if psql -tAc 'SELECT 1' >/dev/null 2>&1; then
  echo "database: ok"
  db_size="$(psql -tAc "SELECT pg_size_pretty(pg_database_size(current_database()))" | tr -d '[:space:]')"
  echo "database size: $db_size"
else
  echo "database: FAILED" >&2
  fail=1
fi

now="$(date -u +%s)"
if snapshot_time="$(restic snapshots --host "$RESTIC_BACKUP_HOST" \
  --tag "$RESTIC_BACKUP_TAG" --path /trippocket.dump --latest 1 --json \
  | jq -er 'if length == 1 then .[0].time else error("No matching backup") end')"; then
  last="$(date -u -d "$snapshot_time" +%s)"
else
  last=''
fi
if [ -z "$last" ]; then
  echo "repository backup: MISSING or unavailable" >&2
  fail=1
else
  age=$((now - last))
  if [ "$age" -gt 129600 ] || [ "$age" -lt -300 ]; then
    echo "last successful backup: ${age}s old (>36h)" >&2
    fail=1
  else
    echo "last successful backup: ${age}s old"
  fi
fi

disk_used="$(df -P /backup | awk 'NR==2 {gsub("%","",$5); print $5}')"
if [ "${disk_used:-0}" -gt 85 ]; then
  echo "backup disk use: ${disk_used}% (threshold 85%)" >&2
  fail=1
else
  echo "backup disk use: ${disk_used}%"
fi

if [ "$fail" -ne 0 ]; then
  echo "ops-check FAILED" >&2
  exit 1
fi
echo "ops-check ok"
