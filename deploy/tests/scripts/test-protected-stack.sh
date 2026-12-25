#!/bin/sh
# Separate, private Compose project. No operator credentials, published ports,
# external SMTP or external backup storage. Only synthetic wallet entries.
set -eu
umask 077
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$SCRIPT_DIR/lib.sh"
PATHS=$("$SCRIPT_DIR/setup-env.sh")
. "$PATHS"

cleanup() {
  result=$?
  trap - EXIT INT TERM
  dc --profile remote --profile maintenance --profile restore down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$TEST_ROOT"
  exit "$result"
}
trap cleanup EXIT INT TERM

export COMPOSE_ENV_FILE="$STACK_ENV" COMPOSE_FILE COMPOSE_EXTRA_FILE="$TEST_OVERRIDE" COMPOSE_PROJECT_NAME="$PROJECT"
export TRIPPOCKET_KEY_PATH="$TEST_ROOT/active.key"
overlay="$DEPLOY_DIR/compose.protected.yaml"
target=trippocket_restore_protected
unset RESTIC_REPOSITORY RESTORE_SNAPSHOT
sql() {
  dc exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d "$1" -tAc "$2"
}
verify() {
  RESTORE_TARGET_DATABASE="$target" dc -f "$overlay" --profile restore run --rm --no-deps \
    --entrypoint node restore-api dist/cli/verify-sync.js
}
ready() {
  for i in $(seq 1 30); do
    if dc exec -T api node -e "fetch('http://127.0.0.1:8787/readyz').then(r=>process.exit(r.ok?0:1))" \
      >/dev/null 2>&1; then return; fi
    sleep 1
  done
  die "protected API not ready"
}

info "starting disposable PostgreSQL and offline repository"
dc --profile maintenance build migrate backup
dc --profile remote up -d backup-grants restrepo
assert_eq "$(docker wait "$(dc ps -aq backup-grants)")" 0 "backup grants applied"
assert_eq "$(sql trippocket "SELECT count(*) FROM schema_migrations")" 12 "migrations installed"
sql trippocket "INSERT INTO \"user\" (id, name, email) VALUES
  ('wallet-a','A','a@example.test'), ('wallet-b','B','b@example.test')" >/dev/null

# Bind mount files must be readable by the non-root API user on native Linux.
openssl rand 32 > "$TRIPPOCKET_KEY_PATH"
cp "$TRIPPOCKET_KEY_PATH" "$TEST_ROOT/recovery.key"
openssl rand 32 > "$TEST_ROOT/wrong.key"
if [ "$(uname -s)" = Linux ]; then
  for key in "$TEST_ROOT"/*.key; do
    docker run --rm --network none -v "$key:/key" "$ALPINE_IMAGE" chown 10001:10001 /key
  done
fi
wallet() {
  dc -f "$overlay" run --rm -T --no-deps -e "STEP=$1" -e "DB=$2" api --input-type=module \
    < "$DEPLOY_DIR/tests/fixtures/protected-wallet.mjs"
}
wallet seed trippocket
for mode in --dry-run --apply; do
  dc run --rm --no-deps -v "$TRIPPOCKET_KEY_PATH:/next.key:ro" -e SYNC_NEXT_KEY_FILE=/next.key \
    migrate dist/cli/protect-sync.js enable "$mode"
done
assert_eq "$(sql trippocket 'SELECT count(*) FROM transactions')" 0 "plaintext projections removed"
dc -f "$overlay" up -d --no-deps api
ready
wallet edit trippocket
dc -f "$overlay" restart api
ready
wallet read trippocket
info "protected API restart verified"

"$DEPLOY_DIR/scripts/backup-once.sh"
dc --profile maintenance run --rm --no-deps backup sh -ec '
  test ! -e /run/trippocket/wrapping.key
  restic check --read-data
  # Simulate the independent Mac repository and a return copy under the
  # recovery stack password. The API key never enters this container.
  unset RESTIC_PASSWORD_FILE
  export RESTIC_FROM_PASSWORD="$RESTIC_PASSWORD"
  export RESTIC_PASSWORD="$(openssl rand -hex 32)"
  mac=rest:http://restrepo:8000/mac
  recovery=rest:http://restrepo:8000/recovery
  restic -r "$mac" init
  restic -r "$mac" copy --from-repo /backup/repo
  restic -r "$mac" check --read-data
  macpass="$RESTIC_PASSWORD"
  export RESTIC_PASSWORD="$RESTIC_FROM_PASSWORD"
  export RESTIC_FROM_PASSWORD="$macpass"
  restic -r "$recovery" init
  restic -r "$recovery" copy --from-repo "$mac"
  restic -r "$recovery" check --read-data
'
dc exec -T postgres sh -ec 'test ! -e /run/trippocket/wrapping.key'
dc -f "$overlay" rm -sf api
rm "$TRIPPOCKET_KEY_PATH"
export TRIPPOCKET_KEY_PATH="$TEST_ROOT/recovery.key"
RESTIC_REPOSITORY=rest:http://restrepo:8000/recovery \
  "$DEPLOY_DIR/scripts/restore-from-backup.sh" --target "$target" --confirm "RESTORE_$target" --start-api
wallet read "$target"
if (export TRIPPOCKET_KEY_PATH="$TEST_ROOT/wrong.key"; verify) > "$TEST_ROOT/negative.log" 2>&1; then
  die "unrelated wrapping key accepted"
fi
grep -q 'Protected history verification failed' "$TEST_ROOT/negative.log"
if (unset TRIPPOCKET_KEY_PATH; RESTORE_TARGET_DATABASE="$target" dc --profile restore run --rm --no-deps \
  --entrypoint node restore-api dist/cli/verify-sync.js) > "$TEST_ROOT/negative.log" 2>&1; then
  die "missing wrapping key accepted"
fi
grep -q 'Protected history verification failed' "$TEST_ROOT/negative.log"
verify
sql "$target" "UPDATE sync_journal SET data=to_jsonb('damaged'::text) WHERE owner_id='wallet-a' AND seq=2" >/dev/null
if verify > "$TEST_ROOT/negative.log" 2>&1; then die "corrupt history accepted"; fi
grep -q 'Protected history verification failed' "$TEST_ROOT/negative.log"
info "protected restic restore passed, missing/wrong key and damaged old record rejected"
