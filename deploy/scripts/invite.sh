#!/bin/sh
# Invitation management through the server's admin CLI, as the migration role.
# add admits or unblocks an address. remove blocks it even with signup open.
#
#   deploy/scripts/invite.sh add alice@users.noreply.github.com --note family
#   deploy/scripts/invite.sh list
#   deploy/scripts/invite.sh remove alice@users.noreply.github.com
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
DEPLOY_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
cd "$DEPLOY_DIR"

COMPOSE_ENV_FILE="${COMPOSE_ENV_FILE:-compose.env}"
COMPOSE_FILE="${COMPOSE_FILE:-compose.yaml}"

if [ "$#" -lt 1 ]; then
  echo "usage: $0 add <email> [--note <text>] [--by <text>] | remove <email> | list" >&2
  exit 2
fi

if [ -n "${COMPOSE_EXTRA_FILE:-}" ]; then
  exec docker compose --env-file "$COMPOSE_ENV_FILE" -f "$COMPOSE_FILE" \
    -f "$COMPOSE_EXTRA_FILE" run --rm --no-deps migrate \
    dist/cli/admin.js invite "$@"
fi
exec docker compose --env-file "$COMPOSE_ENV_FILE" -f "$COMPOSE_FILE" \
  run --rm --no-deps migrate dist/cli/admin.js invite "$@"
