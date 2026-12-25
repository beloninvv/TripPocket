#!/bin/bash
# Keep the LAN overrides and the read-only key mount when recreating the API.
set -euo pipefail
cd /opt/trippocket-stage/deploy
export TRIPPOCKET_KEY_PATH=/etc/trippocket-stage/keys/v1.bin
test -f "$TRIPPOCKET_KEY_PATH" && test ! -L "$TRIPPOCKET_KEY_PATH" || exit 1
[[ $(stat -c '%u:%a:%s' "$TRIPPOCKET_KEY_PATH") == 10001:400:32 ]]
compose=(docker compose --env-file compose.env -f compose.yaml -f stage/compose.yaml
  -f compose.protected.yaml)
# A fresh copy of the LAN template would silently select the old data volume.
volume=$("${compose[@]}" config --format json | python3 -c '
import json, sys
model = json.load(sys.stdin)
pg = model["volumes"]["postgres_data"]
if model["name"] != "trippocket-stage" or not pg.get("external"):
    sys.exit("Missing protected LAN volume override")
print(pg["name"])')
[[ "$volume" =~ ^trippocket-stage_encrypted_[0-9]{14}$ ]]
docker volume inspect "$volume" >/dev/null
exec "${compose[@]}" "$@"
