#!/bin/sh
# Create an isolated, disposable production-like stack configuration.
#
# Prints the path of a paths.env file on stdout. Every generated secret lives
# under deploy/tests/.tmp/<project>/ and is removed by test-stack.sh. No secret
# is printed. This script never touches the operator's deploy/.env or
# deploy/secrets/.
set -eu
umask 077

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/../../.." && pwd)
. "$REPO_ROOT/scripts/ci/postgres.sh"
DEPLOY_DIR="$REPO_ROOT/deploy"
TEST_BASE="$DEPLOY_DIR/tests/.tmp"
FIXTURE="$DEPLOY_DIR/tests/fixtures/webdist"

command -v openssl >/dev/null 2>&1 || { echo "openssl is required" >&2; exit 1; }

# Keep the numeric suffix expected by test-edge-release.py.
suffix=$(python3 -I -c 'import secrets; print(secrets.randbits(64))')
PROJECT="trippocket-test-$(date -u +%Y%m%d%H%M%S)-$suffix"
TEST_ROOT="$TEST_BASE/$PROJECT"

port_in_use() {
  if command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
  elif command -v ss >/dev/null 2>&1; then
    ss -ltn 2>/dev/null | awk '{print $4}' | grep -q ":$1\$"
  else
    return 1
  fi
}

PORT=""
try=0
while [ "$try" -lt 25 ]; do
  candidate=$((18000 + (($$ + try * 137) % 1900)))
  if ! port_in_use "$candidate"; then
    PORT="$candidate"
    break
  fi
  try=$((try + 1))
done
[ -n "$PORT" ] || { echo "could not find a free loopback port" >&2; exit 1; }

base=$(( ($$ % 170) + 20 ))
EDGE_OCTET=$base
APP_OCTET=$((base + 1))
DB_OCTET=$((base + 2))
EDGE_SUBNET="172.31.${EDGE_OCTET}.0/24"
APP_SUBNET="172.31.${APP_OCTET}.0/24"
DB_SUBNET="172.31.${DB_OCTET}.0/24"
CADDY_EDGE_IP="172.31.${EDGE_OCTET}.10"
CADDY_APP_IP="172.31.${APP_OCTET}.10"
CLOUDFLARED_IP="172.31.${EDGE_OCTET}.2"
CLOUDFLARED_TRUSTED_CIDR="${CLOUDFLARED_IP}/32"

SECRETS="$TEST_ROOT/secrets"
TLS="$SECRETS/tls"
mkdir -p "$TLS" "$SECRETS/ca" "$SECRETS/restic" "$TEST_ROOT/webdist"
chmod 0700 "$TEST_BASE" "$TEST_ROOT" "$SECRETS" "$SECRETS/ca"

# Copy the fixture so the production `dist-web-pilot` directory is never
# mounted or modified by tests.
cp -R "$FIXTURE"/. "$TEST_ROOT/webdist/"
chmod -R a+rX "$TEST_ROOT/webdist"

rand() {
  openssl rand -hex "$1" > "$SECRETS/$2"
  chmod 0600 "$SECRETS/$2"
}

rand 24 postgres_admin_password
rand 24 trippocket_app_password
rand 24 trippocket_migrator_password
rand 24 trippocket_backup_password
rand 32 restic_password
rand 48 better_auth_secret

# Private CA plus a PostgreSQL server certificate valid for DNS:postgres.
openssl genrsa -out "$SECRETS/ca/ca.key" 4096 >/dev/null 2>&1
openssl req -x509 -new -nodes -sha256 -days 825 \
  -key "$SECRETS/ca/ca.key" \
  -subj "/CN=TripPocket deploy test database CA" \
  -addext "basicConstraints=critical,CA:TRUE" \
  -addext "keyUsage=critical,keyCertSign,cRLSign" \
  -out "$SECRETS/ca/ca.crt" >/dev/null 2>&1
openssl genrsa -out "$TLS/server.key" 3072 >/dev/null 2>&1
openssl req -new -sha256 -key "$TLS/server.key" -subj "/CN=postgres" \
  -out "$TLS/server.csr" >/dev/null 2>&1
cat > "$TLS/server.ext" <<'EOF'
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:postgres,IP:127.0.0.1
EOF
openssl x509 -req -sha256 -days 825 \
  -in "$TLS/server.csr" \
  -CA "$SECRETS/ca/ca.crt" \
  -CAkey "$SECRETS/ca/ca.key" \
  -CAcreateserial \
  -extfile "$TLS/server.ext" \
  -out "$TLS/server.crt" >/dev/null 2>&1
