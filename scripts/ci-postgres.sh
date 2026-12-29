#!/usr/bin/env bash
# Only a disposable, loopback-only local container. Never reuse a developer DB.
set -euo pipefail
cd "$(dirname "$0")/.."
test -s dist-web-pilot/service-worker.js || { echo 'Build the PWA first.' >&2; exit 1; }
endpoint=${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}
[[ $endpoint == unix://* ]] || { echo 'Local Docker socket required.' >&2; exit 1; }
# A named context can take precedence over DOCKER_HOST. Pin the verified socket.
unset DOCKER_CONTEXT
export DOCKER_HOST="$endpoint"

unset DATABASE_URL MIGRATION_DATABASE_URL ADMIN_DATABASE_URL TEST_DATABASE_URL TEST_MIGRATION_DATABASE_URL
unset PWA_IMPORT_FILE PWA_UPGRADE_FROM PWA_AUTOUPDATE PWA_RESPONSIVE PWA_WEBAUTHN PWA_HISTORY
unset PWA_CONFLICTS PWA_SIGNUP PWA_HANDOFF PWA_RECOVERY PWA_DAILY PWA_GUIDE
export ENV_FILE=/dev/null PWA_BROWSER=chrome
POSTGRES_PASSWORD=$(openssl rand -hex 32)
TRIPPOCKET_APP_PASSWORD=$(openssl rand -hex 32)
TRIPPOCKET_MIGRATOR_PASSWORD=$(openssl rand -hex 32)
export POSTGRES_PASSWORD TRIPPOCKET_APP_PASSWORD TRIPPOCKET_MIGRATOR_PASSWORD
if [[ ${GITHUB_ACTIONS:-} == true ]]; then
  printf '::add-mask::%s\n' "$POSTGRES_PASSWORD" "$TRIPPOCKET_APP_PASSWORD" "$TRIPPOCKET_MIGRATOR_PASSWORD"
fi

container=$(docker run --rm --detach -p 127.0.0.1::5432 \
  --tmpfs /var/lib/postgresql/data:rw,size=768m \
  -e POSTGRES_PASSWORD -e TRIPPOCKET_APP_PASSWORD -e TRIPPOCKET_MIGRATOR_PASSWORD \
  postgres:16-alpine@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d)
trap 'docker stop --time 10 "$container" >/dev/null' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
for ((i = 0; i < 60; i++)); do
  if docker exec "$container" pg_isready -q -h 127.0.0.1 -U postgres; then break; fi
  sleep 1
done
docker exec "$container" pg_isready -h 127.0.0.1 -U postgres
docker exec -i -e POSTGRES_USER=postgres "$container" sh -eu < server/docker/init/00-roles.sh
bind=$(docker port "$container" 5432/tcp)
[[ $bind =~ ^127\.0\.0\.1:[0-9]+$ ]] || { echo 'Unexpected database listener.' >&2; exit 1; }
export TEST_DATABASE_URL="postgres://trippocket_app:$TRIPPOCKET_APP_PASSWORD@$bind/trippocket_test"
export TEST_MIGRATION_DATABASE_URL="postgres://trippocket_migrator:$TRIPPOCKET_MIGRATOR_PASSWORD@$bind/trippocket_test"
unset POSTGRES_PASSWORD TRIPPOCKET_APP_PASSWORD TRIPPOCKET_MIGRATOR_PASSWORD

# These suites migrate and clear the same schema. Keep them serial.
npm --prefix server run test:integration
npm run test:sync:e2e
npm run test:web:e2e
for browser in chrome webkit; do
  echo "Checking entry, history and mobile layouts in $browser"
  PWA_BROWSER=$browser PWA_DAILY=1 npm run test:web:e2e
  PWA_BROWSER=$browser PWA_HISTORY=1 npm run test:web:e2e
  PWA_BROWSER=$browser PWA_RESPONSIVE=1 npm run test:web:e2e
done
