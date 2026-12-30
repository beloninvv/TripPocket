#!/bin/sh
# Sourced by the two Bash runners and the POSIX deploy fixtures.
CI_POSTGRES_IMAGE=postgres:16.16-bookworm@sha256:13549a9e842d6c688c77087e518976f54fa998fb961eeb642e9f86ff0af27caa

ci_container_id() {
  case "$1" in
    *[!0-9a-f]*) return 1 ;;
  esac
  [ "${#1}" = 64 ]
}

ci_postgres_owned() {
  ci_container_id "$1" || return 1
  owner=$(docker inspect --type container --format \
    '{{.Id}} {{index .Config.Labels "trippocket.ci.postgres"}}' "$1") || return 1
  [ "$owner" = "$1 ${pg_label#*=}" ]
}

ci_postgres_remove() {
  # If the CLI was interrupted before returning the ID, the daemon may
  # still be registering the container when the first lookup runs.
  retries=0
  ci_container_id "$cid" || retries=3
  while :; do
    candidate=$(docker ps -aq --no-trunc --filter "label=$pg_label") || return 1
    [ -z "$candidate" ] || break
    [ "$retries" -gt 0 ] || return 0
    retries=$((retries - 1))
    sleep 1 || return 1
  done
  # Reject ambiguous matches and verify the exact ID and label before removal.
  if ci_container_id "$cid" && [ "$candidate" != "$cid" ]; then return 1; fi
  ci_postgres_owned "$candidate" || return 1
  docker rm -f "$candidate" >/dev/null || return 1
  remaining=$(docker ps -aq --no-trunc --filter "label=$pg_label") || return 1
  [ -z "$remaining" ]
}

ci_postgres_cleanup() {
  status=$?
  trap - EXIT
  trap '' HUP INT TERM
  if [ -n "$pg_label" ] && ! ci_postgres_remove; then
    echo "Failed to clean up disposable PostgreSQL. Check Docker label $pg_label." >&2
    status=1
  fi
  if [ -n "$worker_tmp" ]; then
    docker exec "$TRIPPOCKET_CI_WORKER" rm -rf -- "$worker_tmp" || status=1
  fi
  rm -rf -- "$pg_tmp" || status=1
  exit "$status"
}

ci_postgres_local_docker() {
  endpoint=${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')} || return 1
  case "$endpoint" in
    unix:///*) [ -S "${endpoint#unix://}" ] || { echo 'Missing local Docker socket.' >&2; return 1; } ;;
    *) echo 'Local Docker socket required.' >&2; return 1 ;;
  esac
  # A named context can take precedence over DOCKER_HOST. Pin the verified socket.
  unset DOCKER_CONTEXT
  export DOCKER_HOST="$endpoint"
}

ci_postgres_validate_worker() {
  ci_postgres_local_docker || return 1
  ci_container_id "${TRIPPOCKET_CI_WORKER:-}" || { echo 'Full CI worker ID required.' >&2; return 1; }
  case "${TRIPPOCKET_CI_RUN:-}" in
    *[!0-9a-f]*|'') echo 'Invalid CI run ID.' >&2; return 1 ;;
  esac
  [ "${#TRIPPOCKET_CI_RUN}" = 32 ] || { echo 'Full CI run ID required.' >&2; return 1; }
  # Browsers need a live interface when switching back online. Cross-check
  # both sides of the attachment so only this run's worker owns the bridge.
  network_name="trippocket-ci-$TRIPPOCKET_CI_RUN"
  network_info=$(docker network inspect --format \
    '{{.Id}} {{.Name}} {{.Driver}} {{.Internal}} {{index .Labels "trippocket.ci.run"}}{{range $id, $_ := .Containers}} {{$id}}{{end}}' \
    "$network_name") || return 1
  network_id=${network_info%% *}
  if ! ci_container_id "$network_id" ||
     [ "$network_info" != "$network_id $network_name bridge false $TRIPPOCKET_CI_RUN $TRIPPOCKET_CI_WORKER" ]; then
    echo 'Expected a dedicated TripPocket CI bridge with this worker only.' >&2
    return 1
  fi

  worker_info=$(docker inspect --type container --format \
    '{{.Id}} {{.State.Running}} {{index .Config.Labels "trippocket.ci"}} {{index .Config.Labels "trippocket.ci.run"}} {{.Config.WorkingDir}}
{{.HostConfig.NetworkMode}}{{range $name, $net := .NetworkSettings.Networks}} {{$name}} {{$net.NetworkID}}{{end}}
{{if or .HostConfig.PublishAllPorts .HostConfig.PortBindings .Mounts}}bound{{end}}{{range .NetworkSettings.Ports}}{{if .}}published{{end}}{{end}}' \
    "$TRIPPOCKET_CI_WORKER") || return 1
  expected="$TRIPPOCKET_CI_WORKER true worker $TRIPPOCKET_CI_RUN /work
$network_name $network_name $network_id"
  [ "$worker_info" = "$expected" ] || {
    echo 'Expected a TripPocket CI worker for this run with one network, no mounts or published ports.' >&2
    return 1
  }
}

