#!/bin/bash
# Manual recovery drill for the Mac repository. Never connect to the LAN database.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../server"
base="$HOME/Library/Application Support/TripPocketBackup"
key="$HOME/Library/Application Support/TripPocketKeys/TripPocket-HomeServer-v1.bin"
ref=${1:-latest}
if (( $# > 1 )) || [[ "$ref" != latest && ! "$ref" =~ ^[0-9a-f]{8,64}$ ]]; then
  echo 'Usage: verify-protected.sh [latest|local-snapshot-id]' >&2
  exit 2
fi
# Pin the local Desktop socket, even when the operator normally uses remote Docker.
unset DOCKER_CONTEXT DOCKER_HOST
socket="$HOME/.docker/run/docker.sock"
[[ -S "$socket" ]] || { echo 'Start Docker Desktop on this Mac first.' >&2; exit 1; }
d() { docker --host "unix://$socket" "$@"; }
repo() { restic --no-cache -r "$base/repo" --password-file "$base/keys/mac" "$@"; }
snapshot=$(repo snapshots --host trippocket --tag trippocket-db-v1 --path /trippocket.dump --json |
  python3 -c '
import json, re, sys
rows = json.load(sys.stdin)
ref = sys.argv[1]
if ref == "latest":
    rows = sorted(rows, key=lambda row: row["time"])[-1:]
else:
    rows = [row for row in rows if row["id"].startswith(ref)]
if len(rows) != 1 or not re.fullmatch("[a-f0-9]{64}", rows[0]["id"]):
    sys.exit("Missing or ambiguous Mac snapshot")
print(rows[0]["id"])' "$ref")
echo "Checking Mac snapshot ${snapshot:0:8}"
npm run build
pg=postgres:16-alpine
node_image=node:22.23.5-bookworm-slim
d image inspect "$pg" "$node_image" >/dev/null
export POSTGRES_PASSWORD TRIPPOCKET_APP_PASSWORD TRIPPOCKET_MIGRATOR_PASSWORD
POSTGRES_PASSWORD=$(openssl rand -hex 24)
TRIPPOCKET_APP_PASSWORD=$(openssl rand -hex 24)
TRIPPOCKET_MIGRATOR_PASSWORD=$(openssl rand -hex 24)
export DATABASE_URL="postgres://trippocket_app:$TRIPPOCKET_APP_PASSWORD@127.0.0.1:5432/trippocket_test"
export MIGRATION_DATABASE_URL="postgres://trippocket_migrator:$TRIPPOCKET_MIGRATOR_PASSWORD@127.0.0.1:5432/trippocket_test"
cid=$(d run --pull never --network none --log-driver none --rm -d \
  --tmpfs /var/lib/postgresql/data:rw -e POSTGRES_PASSWORD -e TRIPPOCKET_APP_PASSWORD \
  -e TRIPPOCKET_MIGRATOR_PASSWORD -v "$PWD/docker/init:/docker-entrypoint-initdb.d:ro" "$pg")
trap 'd rm -f "$cid" >/dev/null' EXIT
trap 'exit 1' INT TERM HUP
for i in {1..30}; do
  if d exec "$cid" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then break; fi
  sleep 1
done
# Only share private loopback. No host ports, Docker socket or backup directory.
nodejob() {
  d run --pull never --rm -i --network "container:$cid" --log-driver none --cap-drop ALL \
    --security-opt no-new-privileges --read-only --user 10001:10001 -w /app \
    -v "$PWD/dist:/app/dist:ro" -v "$PWD/migrations:/app/migrations:ro" \
    -v "$PWD/node_modules:/app/node_modules:ro" -e NODE_ENV=test -e DATABASE_SSL_MODE=disable \
    -e ENV_FILE=/dev/null -e DATABASE_URL -e MIGRATION_DATABASE_URL "$node_image" node "$@"
}
nodejob dist/db/migrate-cli.js < /dev/null | tail -1
# pg_restore errors can include the contents of a row.
if ! repo dump "$snapshot" /trippocket.dump | d exec -i "$cid" pg_restore -U postgres \
  --data-only --single-transaction --exit-on-error --no-owner --no-privileges \
  -d trippocket_test 2>/dev/null; then
  echo 'Snapshot stream or isolated restore failed.' >&2
  exit 1
fi
# The separate key goes straight to the verifier, never to PostgreSQL or restic.
node --input-type=module -e '
  import { readWrappingKey } from "./dist/sync/protection.js";
  process.stdout.write(readWrappingKey(process.argv[1]));
' "$key" | nodejob --input-type=module -e '
  import { readFileSync } from "node:fs";
  import { randomBytes } from "node:crypto";
  import { Pool } from "pg";
  import { verifyStorage } from "./dist/sync/verify.js";
  import { StorageProtectionError, assertStorageMode } from "./dist/sync/protection.js";
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const key = readFileSync(0);
    if (key.length !== 32) throw Error();
    const counts = await verifyStorage(pool, key, "trippocket_test");
    for (const invalid of [null, randomBytes(32)]) {
      try { await assertStorageMode(pool, invalid); }
      catch (error) {
        if (error instanceof StorageProtectionError) continue;
        throw error;
      }
      throw Error();
    }
    console.log("Verified protected history and key rejection", counts);
  } catch {
    console.error("Protected history verification failed. Check snapshot format and key.");
    process.exitCode = 1;
  } finally { await pool.end(); }
'