cp "$SECRETS/ca/ca.crt" "$TLS/ca.crt"
rm -f "$TLS/server.csr" "$TLS/server.ext" "$SECRETS/ca/ca.srl"
chmod 0600 "$SECRETS/ca/ca.key" "$TLS/server.key"
chmod 0644 "$SECRETS/ca/ca.crt" "$TLS/ca.crt" "$TLS/server.crt"

cat > "$SECRETS/pg_hba.conf" <<EOF
# Generated for the disposable deploy test only.
local   all all                 trust
hostssl all all $DB_SUBNET      scram-sha-256
hostnossl all all all           reject
EOF
chmod 0644 "$SECRETS/pg_hba.conf"

APP_PASSWORD="$(cat "$SECRETS/trippocket_app_password")"
MIGRATOR_PASSWORD="$(cat "$SECRETS/trippocket_migrator_password")"
AUTH_SECRET="$(cat "$SECRETS/better_auth_secret")"

cat > "$SECRETS/runtime.env" <<EOF
NODE_ENV=production
HOST=0.0.0.0
PORT=8787
PUBLIC_ORIGIN=https://trippocket.test
LOG_LEVEL=info
AUTH_TEST_MODE=false
DATABASE_URL=postgres://trippocket_app:${APP_PASSWORD}@postgres:5432/trippocket?sslmode=verify-full
DATABASE_SSL_MODE=verify-full
DATABASE_SSL_CA_PATH=/run/secrets/database_ca
DATABASE_POOL_MAX=10
DATABASE_CONNECTION_TIMEOUT_MS=5000
DATABASE_STATEMENT_TIMEOUT_MS=5000
BETTER_AUTH_SECRET=${AUTH_SECRET}
SMTP_HOST=smtp.trippocket.test
SMTP_PORT=587
SMTP_SECURE=false
SMTP_REQUIRE_TLS=true
SMTP_REJECT_UNAUTHORIZED=true
SMTP_USER=
SMTP_PASS=
SMTP_FROM=no-reply@trippocket.test
SMTP_REPLY_TO=
TURNSTILE_SITE_KEY=0x4AAAAAAAabcdefghijklmnop
TURNSTILE_SECRET_KEY=0x4AAAAAAAzyxwvutsrqponmlk
TURNSTILE_EXPECTED_HOSTNAME=trippocket.test
TURNSTILE_EXPECTED_ACTION=trippocket-otp
TURNSTILE_TIMEOUT_MS=5000
TRUSTED_PROXY_CIDRS=${CADDY_APP_IP}/32
ALLOW_PUBLIC_BIND=true
OTP_COOLDOWN_SECONDS=0
OTP_EMAIL_HOURLY_LIMIT=5
OTP_IP_HOURLY_LIMIT=20
OTP_GLOBAL_DAILY_LIMIT=200
OTP_VERIFY_WINDOW_SECONDS=900
OTP_VERIFY_EMAIL_MAX=5
OTP_VERIFY_IP_MAX=30
OTP_MIN_RESPONSE_MS=0
OTP_HTTP_WINDOW_SECONDS=600
OTP_HTTP_IP_LIMIT=5
OTP_HTTP_GLOBAL_LIMIT=300
OTP_HTTP_MAX_INFLIGHT=16
OTP_HTTP_MAX_TRACKED_IPS=4096
SYNC_HTTP_WINDOW_SECONDS=60
SYNC_HTTP_OWNER_LIMIT=120
SYNC_HTTP_GLOBAL_LIMIT=600
SYNC_HTTP_MAX_INFLIGHT_PER_OWNER=2
SYNC_HTTP_MAX_INFLIGHT=16
SYNC_HTTP_MAX_TRACKED_OWNERS=4096
EOF

cat > "$SECRETS/migrator.env" <<EOF
NODE_ENV=production
DATABASE_URL=postgres://trippocket_app:${APP_PASSWORD}@postgres:5432/trippocket?sslmode=verify-full
MIGRATION_DATABASE_URL=postgres://trippocket_migrator:${MIGRATOR_PASSWORD}@postgres:5432/trippocket?sslmode=verify-full
DATABASE_SSL_MODE=verify-full
DATABASE_SSL_CA_PATH=/run/secrets/database_ca
DATABASE_POOL_MAX=2
DATABASE_CONNECTION_TIMEOUT_MS=5000
DATABASE_STATEMENT_TIMEOUT_MS=60000
EOF

