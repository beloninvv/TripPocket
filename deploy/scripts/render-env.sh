#!/bin/sh
# Render the service env files consumed by Compose. Secrets stay in 0600 files
# under deploy/secrets/ and are never printed. Fails closed on obvious
# placeholders so production validation is not bypassed.
set -eu
umask 077

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
DEPLOY_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
ENV_FILE="$DEPLOY_DIR/.env"
SECRETS_DIR="$DEPLOY_DIR/secrets"

if [ ! -f "$ENV_FILE" ]; then
  echo "deploy/.env is missing; run scripts/generate-secrets.sh first" >&2
  exit 2
fi

# Operator values are literal single lines, never shell code or interpolated
# dotenv expressions. Generated env files use Compose's `format: raw`.
python3 - "$ENV_FILE" <<'PY'
import re, sys
seen = set()
for line in open(sys.argv[1], encoding='utf-8').read().splitlines():
    if not line.strip() or line.lstrip().startswith('#'):
        continue
    match = re.fullmatch(r'([A-Z][A-Z0-9_]*)=([^\x00-\x1f\x7f]*)', line)
    if not match or match[1] in seen:
        sys.exit('Invalid or duplicate configuration entry; use literal KEY=value lines')
    seen.add(match[1])
PY

get() {
  grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2-
}

require() {
  value="$(get "$1" || true)"
  if [ -z "$value" ]; then
    echo "missing $1 in deploy/.env" >&2
    exit 2
  fi
  printf '%s' "$value"
}

is_placeholder() {
  case "$1" in
    ""|CHANGE_ME*|*CHANGE_ME*|*change_me*|*example*|*EXAMPLE*) return 0 ;;
    *) return 1 ;;
  esac
}

PUBLIC_ORIGIN="$(require PUBLIC_ORIGIN)"
PUBLIC_HOSTNAME="$(require PUBLIC_HOSTNAME)"
SMTP_HOST="$(require SMTP_HOST)"
SMTP_FROM="$(require SMTP_FROM)"
TURNSTILE_SITE_KEY="$(require TURNSTILE_SITE_KEY)"
TURNSTILE_SECRET_KEY="$(require TURNSTILE_SECRET_KEY)"

case "$PUBLIC_ORIGIN" in
  https://*) ;;
  * ) echo "PUBLIC_ORIGIN must be an https origin" >&2; exit 2 ;;
esac
if is_placeholder "$PUBLIC_ORIGIN" || is_placeholder "$SMTP_HOST" \
   || is_placeholder "$TURNSTILE_SITE_KEY" || is_placeholder "$TURNSTILE_SECRET_KEY"; then
  echo "operator fields still contain placeholders; fill deploy/.env before rendering" >&2
  exit 2
fi

if [ "https://$PUBLIC_HOSTNAME" != "$PUBLIC_ORIGIN" ]; then
  echo "PUBLIC_HOSTNAME must match PUBLIC_ORIGIN without a trailing slash" >&2
  exit 2
fi

for secret_file in \
  postgres_admin_password trippocket_app_password trippocket_migrator_password \
  trippocket_backup_password restic_password better_auth_secret tls/ca.crt; do
  if [ ! -s "$SECRETS_DIR/$secret_file" ]; then
    echo "missing deploy/secrets/$secret_file; run scripts/generate-secrets.sh" >&2
    exit 2
  fi
done

APP_PASSWORD="$(cat "$SECRETS_DIR/trippocket_app_password")"
MIGRATOR_PASSWORD="$(cat "$SECRETS_DIR/trippocket_migrator_password")"
AUTH_SECRET="$(cat "$SECRETS_DIR/better_auth_secret")"

