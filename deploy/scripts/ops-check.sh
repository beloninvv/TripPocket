#!/bin/sh
# Operator health check. Uses only local Docker, curl and OpenSSL; no paid
# monitoring service and no external request beyond the local edge.
#
#   deploy/scripts/ops-check.sh
#
# Exit code 1 means at least one check failed. Cron/systemd timers can call this
# and mail the output to the operator.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
DEPLOY_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
cd "$DEPLOY_DIR"

get() {
  [ -f .env ] || return 0
  grep -E "^$1=" .env | tail -n 1 | cut -d= -f2-
}

PORT="$(get CADDY_HTTP_PORT || true)"
PORT="${PORT:-8080}"

echo "== containers =="
docker compose --env-file compose.env ps

echo "== caddy liveness =="
curl -fsS --max-time 5 "http://127.0.0.1:${PORT}/healthz" >/dev/null
echo "healthz ok"

echo "== api readiness =="
docker compose --env-file compose.env exec -T api node -e \
  "fetch('http://127.0.0.1:8787/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" \
  >/dev/null
echo "readyz ok"

echo "== database certificate =="
"$SCRIPT_DIR/check-db-tls.sh"

echo "== disk =="
df -P "$DEPLOY_DIR" | awk 'NR==1 || NR==2'
echo "host root:"
df -P / | awk 'NR==2'

echo "== database, restic repository, backup age =="
if ! docker compose --env-file compose.env --profile maintenance run --rm --no-deps ops-check; then
  echo "ops check failed" >&2
  exit 1
fi

echo "ops-check ok"
