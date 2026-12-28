#!/bin/bash
# Invoked only by the pilot socket. This unit accepts no request parameters.
set -euo pipefail
exec </dev/null
[[ $# == 0 ]] || exit 2
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
unset COMPOSE_FILE COMPOSE_ENV_FILE COMPOSE_EXTRA_FILE COMPOSE_PROFILES
cd /opt/trippocket/deploy
test "$(grep -c '^COMPOSE_PROJECT_NAME=' compose.env)" = 1
grep -qx 'COMPOSE_PROJECT_NAME=trippocket-pilot' compose.env
export COMPOSE_PROJECT_NAME=trippocket-pilot
compose=(docker compose --env-file compose.env -f compose.yaml)
# Verify both the intended model and the running database before exporting.
# The model can contain secrets. Never print it, even on failure.
"${compose[@]}" config --format json | python3 -I -B -c '
import json, sys
model = json.load(sys.stdin)
migrate = model["services"]["migrate"]
if (model["name"] != "trippocket-pilot"
        or model["volumes"]["postgres_data"]["name"] != "trippocket-pilot_postgres_data"
        or model["networks"]["db"]["name"] != "trippocket-pilot_db"
        or set(migrate["networks"]) != {"db"}
        or migrate["image"] != "trippocket-pilot-server:local"):
    sys.exit("Unexpected pilot stack")'
pg=$("${compose[@]}" ps -q postgres)
[[ "$pg" =~ ^[0-9a-f]{12,64}$ ]] || exit 1
volume=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' "$pg")
[[ "$volume" == trippocket-pilot_postgres_data ]] || exit 1
./scripts/metrics-report.sh
printf '\nTRIPPOCKET-PILOT-REPORT-COMPLETE\n'