SMTP_PORT="$(get SMTP_PORT || true)"; SMTP_PORT="${SMTP_PORT:-587}"
SMTP_SECURE="$(get SMTP_SECURE || true)"; SMTP_SECURE="${SMTP_SECURE:-false}"
SMTP_REQUIRE_TLS="$(get SMTP_REQUIRE_TLS || true)"; SMTP_REQUIRE_TLS="${SMTP_REQUIRE_TLS:-true}"
SMTP_REJECT_UNAUTHORIZED="$(get SMTP_REJECT_UNAUTHORIZED || true)"; SMTP_REJECT_UNAUTHORIZED="${SMTP_REJECT_UNAUTHORIZED:-true}"
SMTP_USER="$(get SMTP_USER || true)"
SMTP_PASS="$(get SMTP_PASS || true)"
SMTP_REPLY_TO="$(get SMTP_REPLY_TO || true)"
TURNSTILE_EXPECTED_ACTION="$(get TURNSTILE_EXPECTED_ACTION || true)"; TURNSTILE_EXPECTED_ACTION="${TURNSTILE_EXPECTED_ACTION:-trippocket-otp}"
CADDY_APP_IP="$(get CADDY_APP_IP || true)"; CADDY_APP_IP="${CADDY_APP_IP:-172.28.30.10}"
RESTIC_REPOSITORY="$(get RESTIC_REPOSITORY || true)"; RESTIC_REPOSITORY="${RESTIC_REPOSITORY:-/backup/repo}"
RESTIC_KEEP_DAILY="$(get RESTIC_KEEP_DAILY || true)"; RESTIC_KEEP_DAILY="${RESTIC_KEEP_DAILY:-7}"
RESTIC_KEEP_WEEKLY="$(get RESTIC_KEEP_WEEKLY || true)"; RESTIC_KEEP_WEEKLY="${RESTIC_KEEP_WEEKLY:-4}"
RESTIC_BACKUP_HOST="$(get RESTIC_BACKUP_HOST || true)"; RESTIC_BACKUP_HOST="${RESTIC_BACKUP_HOST:-trippocket}"
RESTIC_BACKUP_TAG="$(get RESTIC_BACKUP_TAG || true)"; RESTIC_BACKUP_TAG="${RESTIC_BACKUP_TAG:-trippocket-db-v1}"

RUNTIME="$SECRETS_DIR/runtime.env"
MIGRATOR="$SECRETS_DIR/migrator.env"
BACKUP="$SECRETS_DIR/backup.env"

cat > "$RUNTIME" <<EOF
NODE_ENV=production
HOST=0.0.0.0
PORT=8787
PUBLIC_ORIGIN=$PUBLIC_ORIGIN
LOG_LEVEL=info
AUTH_TEST_MODE=false
DATABASE_URL=postgres://trippocket_app:$APP_PASSWORD@postgres:5432/trippocket?sslmode=verify-full
DATABASE_SSL_MODE=verify-full
DATABASE_SSL_CA_PATH=/run/secrets/database_ca
DATABASE_POOL_MAX=10
DATABASE_CONNECTION_TIMEOUT_MS=5000
DATABASE_STATEMENT_TIMEOUT_MS=5000
BETTER_AUTH_SECRET=$AUTH_SECRET
SMTP_HOST=$SMTP_HOST
SMTP_PORT=$SMTP_PORT
SMTP_SECURE=$SMTP_SECURE
SMTP_REQUIRE_TLS=$SMTP_REQUIRE_TLS
SMTP_REJECT_UNAUTHORIZED=$SMTP_REJECT_UNAUTHORIZED
SMTP_USER=$SMTP_USER
SMTP_PASS=$SMTP_PASS
SMTP_FROM=$SMTP_FROM
SMTP_REPLY_TO=$SMTP_REPLY_TO
TURNSTILE_SITE_KEY=$TURNSTILE_SITE_KEY
TURNSTILE_SECRET_KEY=$TURNSTILE_SECRET_KEY
TURNSTILE_EXPECTED_HOSTNAME=$PUBLIC_HOSTNAME
TURNSTILE_EXPECTED_ACTION=$TURNSTILE_EXPECTED_ACTION
TURNSTILE_TIMEOUT_MS=5000
TRUSTED_PROXY_CIDRS=$CADDY_APP_IP/32
ALLOW_PUBLIC_BIND=true
OTP_COOLDOWN_SECONDS=60
OTP_EMAIL_HOURLY_LIMIT=5
OTP_IP_HOURLY_LIMIT=20
OTP_GLOBAL_DAILY_LIMIT=200
OTP_VERIFY_WINDOW_SECONDS=900
OTP_VERIFY_EMAIL_MAX=5
OTP_VERIFY_IP_MAX=30
OTP_MIN_RESPONSE_MS=250
OTP_HTTP_WINDOW_SECONDS=60
OTP_HTTP_IP_LIMIT=30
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

