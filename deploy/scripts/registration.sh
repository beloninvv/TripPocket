#!/bin/sh
# Admin-only enrollment control. Read the verified owner's email from stdin,
# never a command-line argument, HTTP request or the PWA.
set -eu
cd "$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
case "${1:-}" in
  open) test "$#" -eq 2 && test ! -t 0 || {
    echo 'Usage: registration.sh open https://host < verified-owner-email-file' >&2
    exit 2
  } ;;
  close|status) test "$#" -eq 1 || exit 2 ;;
  *) echo 'Usage: registration.sh status | close | open https://host' >&2; exit 2 ;;
esac
run_admin() {
  docker compose --env-file "${COMPOSE_ENV_FILE:-compose.env}" -f "${COMPOSE_FILE:-compose.yaml}" \
    ${COMPOSE_EXTRA_FILE:+-f "$COMPOSE_EXTRA_FILE"} run --rm --no-deps -T migrate dist/cli/admin.js registration "$@"
}
run_admin "$@"
