#!/bin/sh
# Rotation procedure for the private database TLS material.
#
#   rotate-db-tls.sh server
#     Re-signs the PostgreSQL server certificate with the existing CA,
#     refreshes the TLS volume, and restarts PostgreSQL. API/migrator trust the
#     CA only, so they do not need to restart.
#
#   rotate-db-tls.sh ca
#     Replaces the CA and server certificate. API, migrator, backup and any
#     restore job must be recreated because Compose mounts the CA as a secret
#     snapshot. This causes a short database/API outage. Back up the old CA
#     first and keep it until every restic backup that may need it is retired.
#
# This never contacts an external service.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
DEPLOY_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
mode="${1:-}"

if [ "$mode" != "server" ] && [ "$mode" != "ca" ]; then
  echo "usage: $0 server|ca" >&2
  exit 2
fi

cd "$DEPLOY_DIR"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"

if [ "$mode" = "server" ]; then
  [ -d secrets/tls ] || { echo "run scripts/generate-secrets.sh first" >&2; exit 2; }
  cp secrets/tls/server.crt "secrets/tls/server.crt.bak.$stamp" 2>/dev/null || true
  cp secrets/tls/server.key "secrets/tls/server.key.bak.$stamp" 2>/dev/null || true
  "$SCRIPT_DIR/gen-db-tls.sh" --server-only
  # Re-copy the new key/cert into the PostgreSQL TLS volume, then restart.
  docker compose --env-file compose.env run --rm volume-init
  docker compose --env-file compose.env run --rm --no-deps secret-init
  docker compose --env-file compose.env restart postgres
  echo "server certificate rotated; PostgreSQL restarted" >&2
  exit 0
fi

# CA rotation: preserve the old CA under a dated directory before replacing it.
mkdir -p "secrets/ca-backup-$stamp"
chmod 0700 "secrets/ca-backup-$stamp"
cp secrets/ca/ca.key secrets/ca/ca.crt "secrets/ca-backup-$stamp/"
cp secrets/tls/server.crt secrets/tls/server.key "secrets/ca-backup-$stamp/" 2>/dev/null || true
"$SCRIPT_DIR/gen-db-tls.sh" --force
docker compose --env-file compose.env run --rm volume-init
docker compose --env-file compose.env run --rm --no-deps secret-init
docker compose --env-file compose.env up -d --force-recreate postgres
docker compose --env-file compose.env up -d --force-recreate api
docker compose --env-file compose.env run --rm migrate
echo "CA and server certificate rotated; old material in secrets/ca-backup-$stamp" >&2
echo "recreate/restart backup jobs so they read the new CA secret" >&2
