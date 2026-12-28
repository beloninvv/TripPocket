#!/bin/sh
# End-to-end disposable stack proof on the local Docker daemon.
#
#   deploy/tests/scripts/test-stack.sh
#
# Uses a unique Compose project, unique volumes and a temporary directory. It
# never publishes the database or API, never contacts Turnstile/SMTP (the
# test override makes the egress network internal), never touches deploy/.env
# or the developer's trippocket volumes, and removes everything it created.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$SCRIPT_DIR/lib.sh"

PATHS=$("$SCRIPT_DIR/setup-env.sh")
. "$PATHS"

SECRETS="$TEST_ROOT/secrets"
TLS="$TEST_ROOT/secrets/tls"
CADDY_PORT="$PORT"

cleanup() {
  status=$?
  trap - EXIT INT TERM
  if [ -n "${PROJECT:-}" ]; then
    dc --profile tunnel --profile maintenance --profile restore --profile remote \
      down -v --remove-orphans >/dev/null 2>&1 || true
  fi
  if [ -n "${TEST_ROOT:-}" ]; then
    rm -rf "$TEST_ROOT"
  fi
  exit "$status"
}
trap cleanup EXIT INT TERM

printf 'PGPASSWORD=%s\n' "$(cat "$SECRETS/postgres_admin_password")" > "$SECRETS/admin.env"
printf 'PGPASSWORD=%s\n' "$(cat "$SECRETS/trippocket_app_password")" > "$SECRETS/app.env"
chmod 0600 "$SECRETS/admin.env" "$SECRETS/app.env"

psql_admin() {
  db=$1
  shift
  docker run --rm --network "${PROJECT}_db" --env-file "$SECRETS/admin.env" \
    -v "$TLS/ca.crt:/ca.crt:ro" "$POSTGRES_IMAGE" \
    psql "host=postgres dbname=$db user=postgres sslmode=verify-full sslrootcert=/ca.crt" \
    -v ON_ERROR_STOP=1 "$@"
}

psql_app() {
  db=$1
  shift
  docker run --rm --network "${PROJECT}_db" --env-file "$SECRETS/app.env" \
    -v "$TLS/ca.crt:/ca.crt:ro" "$POSTGRES_IMAGE" \
    psql "host=postgres dbname=$db user=trippocket_app sslmode=verify-full sslrootcert=/ca.crt" \
    -v ON_ERROR_STOP=1 "$@"
}

RESP_HEADERS="$TEST_ROOT/resp.headers"
RESP_BODY="$TEST_ROOT/resp.body"

fetch() {
  url=$1
  shift
  RESP_CODE=$(curl -sS -o "$RESP_BODY" -D "$RESP_HEADERS" -w '%{http_code}' "$@" "$url")
}

header_value() {
  grep -i "^$1:" "$RESP_HEADERS" | tail -n 1 | sed -E 's/^[^:]+:[[:space:]]*//; s/\r$//'
}

inspect_field() {
  service=$1
  format=$2
  id=$(dc ps -q "$service")
  [ -n "$id" ] || die "no container for $service"
  docker inspect -f "$format" "$id"
}

info "building and starting disposable stack $PROJECT"
dc up -d --build

info "waiting for liveness and readiness"
attempt=0
while [ "$attempt" -lt 150 ]; do
  if curl -fsS --max-time 2 "http://127.0.0.1:$CADDY_PORT/healthz" >/dev/null 2>&1; then
    if dc exec -T api node -e \
      "fetch('http://127.0.0.1:8787/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" \
      >/dev/null 2>&1; then
      break
    fi
  fi
  attempt=$((attempt + 1))
  sleep 2
done
if [ "$attempt" -ge 150 ]; then
  dc logs --tail 120 postgres db-setup migrate api caddy || true
  die "stack did not become healthy"
fi
echo "ok: /healthz and /readyz"

info "edge routing and headers"
fetch "http://127.0.0.1:$CADDY_PORT/"
assert_eq "$RESP_CODE" "200" "app shell status"
assert_contains "$(cat "$RESP_BODY")" "TripPocket deploy test fixture" "app shell body"
assert_eq "$(header_value Cross-Origin-Embedder-Policy)" "require-corp" "app COEP"
assert_eq "$(header_value Cross-Origin-Opener-Policy)" "same-origin" "app COOP"
APP_CSP="$(header_value Content-Security-Policy)"
assert_contains "$APP_CSP" "https://open.er-api.com" "app CSP rates provider"
assert_contains "$APP_CSP" "wasm-unsafe-eval" "app CSP wasm"
assert_not_contains "$APP_CSP" "'unsafe-eval'" "app CSP has no general unsafe-eval"
assert_eq "$(header_value Server)" "" "Server header stripped"

