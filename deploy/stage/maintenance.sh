#!/bin/bash
set -euo pipefail
cd /opt/trippocket-stage/deploy
export COMPOSE_EXTRA_FILE=stage/compose.yaml
bash scripts/backup-once.sh
bash scripts/prune-backups.sh
bash scripts/prune-auth.sh
