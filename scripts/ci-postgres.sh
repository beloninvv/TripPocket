#!/usr/bin/env bash
# Only a disposable, loopback-only local container. Never reuse a developer DB.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/ci/postgres.sh
ci_postgres_init
unset PWA_IMPORT_FILE PWA_UPGRADE_FROM PWA_AUTOUPDATE PWA_RESPONSIVE PWA_WEBAUTHN PWA_HISTORY
unset PWA_CONFLICTS PWA_SIGNUP PWA_HANDOFF PWA_RECOVERY PWA_DAILY PWA_GUIDE
export PWA_BROWSER=chrome

run_suite() {
  if [[ -n ${TRIPPOCKET_CI_WORKER:-} ]]; then
    docker exec -w /work -e ENV_FILE -e TEST_DATABASE_URL -e TEST_MIGRATION_DATABASE_URL \
      -e PWA_BROWSER -e PWA_DAILY -e PWA_HISTORY -e PWA_RESPONSIVE "$TRIPPOCKET_CI_WORKER" npm "$@"
  else
    npm "$@"
  fi
}

if [[ -n ${TRIPPOCKET_CI_WORKER:-} ]]; then
  docker exec "$TRIPPOCKET_CI_WORKER" test -s /work/dist-web-pilot/service-worker.js
else
  test -s dist-web-pilot/service-worker.js || { echo 'Build the PWA first.' >&2; exit 1; }
fi
ci_postgres_start server/docker/init/00-roles.sh

# These suites migrate and clear the same schema. Keep them serial.
run_suite --prefix server run test:integration
run_suite run test:sync:e2e
run_suite run test:web:e2e
for browser in chrome webkit; do
  echo "Checking entry, history and mobile layouts in $browser"
  PWA_BROWSER=$browser PWA_DAILY=1 run_suite run test:web:e2e
  PWA_BROWSER=$browser PWA_HISTORY=1 run_suite run test:web:e2e
  PWA_BROWSER=$browser PWA_RESPONSIVE=1 run_suite run test:web:e2e
done

if [[ -n ${TRIPPOCKET_CI_WORKER:-} ]]; then
  # The dashboard fixture uses synthetic reports and a loopback Python server.
  for browser in chrome webkit; do
    docker exec -e "PWA_BROWSER=$browser" "$TRIPPOCKET_CI_WORKER" node --import tsx tests/browser/analytics.mjs
  done
fi