fetch "http://127.0.0.1:$CADDY_PORT/trip/deep-link"
assert_eq "$RESP_CODE" "200" "SPA deep link status"
assert_contains "$(cat "$RESP_BODY")" "TripPocket deploy test fixture" "SPA deep link fallback"

fetch "http://127.0.0.1:$CADDY_PORT/assets/app.js"
assert_contains "$(header_value Cache-Control)" "immutable" "hashed asset cache"
assert_contains "$(header_value Content-Type)" "javascript" "hashed asset MIME"

fetch "http://127.0.0.1:$CADDY_PORT/assets/worker.wasm"
assert_eq "$(header_value Content-Type)" "application/wasm" "wasm MIME"

fetch "http://127.0.0.1:$CADDY_PORT/service-worker.js"
assert_eq "$(header_value Cache-Control)" "no-cache" "service worker cache"

fetch "http://127.0.0.1:$CADDY_PORT/login/"
assert_eq "$RESP_CODE" "200" "login document status"
assert_contains "$(cat "$RESP_BODY")" "sign-in" "login body"
assert_eq "$(header_value Cross-Origin-Embedder-Policy)" "unsafe-none" "login COEP"
assert_eq "$(header_value Cross-Origin-Opener-Policy)" "unsafe-none" "login COOP"
LOGIN_CSP="$(header_value Content-Security-Policy)"
assert_contains "$LOGIN_CSP" "challenges.cloudflare.com" "login CSP Turnstile"
assert_contains "$LOGIN_CSP" "script-src 'self' https://challenges.cloudflare.com;" "login only accepts local and Turnstile scripts"
if [[ "$LOGIN_CSP" == *"script-src "*"unsafe-inline"* ]]; then
  login_scripts="${LOGIN_CSP#*script-src }"
  [[ "${login_scripts%%;*}" != *"'unsafe-inline'"* ]] || die 'inline scripts allowed on login'
fi
assert_eq "$(header_value Cache-Control)" "no-store" "login no-store"

fetch "http://127.0.0.1:$CADDY_PORT/healthz"
assert_eq "$RESP_CODE" "200" "healthz status"
assert_contains "$(cat "$RESP_BODY")" "ok" "healthz body"

fetch "http://127.0.0.1:$CADDY_PORT/readyz"
assert_eq "$RESP_CODE" "404" "readyz is not public"

fetch "http://127.0.0.1:$CADDY_PORT/api/auth-config"
assert_eq "$RESP_CODE" "200" "auth-config status"
assert_eq "$(header_value Cache-Control)" "no-store" "API no-store"
assert_eq "$(header_value Set-Cookie)" "" "auth-config sets no cookie"
assert_contains "$(cat "$RESP_BODY")" "challengeRequired" "auth-config body"

fetch "http://127.0.0.1:$CADDY_PORT/" -H 'X-Forwarded-Proto: https'
assert_contains "$(header_value Strict-Transport-Security)" "max-age=31536000" "HSTS on tunnel request"
fetch "http://127.0.0.1:$CADDY_PORT/"
assert_eq "$(header_value Strict-Transport-Security)" "" "no HSTS on plain local request"

info "network exposure and container hardening"
assert_eq "$(inspect_field postgres '{{json .NetworkSettings.Ports}}')" "{}" "postgres publishes no ports"
API_PORTS="$(inspect_field api '{{json .NetworkSettings.Ports}}')"
assert_not_contains "$API_PORTS" "HostPort" "api publishes no ports"
assert_eq "$(inspect_field api '{{.Config.User}}')" "10001:10001" "api non-root user"
assert_eq "$(inspect_field postgres '{{.Config.User}}')" "999:999" "postgres non-root user"
for service in api caddy postgres; do
  assert_eq "$(inspect_field "$service" '{{.HostConfig.ReadonlyRootfs}}')" "true" "$service read-only rootfs"
  assert_eq "$(inspect_field "$service" '{{.HostConfig.Privileged}}')" "false" "$service not privileged"
  assert_eq "$(inspect_field "$service" '{{json .HostConfig.CapDrop}}')" '["ALL"]' "$service drops ALL caps"
  assert_eq "$(inspect_field "$service" '{{json .HostConfig.SecurityOpt}}')" '["no-new-privileges:true"]' "$service no-new-privileges"