ci_postgres_init() {
  if [ "${TRIPPOCKET_CI_WORKER+x}" = x ] || [ "${TRIPPOCKET_CI_RUN+x}" = x ]; then
    ci_postgres_validate_worker
  else
    ci_postgres_local_docker
  fi

  unset DATABASE_URL MIGRATION_DATABASE_URL ADMIN_DATABASE_URL TEST_DATABASE_URL TEST_MIGRATION_DATABASE_URL
  unset SYNC_WRAPPING_KEY_FILE SYNC_NEXT_KEY_FILE
  export ENV_FILE=/dev/null
  cid=
  pg_label=
  worker_tmp=
  pg_tmp=$(mktemp -d)
  trap ci_postgres_cleanup EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
}

ci_postgres_start() {
  roles_script=$1
  POSTGRES_PASSWORD=$(openssl rand -hex 32)
  TRIPPOCKET_APP_PASSWORD=$(openssl rand -hex 32)
  TRIPPOCKET_MIGRATOR_PASSWORD=$(openssl rand -hex 32)
  export POSTGRES_PASSWORD TRIPPOCKET_APP_PASSWORD TRIPPOCKET_MIGRATOR_PASSWORD
  if [ "${GITHUB_ACTIONS:-}" = true ]; then
    printf '::add-mask::%s\n' "$POSTGRES_PASSWORD" "$TRIPPOCKET_APP_PASSWORD" "$TRIPPOCKET_MIGRATOR_PASSWORD"
  fi

  if [ -n "${TRIPPOCKET_CI_WORKER:-}" ]; then
    set -- --network "container:$TRIPPOCKET_CI_WORKER" "$CI_POSTGRES_IMAGE" -c listen_addresses=127.0.0.1
  else
    set -- -p 127.0.0.1::5432 "$CI_POSTGRES_IMAGE"
  fi
  nonce=$(openssl rand -hex 16)
  pg_label="trippocket.ci.postgres=$nonce"
  cid=$(docker run --rm --detach --label "$pg_label" \
    --tmpfs /var/lib/postgresql/data:rw,size=768m \
    -e POSTGRES_PASSWORD -e TRIPPOCKET_APP_PASSWORD -e TRIPPOCKET_MIGRATOR_PASSWORD \
    "$@")
  ci_postgres_owned "$cid" || { echo 'Unexpected database container.' >&2; exit 1; }
  attempts=0
  until docker exec "$cid" pg_isready -q -h 127.0.0.1 -U postgres; do
    attempts=$((attempts + 1))
    [ "$attempts" -lt 60 ] || { echo 'PostgreSQL did not start.' >&2; exit 1; }
    sleep 1
  done
  docker exec -i -e POSTGRES_USER=postgres "$cid" sh -eu < "$roles_script"
  bind=127.0.0.1:5432
  if [ -z "${TRIPPOCKET_CI_WORKER:-}" ]; then
    bind=$(docker port "$cid" 5432/tcp)
    case "$bind" in
      127.0.0.1:[0-9]*) ;;
      *) echo 'Unexpected database listener.' >&2; exit 1 ;;
    esac
    port=${bind#*:}
    case "$port" in
      *[!0-9]*|0*|??????*) echo 'Invalid database port.' >&2; exit 1 ;;
    esac
    [ "$port" -le 65535 ] || { echo 'Invalid database port.' >&2; exit 1; }
  fi
  export TEST_DATABASE_URL="postgres://trippocket_app:$TRIPPOCKET_APP_PASSWORD@$bind/trippocket_test"
  export TEST_MIGRATION_DATABASE_URL="postgres://trippocket_migrator:$TRIPPOCKET_MIGRATOR_PASSWORD@$bind/trippocket_test"
  unset POSTGRES_PASSWORD TRIPPOCKET_APP_PASSWORD TRIPPOCKET_MIGRATOR_PASSWORD
}
