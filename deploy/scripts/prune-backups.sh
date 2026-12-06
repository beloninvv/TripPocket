#!/bin/sh
# Apply restic retention (7 daily / 4 weekly) and a sampled integrity check.
set -eu
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
DEPLOY_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
cd "$DEPLOY_DIR"

COMPOSE_ENV_FILE="${COMPOSE_ENV_FILE:-compose.env}"
COMPOSE_FILE="${COMPOSE_FILE:-compose.yaml}"

if [ -n "${COMPOSE_EXTRA_FILE:-}" ]; then
  exec docker compose --env-file "$COMPOSE_ENV_FILE" -f "$COMPOSE_FILE" \
    -f "$COMPOSE_EXTRA_FILE" --profile maintenance run --rm --no-deps prune
fi
exec docker compose --env-file "$COMPOSE_ENV_FILE" -f "$COMPOSE_FILE" \
  --profile maintenance run --rm --no-deps prune
