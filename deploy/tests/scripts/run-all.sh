#!/bin/sh
# Run every automatable deploy check:
#   1. static Compose/Caddy/Dockerfile/secrets policy checks
#   2. a real Docker build and disposable production-like stack with TLS,
#      migrations, RLS, backup and restore
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
"$SCRIPT_DIR/test-static.sh"
"$SCRIPT_DIR/test-backup-failures.sh"
python3 "$SCRIPT_DIR/test-env-literals.py"
python3 "$SCRIPT_DIR/test-pilot.py"
python3 -B "$SCRIPT_DIR/test-funnel.py"
python3 "$SCRIPT_DIR/test-private-report.py"
python3 "$SCRIPT_DIR/test-analytics.py"
"$SCRIPT_DIR/test-analytics-install.sh"
python3 -B "$SCRIPT_DIR/../../monitor/test_monitor.py"
python3 -B "$SCRIPT_DIR/../../observability/test_panels.py"
if [ -n "${TRIPPOCKET_CI_WORKER:-}" ]; then
  . "$SCRIPT_DIR/../../../scripts/ci/postgres.sh"
  ci_postgres_validate_worker
  docker exec "$TRIPPOCKET_CI_WORKER" node /work/deploy/tests/scripts/test-kuma.cjs
else
  node "$SCRIPT_DIR/test-kuma.cjs"
fi
"$SCRIPT_DIR/test-stack.sh"
"$SCRIPT_DIR/test-protected-stack.sh"
echo "all deploy checks passed"