done
assert_not_contains "$(inspect_field api '{{json .Mounts}}')" "docker.sock" "api has no Docker socket"

info "database roles, migrations, FORCE RLS and grants"
assert_eq "$(psql_admin trippocket -tAc 'SELECT count(*) FROM schema_migrations')" "13" "thirteen migrations applied"
assert_eq "$(psql_admin trippocket -tAc "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relforcerowsecurity")" "19" "FORCE RLS on all tenant tables"
assert_eq "$(psql_admin trippocket -tAc "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND NOT c.relforcerowsecurity AND c.relname IN ('spheres','categories','trips','transactions','templates','rates','funds','fund_entries','settings','sync_state','sync_records','sync_journal','sync_operations','sync_owner_keys','sync_edges','product_metrics_consent','product_metrics_days','product_metrics_events','account_metrics_exclusions')")" "0" "no tenant table without FORCE RLS"
ROLES="$(psql_admin trippocket -tAc "SELECT rolname || ':' || rolsuper || ':' || rolbypassrls || ':' || rolcreatedb || ':' || rolcreaterole FROM pg_roles WHERE rolname LIKE 'trippocket%' ORDER BY 1")"
assert_contains "$ROLES" "trippocket_app:false:false:false:false" "app role is least privilege"
assert_contains "$ROLES" "trippocket_backup:false:true:false:false" "backup role is read-only BYPASSRLS"
assert_eq "$(psql_admin trippocket -tAc "SELECT has_schema_privilege('trippocket_app','public','CREATE')")" "f" "app cannot create in public"
assert_eq "$(psql_admin trippocket -tAc "SELECT has_table_privilege('trippocket_app','sync_journal','DELETE')")" "f" "app cannot delete sync journal"
assert_eq "$(psql_admin trippocket -tAc "SELECT has_table_privilege('trippocket_app','allowed_emails','SELECT')")" "f" "app cannot read invitations"
assert_eq "$(psql_admin trippocket -tAc "SELECT has_table_privilege('trippocket_backup','spheres','SELECT')")" "t" "backup can read business tables"
assert_eq "$(psql_admin trippocket -tAc "SELECT has_table_privilege('trippocket_backup','spheres','INSERT')")" "f" "backup cannot write"

assert_eq "$(psql_admin trippocket -tAc "SELECT has_table_privilege('trippocket_backup','product_metrics_days','SELECT')")" "f" "backup cannot read activity"
assert_eq "$(psql_admin trippocket -tAc "SELECT has_table_privilege('trippocket_backup','product_metrics_consent','SELECT')")" "f" "backup cannot read consent"
assert_eq "$(psql_admin trippocket -tAc "SELECT has_function_privilege('trippocket_app','trippocket_metrics_report()','EXECUTE')")" "f" "runtime cannot pull metrics report"

info "database TLS is required and verified"
assert_eq "$(psql_admin trippocket -tAc 'SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()')" "t" "verify-full connects over TLS"
if DISABLE_OUT=$(docker run --rm --network "${PROJECT}_db" --env-file "$SECRETS/app.env" \
  "$POSTGRES_IMAGE" psql "host=postgres dbname=trippocket user=trippocket_app sslmode=disable" \
  -tAc 'SELECT 1' 2>&1); then
  die "unencrypted database connection was accepted"
fi
assert_contains "$DISABLE_OUT" "no encryption" "unencrypted connection rejected"

info "forged forwarding headers"
FORGED_IP=203.0.113.250
fetch "http://127.0.0.1:$CADDY_PORT/healthz" \
  -H "CF-Connecting-IP: $FORGED_IP" -H "X-Forwarded-For: $FORGED_IP"
sleep 1
dc logs --no-log-prefix --tail 200 caddy 2>/dev/null | tail -c 50000 > "$TEST_ROOT/caddy.log" || true
assert_contains "$(cat "$TEST_ROOT/caddy.log")" '"client_ip"' "caddy logs resolved client ip"
assert_not_contains "$(cat "$TEST_ROOT/caddy.log")" "\"client_ip\":\"$FORGED_IP\"" "caddy ignored forged client ip"

