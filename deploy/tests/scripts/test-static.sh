#!/bin/sh
# Static, Docker-daemon-free checks for the deploy package. Creates a throwaway
# Compose environment (no containers) so `docker compose config` can validate
# every secret/env path, then deletes only that environment.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$SCRIPT_DIR/lib.sh"

PATHS=$("$SCRIPT_DIR/setup-env.sh")
. "$PATHS"
SECRETS="$TEST_ROOT/secrets"
trap 'rm -rf "$TEST_ROOT"' EXIT INT TERM

CONFIG_JSON="$TEST_ROOT/compose-config.json"
dc --profile tunnel --profile maintenance --profile restore config --format json > "$CONFIG_JSON"

info "compose model"
python3 - "$CONFIG_JSON" "$PROJECT" <<'PY'
import json, sys

with open(sys.argv[1]) as handle:
    config = json.load(handle)
services = config["services"]

expected = {
    "volume-init", "postgres", "db-setup", "migrate", "backup-grants", "api",
    "caddy", "cloudflared", "backup", "prune", "ops-check", "restore-migrate",
    "restore-data", "restore-verify", "restore-api",
}
missing = expected - set(services)
if missing:
    raise SystemExit(f"missing services: {sorted(missing)}")

project = sys.argv[2]
local_builds = {
    "server": ("migrate", "api", "restore-migrate", "restore-api"),
    "backup": ("backup", "prune", "ops-check", "restore-data"),
}
for image, names in local_builds.items():
    for name in names:
        service = services[name]
        if service.get("image") != f"{project}-{image}:local":
            raise SystemExit(f"{name} must build the test project's {image} tag")
        if service.get("build", {}).get("labels", {}).get("trippocket.ci.stack") != project:
            raise SystemExit(f"{name} lacks the test project's trippocket.ci.stack build label")
print("ok: all local builds use project-specific tags and ownership labels")

def published(service):
    return [
        port for port in services[service].get("ports", [])
        if port.get("published")
    ]

for service in ("postgres", "api", "migrate", "db-setup", "backup"):
    if published(service):
        raise SystemExit(f"{service} must not publish a host port")
print("ok: postgres/api/migrate/db-setup/backup publish no host ports")

caddy_ports = published("caddy")
if len(caddy_ports) != 1:
    raise SystemExit(f"caddy must publish exactly one loopback port, got {caddy_ports}")
if caddy_ports[0].get("host_ip") != "127.0.0.1":
    raise SystemExit(f"caddy host bind must be 127.0.0.1, got {caddy_ports[0]}")
print("ok: caddy publishes only 127.0.0.1")

for name, service in services.items():
    if service.get("privileged"):
        raise SystemExit(f"{name} is privileged")
    for volume in service.get("volumes", []):
        source = volume.get("source", "")
        if "docker.sock" in source:
            raise SystemExit(f"{name} mounts the Docker socket")
print("ok: no privileged containers and no Docker socket")

for name in ("api", "caddy", "postgres", "backup"):
    service = services[name]
    if not service.get("read_only"):
        raise SystemExit(f"{name} root filesystem is writable")
    if "ALL" not in (service.get("cap_drop") or []):
        raise SystemExit(f"{name} does not drop ALL capabilities")
    if "no-new-privileges:true" not in (service.get("security_opt") or []):
        raise SystemExit(f"{name} lacks no-new-privileges")
    if not service.get("mem_limit"):
        raise SystemExit(f"{name} has no memory limit")
    if not service.get("pids_limit"):
        raise SystemExit(f"{name} has no pids limit")
print("ok: read_only, cap_drop ALL, no-new-privileges and limits")

if services["api"].get("user") != "10001:10001":
    raise SystemExit(f"api user is {services['api'].get('user')}")
if services["postgres"].get("user") != "999:999":
    raise SystemExit(f"postgres user is {services['postgres'].get('user')}")
print("ok: runtime users are non-root")

api_networks = set(services["api"].get("networks", {}))
if api_networks != {"app", "db", "egress"}:
    raise SystemExit(f"api networks are {sorted(api_networks)}")
if set(services["postgres"].get("networks", {})) != {"db"}:
    raise SystemExit("postgres must only join db")
if set(services["caddy"].get("networks", {})) != {"app", "edge"}:
    raise SystemExit("caddy must join app and edge only")
print("ok: network isolation")

for network in ("app", "db"):
    if not config["networks"][network].get("internal"):
        raise SystemExit(f"{network} must be internal")
print("ok: app and db networks are internal")
PY

