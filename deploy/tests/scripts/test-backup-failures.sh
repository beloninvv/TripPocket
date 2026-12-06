#!/bin/sh
# Exercise the real backup/prune/ops scripts with a faulting pg_dump on PATH.
# No database, external network, real credentials or host dump files are used.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
TEMP=$(mktemp -d "${TMPDIR:-/tmp}/trippocket-backup-test.XXXXXX")
VOLUME="trippocket-backup-test-$(date +%s)-$$"
IMAGE=trippocket-backup-review:local
cleanup() {
  result=$?
  trap - EXIT INT TERM
  docker volume rm "$VOLUME" >/dev/null 2>&1 || true
  rm -rf "$TEMP"
  exit "$result"
}
trap cleanup EXIT INT TERM
docker build -q -t "$IMAGE" "$ROOT/deploy/backup" >/dev/null
mkdir -p "$TEMP/fixtures"
cat > "$TEMP/fixtures/pg_dump" <<'SH'
#!/bin/sh
printf 'dump-marker'
if [ "${DUMP_FAIL:-0}" = 1 ]; then exit 9; fi
SH
cat > "$TEMP/fixtures/psql" <<'SH'
#!/bin/sh
printf '1\n'
SH
chmod 0755 "$TEMP/fixtures/pg_dump" "$TEMP/fixtures/psql"
cat > "$TEMP/test.env" <<'ENV'
RESTIC_PASSWORD=disposable-backup-test-password
RESTIC_REPOSITORY=/backup/repo
RESTIC_CACHE_DIR=/tmp/restic-cache
PGHOST=not-a-real-server
PGUSER=not-a-real-user
PGDATABASE=not-a-real-database
TRIPPOCKET_BACKUP_PASSWORD=disposable-database-password
RESTIC_KEEP_DAILY=1
RESTIC_KEEP_WEEKLY=1
PATH=/fixtures:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ENV
chmod 0600 "$TEMP/test.env"
docker volume create "$VOLUME" >/dev/null
docker run --rm --network none --user 0:0 --entrypoint sh \
  -v "$VOLUME:/backup" "$IMAGE" -c \
  'mkdir -p /backup/state /backup/repo; chown -R 999:999 /backup; chmod 0700 /backup'
run() {
  docker run --rm --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges:true --tmpfs /tmp \
    --env-file "$TEMP/test.env" -e "DUMP_FAIL=${DUMP_FAIL:-0}" \
    -v "$VOLUME:/backup" -v "$TEMP/fixtures:/fixtures:ro" "$IMAGE" "$@"
}
run backup > "$TEMP/good.log" 2>&1
before=$(run restic snapshots --json)
last=$(run cat /backup/state/last-success-epoch)
if DUMP_FAIL=1 run backup > "$TEMP/failed.log" 2>&1; then
  echo 'FAIL: a failed dump reported success' >&2; exit 1
fi
DUMP_FAIL=0
test "$before" = "$(run restic snapshots --json)"
test "$last" = "$(run cat /backup/state/last-success-epoch)"
test "$(run restic dump latest /trippocket.dump)" = 'dump-marker'
echo 'ok: failed dump publishes no snapshot and preserves the last good backup'
run backup > "$TEMP/second.log" 2>&1
test "$(run sh -c 'restic snapshots --json | jq "[.[].hostname] | unique | length"')" = 1
echo 'ok: separate one-shot containers share a stable backup identity'
run sh -c '
  for day in 01 02 03; do
    printf old | restic backup --stdin --stdin-filename trippocket.dump \
      --host trippocket --tag trippocket-db-v1 --time "2025-01-$day 12:00:00" >/dev/null
  done
  printf foreign | restic backup --stdin --stdin-filename trippocket.dump \
    --host other-app --tag unrelated >/dev/null
' > "$TEMP/retention.log" 2>&1
run prune >> "$TEMP/retention.log" 2>&1
test "$(run sh -c 'restic snapshots --host trippocket --tag trippocket-db-v1 --json | jq length')" = 1
test "$(run restic dump latest --host other-app /trippocket.dump)" = foreign
echo 'ok: retention removes old app backups and leaves unrelated snapshots intact'
run sh -c 'id=$(restic snapshots --host trippocket --tag trippocket-db-v1 --json | jq -er ".[0].id"); restic forget "$id" --prune >/dev/null'
if run ops-check > "$TEMP/ops.log" 2>&1; then
  echo 'FAIL: fresh local state hid the missing repository backup' >&2; exit 1
fi
grep -q 'repository backup: MISSING' "$TEMP/ops.log"
echo 'ok: monitoring detects a missing backup even with a fresh success-state file'