cat > "$MIGRATOR" <<EOF
NODE_ENV=production
DATABASE_URL=postgres://trippocket_app:$APP_PASSWORD@postgres:5432/trippocket?sslmode=verify-full
MIGRATION_DATABASE_URL=postgres://trippocket_migrator:$MIGRATOR_PASSWORD@postgres:5432/trippocket?sslmode=verify-full
DATABASE_SSL_MODE=verify-full
DATABASE_SSL_CA_PATH=/run/secrets/database_ca
DATABASE_POOL_MAX=2
DATABASE_CONNECTION_TIMEOUT_MS=5000
DATABASE_STATEMENT_TIMEOUT_MS=60000
EOF

cat > "$BACKUP" <<EOF
PGHOST=postgres
PGPORT=5432
PGDATABASE=trippocket
PGUSER=trippocket_backup
PGSSLMODE=verify-full
PGSSLROOTCERT=/run/secrets/database_ca
RESTIC_REPOSITORY=$RESTIC_REPOSITORY
RESTIC_PASSWORD_FILE=/run/secrets/restic_password
RESTIC_CACHE_DIR=/tmp/restic-cache
RESTIC_KEEP_DAILY=$RESTIC_KEEP_DAILY
RESTIC_KEEP_WEEKLY=$RESTIC_KEEP_WEEKLY
RESTIC_BACKUP_HOST=$RESTIC_BACKUP_HOST
RESTIC_BACKUP_TAG=$RESTIC_BACKUP_TAG
TZ=UTC
EOF

# These files are read by Compose on the host, never by a mismatched container
# uid. Keep provider credentials in this one consumer-specific environment.
for key in AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_DEFAULT_REGION RESTIC_REST_USERNAME RESTIC_REST_PASSWORD; do
  value="$(get "$key" || true)"
  if [ -n "$value" ]; then
    printf '%s=%s\n' "$key" "$value" >> "$BACKUP"
  fi
done

chmod 0600 "$RUNTIME" "$MIGRATOR" "$BACKUP"
# Docker must never parse the operator's literal credentials as dotenv syntax.
# Its interpolation file contains only structural settings used by Compose.
python3 - "$ENV_FILE" "$DEPLOY_DIR/compose.env" "$DEPLOY_DIR/compose.yaml" <<'PY'
import os, re, sys
values = {}
for line in open(sys.argv[1], encoding='utf-8').read().splitlines():
    if line and not line.lstrip().startswith('#') and '=' in line:
        key, value = line.split('=', 1)
        values[key] = value
allowed = set(re.findall(r'\$\{([A-Z][A-Z_0-9]*)', open(sys.argv[3]).read()))
allowed -= {'RESTORE_CONFIRM', 'RESTORE_SNAPSHOT', 'RESTORE_TARGET_DATABASE',
            'RESTORE_ALLOW_PRODUCTION', 'TARGET_DATABASE'}
allowed.add('COMPOSE_PROFILES')
with open(sys.argv[2], 'w', encoding='utf-8') as output:
    os.chmod(sys.argv[2], 0o600)
    for key in sorted(allowed & values.keys()):
        value = values[key]
        if any(c in value for c in '$\'"#'):
            sys.exit('Structural Compose values cannot contain dotenv quoting/interpolation characters')
        output.write(f'{key}={value}\n')
PY
echo "service env files rendered (secrets not displayed)" >&2
