#!/usr/bin/env bash
# Full CLI and data-only restore check. All credentials, ports and databases
# belong to one temporary loopback-only PG instance. Never read server/.env.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
npm run build
export POSTGRES_PASSWORD TRIPPOCKET_APP_PASSWORD TRIPPOCKET_MIGRATOR_PASSWORD
POSTGRES_PASSWORD=$(openssl rand -hex 21)
TRIPPOCKET_APP_PASSWORD=$(openssl rand -hex 23)
TRIPPOCKET_MIGRATOR_PASSWORD=$(openssl rand -hex 24)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
cid=$(docker run --rm -d --tmpfs /var/lib/postgresql/data:rw -e POSTGRES_PASSWORD -e TRIPPOCKET_APP_PASSWORD -e TRIPPOCKET_MIGRATOR_PASSWORD -p 127.0.0.1::5432 -v "$PWD/docker/init:/docker-entrypoint-initdb.d:ro" postgres:16-alpine)
trap 'docker rm -f "$cid" >/dev/null 2>&1 || true; rm -rf -- "$tmp"' EXIT
port=$(docker port "$cid" 5432/tcp|cut -d: -f2)
for i in {1..30}; do
  if docker exec "$cid" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then break; fi
  sleep 1
done
[[ "$port" =~ ^[0-9]+$ ]] || exit 1
export TEST_DATABASE_URL="postgres://trippocket_app:$TRIPPOCKET_APP_PASSWORD@127.0.0.1:$port/trippocket_test"
export TEST_MIGRATION_DATABASE_URL="postgres://trippocket_migrator:$TRIPPOCKET_MIGRATOR_PASSWORD@127.0.0.1:$port/trippocket_test"
export DATABASE_URL="$TEST_DATABASE_URL" MIGRATION_DATABASE_URL="$TEST_MIGRATION_DATABASE_URL" ADMIN_DATABASE_URL="$TEST_MIGRATION_DATABASE_URL" DATABASE_SSL_MODE=disable NODE_ENV=test ENV_FILE=/dev/null
export SYNC_NEXT_KEY_FILE="$tmp/first"
openssl rand 32 > "$SYNC_NEXT_KEY_FILE"
# Upgrade a realistic 011 database before checking a fresh restore. Do not
# assume existing pilot accounts enrolled in the old optional tracker.
mkdir "$tmp/old"
cp migrations/00[1-9]_*.sql migrations/01[01]_*.sql "$tmp/old/"
OLD_SCHEMA="$tmp/old" node --input-type=module <<'JS'
import { runMigrations } from './dist/db/migrate.js';
import assert from 'node:assert/strict';
const result = await runMigrations({ connectionString: process.env.MIGRATION_DATABASE_URL,
  sslMode: 'disable', sslCaPath: null, migrationsDir: process.env.OLD_SCHEMA });
assert.equal(result.applied.length, 11);
JS
docker exec -i "$cid" psql -U postgres -d trippocket_test -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO "user"(id,name,email) VALUES ('restore-user','test','restore@example.test'),
  ('excluded','test','off@example.test'), ('probe','test','smoke@trippocket.test');
INSERT INTO allowed_emails(email) SELECT email FROM "user";
INSERT INTO product_metrics_consent(owner_id, since)
  SELECT id, (now() AT TIME ZONE 'Europe/Moscow')::date - 1 FROM "user" WHERE id <> 'restore-user';
INSERT INTO product_metrics_days(owner_id,day) SELECT owner_id,since FROM product_metrics_consent;
SQL
node dist/db/migrate-cli.js
docker exec -i "$cid" psql -U postgres -d trippocket_test -v ON_ERROR_STOP=1 <<'SQL'
DO $$
BEGIN
  IF (SELECT count(*) FROM trippocket_pilot_report()) <> 2
     OR EXISTS (SELECT 1 FROM trippocket_pilot_report() WHERE registration IS NOT NULL)
     OR EXISTS (SELECT 1 FROM product_metrics_consent WHERE owner_id='probe')
     OR (SELECT count(*) FROM product_metrics_days WHERE owner_id='excluded') <> 1
     OR EXISTS (SELECT 1 FROM product_metrics_days WHERE owner_id='restore-user') THEN
    RAISE EXCEPTION 'Incorrect membership, historical backfill or lost legacy day on upgrade';
  END IF;