DIRECT_OUT=$(docker run --rm --network "${PROJECT}_app" --entrypoint sh "$CURL_IMAGE" -c '
i=1
while [ "$i" -le 8 ]; do
  code=$(curl -s -o /dev/null -w "%{http_code}" -X POST http://api:8787/api/otp/request \
    -H "Origin: https://trippocket.test" \
    -H "Content-Type: application/json" \
    -H "X-Forwarded-For: 198.51.100.$i" \
    -H "CF-Connecting-IP: 198.51.100.$i" \
    --data "{\"email\":\"nobody@trippocket.test\"}")
  printf "%s %s\n" "$i" "$code"
  i=$((i+1))
done')
printf '%s\n' "$DIRECT_OUT"
assert_contains "$DIRECT_OUT" " 429" "api ignored unique forged IPs from a non-Caddy peer"

info "seed data, encrypted backup and encryption-at-rest"
docker run --rm --network "${PROJECT}_db" --env-file "$SECRETS/admin.env" \
  -v "$TLS/ca.crt:/ca.crt:ro" \
  -v "$DEPLOY_DIR/tests/fixtures/seed.sql:/seed.sql:ro" \
  "$POSTGRES_IMAGE" \
  psql "host=postgres dbname=trippocket user=postgres sslmode=verify-full sslrootcert=/ca.crt" \
  -v ON_ERROR_STOP=1 -f /seed.sql >/dev/null
echo "ok: seed row with deploy-test-marker inserted"

registration() {
  COMPOSE_ENV_FILE="$STACK_ENV" COMPOSE_FILE="$COMPOSE_FILE" \
    COMPOSE_EXTRA_FILE="$TEST_OVERRIDE" COMPOSE_PROJECT_NAME="$PROJECT" \
    "$DEPLOY_DIR/scripts/registration.sh" "$@"
}
assert_contains "$(registration close)" '"open":false' "pause enrollment"
assert_contains "$(printf '%s\n' deploy-test@trippocket.test | registration open https://app.trippocket.test)" '"open":true' "verified owner opens enrollment"
assert_not_contains "$(registration status)" 'deploy-test@trippocket.test' "status hides the notification recipient"

psql_admin trippocket -c "INSERT INTO product_metrics_consent(owner_id) VALUES ('owner-deploy-test');
  INSERT INTO product_metrics_events(owner_id, delivery, day, platform, kind)
    VALUES ('owner-deploy-test', gen_random_uuid(), (now() AT TIME ZONE 'Europe/Moscow')::date, 'ios', 'expense');
  INSERT INTO \"user\"(id,name,email) VALUES ('removed-test','fixture','removed@trippocket.test');
  INSERT INTO product_metrics_consent(owner_id) VALUES ('removed-test')" >/dev/null
dc run --rm --no-deps -T migrate dist/cli/admin.js metrics erase removed@trippocket.test
report="$(COMPOSE_ENV_FILE="$STACK_ENV" COMPOSE_FILE="$COMPOSE_FILE" \
  COMPOSE_EXTRA_FILE="$TEST_OVERRIDE" COMPOSE_PROJECT_NAME="$PROJECT" \
  "$DEPLOY_DIR/scripts/metrics-report.sh")"
assert_contains "$report" '<!doctype html>' 'standalone metrics report'
assert_contains "$report" 'DAU</span><strong>1</strong>' 'activity count from the report role'
assert_contains "$report" 'Доходы и личные расходы · 1' 'counts an individual entry'
assert_not_contains "$report" 'removed@trippocket.test' 'no erased account in report'
assert_not_contains "$report" 'owner-deploy-test' 'no account identifiers in report'
assert_not_contains "$report" 'deploy-test-marker' 'no wallet information in report'
assert_not_contains "$report" '<script' 'report uses no scripts'
COMPOSE_ENV_FILE="$STACK_ENV" COMPOSE_FILE="$COMPOSE_FILE" \
  COMPOSE_EXTRA_FILE="$TEST_OVERRIDE" COMPOSE_PROJECT_NAME="$PROJECT" \
  "$DEPLOY_DIR/scripts/backup-once.sh"

docker run --rm -v "${PROJECT}_backup_repo:/repo:ro" "$ALPINE_IMAGE" sh -c '
  set -eu
  test "$(find /repo -type f | wc -l)" -gt 0
  if grep -rq "deploy-test-marker" /repo; then echo "plaintext marker found" >&2; exit 1; fi
  if grep -rq "CREATE TABLE" /repo; then echo "plaintext schema found" >&2; exit 1; fi
  echo ok'
echo "ok: repository is encrypted at rest and contains no plaintext dump"

info "restore into a new disposable database"
TARGET="trippocket_restore_ci_$(date -u +%Y%m%d%H%M%S)"
export COMPOSE_ENV_FILE="$STACK_ENV"
export COMPOSE_FILE="$COMPOSE_FILE"
export COMPOSE_EXTRA_FILE="$TEST_OVERRIDE"
export COMPOSE_PROJECT_NAME="$PROJECT"
snapshot_id=$(dc --profile maintenance run --rm --no-deps -T backup sh -ec \
  'restic snapshots --json | jq -er "if length == 1 then .[0].short_id else error end"')
RESTORE_TARGET_DATABASE="$TARGET" \
RESTORE_CONFIRM="RESTORE_$TARGET" \
  "$DEPLOY_DIR/scripts/restore-from-backup.sh" --snapshot "$snapshot_id" --start-api

assert_eq "$(psql_admin "$TARGET" -tAc "SELECT note FROM transactions WHERE id = 'transaction-deploy-test'")" "deploy-test-marker" "business row restored"
assert_eq "$(psql_admin "$TARGET" -tAc 'SELECT count(*) FROM product_metrics_events')" "0" "usage excluded from backup"
assert_eq "$(psql_admin "$TARGET" -tAc "SELECT count(*) FROM account_metrics_exclusions WHERE owner_id='removed-test'")" "1" "operator erasure survives restore"
assert_eq "$(psql_admin "$TARGET" -tAc 'SELECT count(*) FROM product_metrics_days')" "0" "activity excluded from backup"
assert_eq "$(psql_admin "$TARGET" -tAc 'SELECT count(*) FROM product_metrics_consent')" "0" "consent excluded from backup"
assert_eq "$(psql_admin "$TARGET" -tAc 'SELECT count(*) FROM "session"')" "1" "session metadata restored"
assert_eq "$(psql_admin "$TARGET" -tAc 'SELECT count(*) FROM registration_policy')" "0" "restore keeps registration closed"
assert_eq "$(psql_admin "$TARGET" -tAc 'SELECT count(*) FROM signup_notices')" "0" "restore does not queue old registrations"
assert_eq "$(psql_admin "$TARGET" -tAc 'SELECT count(*) FROM blocked_emails')" "1" "revoked access survives restore"
assert_eq "$(psql_admin "$TARGET" -tAc "SELECT count(*) FROM sync_state WHERE owner_id = 'owner-deploy-test'")" "1" "sync state restored"
assert_eq "$(psql_admin "$TARGET" -tAc 'SELECT count(*) FROM schema_migrations')" "13" "target has reviewed migrations"
assert_eq "$(psql_app "$TARGET" -tAc 'SELECT count(*) FROM spheres')" "0" "RLS hides rows without app.owner_id"
assert_eq "$(psql_app "$TARGET" -tAc "SET app.owner_id = 'owner-deploy-test'; SELECT count(*) FROM spheres" | tail -n 1)" "1" "RLS exposes only the owner's rows"

psql_admin postgres -c "DROP DATABASE \"$TARGET\"" >/dev/null
echo "ok: disposable restore database dropped"

info "restore from a separate network repository"
dc --profile remote up -d restrepo
REMOTE_REPOSITORY=rest:http://restrepo:8000/trippocket
dc --profile maintenance run --rm --no-deps \
  -e RESTIC_REPOSITORY="$REMOTE_REPOSITORY" backup
TARGET="trippocket_restore_remote_$(date -u +%Y%m%d%H%M%S)"
RESTIC_REPOSITORY="$REMOTE_REPOSITORY" \
RESTORE_TARGET_DATABASE="$TARGET" RESTORE_CONFIRM="RESTORE_$TARGET" \
  "$DEPLOY_DIR/scripts/restore-from-backup.sh" --start-api
assert_eq "$(psql_admin "$TARGET" -tAc "SELECT note FROM transactions WHERE id = 'transaction-deploy-test'")" "deploy-test-marker" "remote repository business row restored"
psql_admin postgres -c "DROP DATABASE \"$TARGET\"" >/dev/null

info "Linux secret ownership and scope"
dc exec -T api node -e '
  const fs = require("node:fs");
  fs.readFileSync("/run/secrets/database_ca");
  fs.readFileSync("/run/secrets/trippocket_app_password");
  for (const name of ["postgres_admin_password", "restic_password", "trippocket_migrator_password", "ca.key"]) {
    if (fs.existsSync("/run/secrets/" + name)) process.exit(1);
  }
'
dc run --rm --no-deps migrate -e 'require("node:fs").readFileSync("/run/secrets/trippocket_migrator_password")'
dc --profile maintenance run --rm --no-deps backup sh -c \
  'test -r /run/secrets/restic_password; test -r /run/secrets/trippocket_backup_password; test ! -e /run/secrets/postgres_admin_password'
printf '{"test":"not-a-real-tunnel-credential"}\n' > "$SECRETS/cloudflared/test.json"
chmod 0700 "$SECRETS/cloudflared"
chmod 0600 "$SECRETS/cloudflared/test.json"
dc --profile tunnel run --rm --no-deps tunnel-init
docker run --rm --network none --user 65532:65532 \
  -v "${PROJECT}_tunnel_secrets:/secrets:ro" "$ALPINE_IMAGE" sh -c \
  'test -r /secrets/config.yml; test -r /secrets/creds/test.json'
docker run --rm --network none --user 10001:10001 \
  -v "${PROJECT}_tunnel_secrets:/secrets:ro" "$ALPINE_IMAGE" sh -c \
  'test ! -r /secrets/creds/test.json'
echo 'ok: Linux-volume permissions allow only the intended consumer uid'

if [ "${TEST_REAL_WEB_BUNDLE:-0}" = 1 ]; then
  info "serving the actual Expo export through production Caddy"
  BUNDLE="$REPO_ROOT/dist-web-pilot"
  test -s "$BUNDLE/index.html" || die 'run npm run build:web:pilot first'
  WEB_DIST_DIR="$BUNDLE" dc up -d --no-deps --force-recreate caddy
  attempt=0
  while ! curl -fsS --max-time 2 "http://127.0.0.1:$CADDY_PORT/healthz" >/dev/null 2>&1; do
    attempt=$((attempt + 1))
    [ "$attempt" -lt 30 ] || die 'real bundle Caddy did not start'
    sleep 1
  done
  fetch "http://127.0.0.1:$CADDY_PORT/"
  assert_eq "$RESP_CODE" 200 'actual app index status'
  cmp "$BUNDLE/index.html" "$RESP_BODY" || die 'Caddy served an unexpected index'
  assert_eq "$(header_value Cross-Origin-Embedder-Policy)" require-corp 'actual app isolation'
  fetch "http://127.0.0.1:$CADDY_PORT/login/"
  assert_contains "$(cat "$RESP_BODY")" 'id="email"' 'actual login form'
  assert_eq "$(header_value Cross-Origin-Embedder-Policy)" unsafe-none 'actual login isolation exception'
  fetch "http://127.0.0.1:$CADDY_PORT/manifest.json"
  assert_contains "$(cat "$RESP_BODY")" 'standalone' 'actual install manifest'
  wasm=$(find "$BUNDLE" -type f -name '*.wasm' | head -n 1)
  test -n "$wasm" || die 'actual bundle has no SQLite WASM'
  fetch "http://127.0.0.1:$CADDY_PORT${wasm#"$BUNDLE"}"
  assert_eq "$(header_value Content-Type)" application/wasm 'actual SQLite WASM MIME'
  cmp "$wasm" "$RESP_BODY" || die 'SQLite WASM bytes changed at the proxy'
  fetch "http://127.0.0.1:$CADDY_PORT/login/login.js"
  assert_eq "$RESP_CODE" 200 'external login script'
  assert_contains "$(cat "$RESP_BODY")" '/api/auth-config' 'login config script'
  assert_eq "$(header_value Cache-Control)" no-store 'login script never cached'
  echo 'ok: actual Expo export, login, manifest and SQLite WASM served through Caddy'
fi

info "all stack checks passed"
