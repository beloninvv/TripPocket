#!/bin/sh
# Exercise the real backup/prune/ops scripts with a faulting pg_dump on PATH.
# No database, external network, real credentials or host dump files are used.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
. "$ROOT/scripts/ci/postgres.sh"
. "$ROOT/scripts/ci/image.sh"
LABEL="trippocket.ci.backup=$(openssl rand -hex 16)"
VOLUME=
TEMP=$(mktemp -d "${TMPDIR:-/tmp}/trippocket-backup-test.XXXXXX")
cleanup() {
  result=$?
  trap - EXIT
  trap '' HUP INT TERM
  failed=0
  # A signal may arrive before the CLI returns the new volume's name.
  containers=$(docker ps -aq --no-trunc --filter "label=$LABEL") || failed=1
  for id in $containers; do
    ci_container_id "$id" && docker rm -f "$id" >/dev/null || failed=1
  done
  volume=$(docker volume ls -q --filter "label=$LABEL") || failed=1
  if [ -n "$volume" ]; then
    ci_container_id "$volume" && [ "$volume" = "${VOLUME:-$volume}" ] &&
      docker volume rm "$volume" >/dev/null || failed=1
  fi
  ci_remove_image "$LABEL" "$TEMP/backup.iid" || failed=1
  rm -rf "$TEMP" || failed=1
  if [ "$failed" != 0 ]; then
    echo "Failed to clean up disposable backup test $LABEL" >&2
    if [ "$result" = 0 ]; then result=1; fi
  fi
  exit "$result"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
IMAGE=$(docker build -q --label "$LABEL" --iidfile "$TEMP/backup.iid" \
  --build-arg "POSTGRES_IMAGE=$CI_POSTGRES_IMAGE" "$ROOT/deploy/backup")
case "$IMAGE" in
  sha256:*) ci_container_id "${IMAGE#sha256:}" || exit 1 ;;
  *) echo 'Expected a Docker image ID.' >&2; exit 1 ;;
esac
mkdir -p "$TEMP/fixtures"
cat > "$TEMP/fixtures/pg_dump" <<'SH'
#!/bin/sh
printf 'dump-marker'
if [ "${DUMP_FAIL:-0}" = 1 ]; then exit 9; fi
SH
cat > "$TEMP/fixtures/psql" <<'SH'
#!/bin/sh
case "$*" in
  *schema_migrations*) echo 13 ;;
  *'FROM "user"'*) echo 0 ;;
  *) echo 1 ;;
esac
SH
cat > "$TEMP/fixtures/pg_restore" <<'SH'
#!/bin/sh
cat
SH
chmod 0755 "$TEMP/fixtures/pg_dump" "$TEMP/fixtures/psql" "$TEMP/fixtures/pg_restore"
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
VOLUME=$(docker volume create --label "$LABEL")
ci_container_id "$VOLUME" && [ "$(docker volume ls -q --filter "label=$LABEL")" = "$VOLUME" ] ||
  { echo 'Expected a new disposable backup volume.' >&2; exit 1; }
docker run --rm --label "$LABEL" --network none --user 0:0 --entrypoint sh \
  -v "$VOLUME:/backup" "$IMAGE" -c \
  'mkdir -p /backup/state /backup/repo; chown -R 999:999 /backup; chmod 0700 /backup'
run() {
  docker run --rm --label "$LABEL" --network none --read-only --cap-drop ALL \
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
run sh -ec '
  for day in 01 02 03; do
    printf old | restic backup --stdin --stdin-filename trippocket.dump \
      --host trippocket --tag trippocket-db-v1 --time "2025-01-$day 12:00:00" >/dev/null
  done
  printf foreign | restic backup --stdin --stdin-filename trippocket.dump \
    --host other-app --tag trippocket-db-v1 >/dev/null
  printf foreign | restic backup --stdin --stdin-filename trippocket.dump \
    --host trippocket --tag unrelated >/dev/null
  printf foreign | restic backup --stdin --stdin-filename unrelated.dump \
    --host trippocket --tag trippocket-db-v1 >/dev/null
' > "$TEMP/retention.log" 2>&1
restore_marker() {
  run env POSTGRES_ADMIN_PASSWORD=disposable-admin \
    RESTORE_TARGET_DATABASE=trippocket_restore_selection \
    RESTORE_CONFIRM=RESTORE_trippocket_restore_selection \
    RESTORE_SNAPSHOT="$1" /usr/local/bin/restore-data.sh
}
old_id=$(run sh -c 'restic snapshots --host trippocket --json | jq -er "min_by(.time).id"')
test "$(restore_marker "$old_id")" = old
test "$(restore_marker "$(printf '%.8s' "$old_id")")" = old
test "$(restore_marker latest)" = dump-marker
wrong_host=$(run sh -ec 'restic snapshots --host other-app --json | jq -er ".[0].id"')
wrong_tag=$(run sh -ec 'restic snapshots --tag unrelated --json | jq -er ".[0].id"')
wrong_path=$(run sh -ec 'restic snapshots --path /unrelated.dump --json | jq -er ".[0].id"')
for selector in "$wrong_host" "$wrong_tag" "$wrong_path" --help 0000000000000000000000000000000000000000000000000000000000000000; do
  if restore_marker "$selector" > "$TEMP/rejected.out" 2> "$TEMP/rejected.log"; then
    echo 'FAIL: restore accepted an invalid or unrelated snapshot' >&2; exit 1
  fi
  test ! -s "$TEMP/rejected.out"
done
echo 'ok: restore resolves older full and short IDs, scopes latest and rejects foreign or invalid IDs'
run prune >> "$TEMP/retention.log" 2>&1
test "$(run sh -c 'restic snapshots --host trippocket --tag trippocket-db-v1 --path /trippocket.dump --json | jq length')" = 1
test "$(run restic dump latest --host other-app /trippocket.dump)" = foreign
echo 'ok: retention removes old app backups and leaves unrelated snapshots intact'
run sh -ec 'id=$(restic snapshots --host trippocket --tag trippocket-db-v1 --path /trippocket.dump --json | jq -er ".[0].id"); restic forget "$id" --prune >/dev/null'
if run ops-check > "$TEMP/ops.log" 2>&1; then
  echo 'FAIL: fresh local state hid the missing repository backup' >&2; exit 1
fi
grep -q 'repository backup: MISSING' "$TEMP/ops.log"
echo 'ok: monitoring detects a missing backup even with a fresh success-state file'