END $$;
INSERT INTO product_metrics_events (owner_id, delivery, day, platform, kind)
  VALUES ('restore-user', gen_random_uuid(), (now() AT TIME ZONE 'Europe/Moscow')::date, 'ios', 'expense');
SQL
node dist/cli/admin.js metrics erase off@example.test
echo "Upgraded 011, enrolled invited accounts without backfill and excluded probe"
node --input-type=module <<'JS'
import { Pool } from 'pg';
import { pushOperations } from './dist/sync/service.js';
import { normalizeOperation } from './dist/sync/entities.js';

const db = new Pool({ connectionString: process.env.DATABASE_URL });
const changes = Array.from({ length: 150 }, (_, i) => normalizeOperation({
  operationId: 'op' + i, entity: 'spheres', key: 's', baseVersion: String(i), kind: 'put',
  data: {
    name: 'PRIVATE_RESTORE_MARKER_' + i, icon: null, monthly_limit: '12345.670',
    daily_limit: null, is_default: false, sort_order: 0,
  },
}));
for (let i = 0; i < changes.length; i += 75) {
  await pushOperations(db, 'restore-user', changes.slice(i, i + 75), null);
}
await db.end();
JS
node dist/cli/protect-sync.js enable --dry-run
node dist/cli/protect-sync.js enable --apply
export SYNC_WRAPPING_KEY_FILE="$SYNC_NEXT_KEY_FILE" SYNC_NEXT_KEY_FILE="$tmp/second"
openssl rand 32 > "$SYNC_NEXT_KEY_FILE"
node dist/cli/protect-sync.js rotate --apply
docker exec "$cid" createdb -U postgres -O trippocket_migrator trippocket_test_restored
export DATABASE_URL="${TEST_DATABASE_URL}_restored" MIGRATION_DATABASE_URL="${TEST_MIGRATION_DATABASE_URL}_restored" ADMIN_DATABASE_URL="${TEST_MIGRATION_DATABASE_URL}_restored"
node dist/db/migrate-cli.js
docker exec "$cid" pg_dump -U postgres -d trippocket_test --format=custom --data-only \
  --no-owner --no-privileges --exclude-table-data=public.schema_migrations \
  --exclude-table='public.product_metrics_*' \
  | docker exec -i "$cid" pg_restore -U postgres --data-only --single-transaction \
      --exit-on-error --no-owner --no-privileges -d trippocket_test_restored
[[ "$(docker exec "$cid" psql -U postgres -d trippocket_test_restored -tAc \
  'SELECT (SELECT count(*) FROM product_metrics_consent) + (SELECT count(*) FROM product_metrics_days) + (SELECT count(*) FROM product_metrics_events)')" = 0 ]]
[[ "$(docker exec "$cid" psql -U postgres -d trippocket_test_restored -tAc \
  "SELECT count(*) FROM account_metrics_exclusions WHERE owner_id='excluded'")" = 1 ]]
echo "Restored operator exclusion, no usage history or generation"
docker exec "$cid" pg_dump -U postgres --data-only trippocket_test_restored | awk '/PRIVATE_RESTORE_MARKER/{n++} END{if(n) exit 1;print "No plaintext marker in logical dump"}'
node --input-type=module <<'JS'
import { Pool } from 'pg';
import { pullChanges } from './dist/sync/service.js';
import { readWrappingKey, StorageProtectionError } from './dist/sync/protection.js';
import assert from 'node:assert/strict';

const db = new Pool({ connectionString: process.env.DATABASE_URL });
const read = (key) => pullChanges(db, 'restore-user', 0n, 200, key);
await assert.rejects(read(null), StorageProtectionError);
await assert.rejects(read(readWrappingKey(process.env.SYNC_WRAPPING_KEY_FILE)), StorageProtectionError);
const restored = await read(readWrappingKey(process.env.SYNC_NEXT_KEY_FILE));
assert.equal(restored.changes.length, 150);
restored.changes.forEach(({ data }, i) => {
  assert.equal(data.name, 'PRIVATE_RESTORE_MARKER_' + i);
  assert.equal(data.monthly_limit, '12345.670');
});
console.log('Restored all 150 versions, exact amounts, old and missing keys rejected');
await db.end();
JS
