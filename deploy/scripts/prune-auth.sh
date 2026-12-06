#!/bin/sh
# Bounded auth-state retention using the server's own migration-005 function
# through the admin CLI. Runs as the migration role, never as the runtime role,
# and never as the PostgreSQL superuser.
#
# Each round deletes at most PRUNE_BATCH rows per table. If a large backlog
# exists the script repeats a bounded number of rounds, then exits successfully
# with a warning, so a maintenance timer can never lock the database for hours.
#
#   PRUNE_BATCH=5000 PRUNE_MAX_ROUNDS=20 deploy/scripts/prune-auth.sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
DEPLOY_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
cd "$DEPLOY_DIR"

COMPOSE_ENV_FILE="${COMPOSE_ENV_FILE:-compose.env}"
COMPOSE_FILE="${COMPOSE_FILE:-compose.yaml}"

dc() {
  if [ -n "${COMPOSE_EXTRA_FILE:-}" ]; then
    docker compose --env-file "$COMPOSE_ENV_FILE" -f "$COMPOSE_FILE" \
      -f "$COMPOSE_EXTRA_FILE" "$@"
  else
    docker compose --env-file "$COMPOSE_ENV_FILE" -f "$COMPOSE_FILE" "$@"
  fi
}

BATCH="${PRUNE_BATCH:-5000}"
MAX_ROUNDS="${PRUNE_MAX_ROUNDS:-20}"

case "$BATCH" in
  *[!0-9]*|'') echo "PRUNE_BATCH must be a positive integer" >&2; exit 2 ;;
esac
case "$MAX_ROUNDS" in
  *[!0-9]*|'') echo "PRUNE_MAX_ROUNDS must be a positive integer" >&2; exit 2 ;;
esac

round=0
while [ "$round" -lt "$MAX_ROUNDS" ]; do
  round=$((round + 1))
  output="$(dc run --rm --no-deps migrate \
    dist/cli/admin.js maintenance prune --batch "$BATCH")"
  printf '%s\n' "$output"
  total="$(printf '%s\n' "$output" | grep -o 'removed: [0-9][0-9]*' | awk '{s += $2} END {print s + 0}')"
  if [ "$total" -eq 0 ]; then
    echo "auth retention complete after $round round(s)" >&2
    exit 0
  fi
done

echo "auth retention stopped at the PRUNE_MAX_ROUNDS=$MAX_ROUNDS bound; run again to continue draining the backlog" >&2