info "server image"
grep -q '^USER 10001:10001$' "$REPO_ROOT/server/Dockerfile" || die "Dockerfile runtime user is not 10001"
grep -q 'npm ci --no-audit --no-fund' "$REPO_ROOT/server/Dockerfile" || die "Dockerfile does not use npm ci"
grep -q 'COPY --chown=root:root server/migrations ./migrations' "$REPO_ROOT/server/Dockerfile" || die "Dockerfile does not copy migrations"
grep -q 'test ! -d node_modules/tsx' "$REPO_ROOT/server/Dockerfile" || die "Dockerfile does not assert tsx is absent"
grep -q 'ARG NODE_IMAGE=node:22' "$REPO_ROOT/server/Dockerfile" || die "Dockerfile does not pin Node 22"
echo "ok: server Dockerfile is multi-stage, non-root and tsx-free"

info "build context exclusions"
for pattern in '.env' 'trippocket-import.json' 'claude.md' '.git' 'node_modules'; do
  grep -qF "$pattern" "$REPO_ROOT/.dockerignore" || die ".dockerignore is missing $pattern"
done
echo "ok: build context excludes secrets and local data"

info "caddy policy"
CADDY="$DEPLOY_DIR/Caddyfile"
grep -q 'Cross-Origin-Embedder-Policy require-corp' "$CADDY" || die "app COEP is missing"
grep -q 'Cross-Origin-Embedder-Policy unsafe-none' "$CADDY" || die "login COEP is missing"
grep -q 'https://open.er-api.com' "$CADDY" || die "app CSP is missing the rates provider"
grep -q 'wasm-unsafe-eval' "$CADDY" || die "app CSP is missing wasm-unsafe-eval"
grep -q 'challenges.cloudflare.com' "$CADDY" || die "login CSP is missing Turnstile"
if grep -q "'unsafe-eval'" "$CADDY"; then
  die "Caddy CSP enables general unsafe-eval"
fi
if grep -q 'reverse_proxy.*readyz' "$CADDY"; then
  die "Caddy proxies the internal readiness endpoint"
fi
echo "ok: COOP/COEP split, CSP and readiness policy"

info "secrets and TLS policy"
if grep -q '^SMTP_HOST=CHANGE_ME' "$DEPLOY_DIR/.env.example"; then
  echo "ok: example SMTP host is a placeholder"
else
  die "example SMTP host is not a placeholder"
fi
grep -q '^TURNSTILE_SECRET_KEY=CHANGE_ME' "$DEPLOY_DIR/.env.example" || die "example Turnstile key is not a placeholder"
grep -q 'hostssl all all' "$SECRETS/pg_hba.conf" || die "pg_hba has no hostssl rule"
grep -q 'hostnossl all all all.*reject' "$SECRETS/pg_hba.conf" || die "pg_hba does not reject unencrypted TCP"
echo "ok: no real secrets in git and TLS-only pg_hba"

info "pinned images and executable scripts"
if grep -Eq 'image:.*:latest' "$COMPOSE_FILE"; then
  die "compose uses a :latest tag"
fi
for script in "$DEPLOY_DIR"/scripts/*.sh "$DEPLOY_DIR"/backup/*.sh "$DEPLOY_DIR"/sql/init/*.sh "$DEPLOY_DIR"/tests/scripts/*.sh; do
  [ -x "$script" ] || die "$script is not executable"
done
echo "ok: pinned images and executable scripts"


info "optional protected API key mount"
KEY_PATH="$TEST_ROOT/test-wrapping-key"
TRIPPOCKET_KEY_PATH="$KEY_PATH" dc -f "$DEPLOY_DIR/compose.protected.yaml" \
  --profile restore --profile maintenance --profile tunnel config --format json > "$CONFIG_JSON"
python3 - "$CONFIG_JSON" "$KEY_PATH" <<'PY'
import json, sys

with open(sys.argv[1]) as handle:
    services = json.load(handle)["services"]
target = "/run/trippocket/wrapping.key"
for name, service in services.items():
    mounts = [v for v in service.get("volumes", []) if v.get("source") == sys.argv[2]]
    key = service.get("environment", {}).get("SYNC_WRAPPING_KEY_FILE")
    if name in ("api", "restore-api"):
        assert key == target and len(mounts) == 1, name
        assert mounts[0]["target"] == target and mounts[0]["read_only"], name
        assert any(v["target"] == "/run/secrets" for v in service["volumes"]), name
    else:
        assert not mounts and not key, name
assert "TARGET_DATABASE" in services["restore-api"]["environment"]
print("ok: only the API and restore API mount the read-only wrapping key")
PY

info "static checks passed"
