#!/bin/sh
# Run only from an operator shell. Stream HTML over SSH to a private local file,
# never into the public app directory or an API route.
set -eu
if [ "$#" -ne 0 ] || [ -t 1 ]; then
  echo 'Redirect stdout to a private HTML file outside the web root (umask 077).' >&2
  exit 2
fi
cd "$(dirname "$0")/.."
set -- docker compose --env-file "${COMPOSE_ENV_FILE:-compose.env}" -f "${COMPOSE_FILE:-compose.yaml}"
if [ -n "${COMPOSE_EXTRA_FILE:-}" ]; then set -- "$@" -f "$COMPOSE_EXTRA_FILE"; fi
exec "$@" run --rm --no-deps -T migrate dist/cli/admin.js metrics report