cat > "$SECRETS/backup.env" <<EOF
PGHOST=postgres
PGPORT=5432
PGDATABASE=trippocket
PGUSER=trippocket_backup
PGSSLMODE=verify-full
PGSSLROOTCERT=/run/secrets/database_ca
RESTIC_REPOSITORY=/backup/repo
RESTIC_PASSWORD_FILE=/run/secrets/restic_password
RESTIC_CACHE_DIR=/tmp/restic-cache
RESTIC_KEEP_DAILY=7
RESTIC_KEEP_WEEKLY=4
TZ=UTC
EOF

chmod 0600 "$SECRETS/runtime.env" "$SECRETS/migrator.env" "$SECRETS/backup.env"

cat > "$TEST_ROOT/stack.env" <<EOF
COMPOSE_PROJECT_NAME=${PROJECT}
PUBLIC_ORIGIN=https://trippocket.test
PUBLIC_HOSTNAME=trippocket.test
NODE_IMAGE=node:22.23.5-bookworm-slim
POSTGRES_IMAGE=$CI_POSTGRES_IMAGE
CADDY_IMAGE=caddy:2.11.9
CLOUDFLARED_IMAGE=cloudflare/cloudflared:2026.11.0
RESTIC_IMAGE=restic/restic:0.20.0
ALPINE_IMAGE=alpine:3.22.2
CURL_IMAGE=curlimages/curl:8.16.0
EDGE_SUBNET=${EDGE_SUBNET}
APP_SUBNET=${APP_SUBNET}
DB_SUBNET=${DB_SUBNET}
CADDY_EDGE_IP=${CADDY_EDGE_IP}
CADDY_APP_IP=${CADDY_APP_IP}
CLOUDFLARED_IP=${CLOUDFLARED_IP}
CLOUDFLARED_TRUSTED_CIDR=${CLOUDFLARED_TRUSTED_CIDR}
CADDY_HTTP_PORT=${PORT}
CADDY_ACCESS_LOG=log
WEB_DIST_DIR=${TEST_ROOT}/webdist
CADDYFILE=${DEPLOY_DIR}/Caddyfile
RUNTIME_ENV_FILE=${SECRETS}/runtime.env
MIGRATOR_ENV_FILE=${SECRETS}/migrator.env
BACKUP_ENV_FILE=${SECRETS}/backup.env
POSTGRES_ADMIN_PASSWORD_FILE=${SECRETS}/postgres_admin_password
TRIPPOCKET_APP_PASSWORD_FILE=${SECRETS}/trippocket_app_password
TRIPPOCKET_MIGRATOR_PASSWORD_FILE=${SECRETS}/trippocket_migrator_password
TRIPPOCKET_BACKUP_PASSWORD_FILE=${SECRETS}/trippocket_backup_password
RESTIC_PASSWORD_FILE=${SECRETS}/restic_password
DATABASE_CA_FILE=${TLS}/ca.crt
POSTGRES_TLS_DIR=${TLS}
PG_HBA_FILE=${SECRETS}/pg_hba.conf
RESTIC_SECRETS_DIR=${SECRETS}/restic
CLOUDFLARED_CONFIG_FILE=${DEPLOY_DIR}/cloudflared/config.yml.example
CLOUDFLARED_CREDS_DIR=${SECRETS}/cloudflared
RESTIC_REPOSITORY=/backup/repo
RESTIC_KEEP_DAILY=7
RESTIC_KEEP_WEEKLY=4
EOF
chmod 0600 "$TEST_ROOT/stack.env"

mkdir -p "$SECRETS/cloudflared"

cat > "$TEST_ROOT/paths.env" <<EOF
PROJECT=${PROJECT}
PORT=${PORT}
TEST_ROOT=${TEST_ROOT}
STACK_ENV=${TEST_ROOT}/stack.env
DEPLOY_DIR=${DEPLOY_DIR}
COMPOSE_FILE=${DEPLOY_DIR}/compose.yaml
DB_SUBNET=${DB_SUBNET}
CADDY_APP_IP=${CADDY_APP_IP}
EOF
chmod 0600 "$TEST_ROOT/paths.env"

printf '%s\n' "$TEST_ROOT/paths.env"
