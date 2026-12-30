#!/usr/bin/env bash
# Run only trusted revisions: the deploy tests use the host's local Docker daemon.
set -euo pipefail

# Load the runner itself from the selected revision. Nothing after this bootstrap
# is sourced from the working tree, even when the index differs from disk.
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  case "$#:${1:-}" in
    0:) ref=HEAD ;;
    1:--staged) ref= ;;
    *) echo 'Usage: bash scripts/ci.sh [--staged]' >&2; exit 2 ;;
  esac
  CDPATH= cd -- "$(dirname -- "$0")/.."
  # /tmp resolves to Docker Desktop's shared /private/tmp on macOS. Avoid
  # arbitrary TMPDIRs and whitespace in Compose paths.
  exec env -i PATH="$PATH" HOME="$HOME" GITHUB_ACTIONS="${GITHUB_ACTIONS:-false}" \
    BASE_SHA="${BASE_SHA:-}" DOCKER_HOST="${DOCKER_HOST:-}" DOCKER_CONTEXT="${DOCKER_CONTEXT:-}" \
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_ALLOW_PROTOCOL= \
    GIT_NO_REPLACE_OBJECTS=1 GIT_NO_LAZY_FETCH=1 GIT_TERMINAL_PROMPT=0 \
    bash --noprofile --norc -euo pipefail -c '
      runner=$(git rev-parse --verify "$1:scripts/ci.sh") || {
        echo "scripts/ci.sh must be present in the selected Git snapshot." >&2
        exit 1
      }
      tmp=$(mktemp -d "$(cd /tmp && pwd -P)/trippocket-ci.XXXXXXXXXX")
      trap "rm -rf -- \"$tmp\"" EXIT
      git cat-file blob "$runner" > "$tmp/ci.sh"
      source "$tmp/ci.sh"
      run_ci "$1"
    ' ci "$ref"
fi

fail() { echo "$*" >&2; exit 1; }

snapshot() {
  local ref=$1 head entry path
  [[ $(git rev-parse --is-shallow-repository) == false ]] || fail 'Full Git history required.'
  head=$(git rev-parse --verify 'HEAD^{commit}')
  if [[ -z $BASE_SHA ]]; then
    [[ $GITHUB_ACTIONS != true ]] || fail 'GitHub Actions requires BASE_SHA.'
    if git show-ref --verify --quiet refs/remotes/origin/main; then
      BASE_SHA=$(git merge-base "$head" refs/remotes/origin/main) ||
        fail 'No common history with origin/main. Set BASE_SHA to the full base commit.'
    elif [[ $(git symbolic-ref --quiet HEAD) == refs/heads/main ]]; then
      BASE_SHA=$head
    else
      fail 'Missing origin/main. Set BASE_SHA to the full base commit.'
    fi
    if [[ $BASE_SHA == "$head" ]]; then
      BASE_SHA=$(git rev-parse --verify "$head^") || fail 'No parent commit. Set BASE_SHA.'
    fi
  fi
  [[ $BASE_SHA =~ ^[0-9a-f]{40}$ ]] && git cat-file -e "$BASE_SHA^{commit}" &&
    git merge-base --is-ancestor "$BASE_SHA" "$head" || fail 'BASE_SHA must identify a commit in HEAD history.'

  if [[ $ref == HEAD ]]; then
    echo 'Checking HEAD only. Staged, unstaged and untracked changes are excluded.'
    git ls-tree -rz --format='%(objectmode) %(objectname) 0%x09%(path)' "$head" > "$tmp/entries"
  else
    echo 'Checking the staged index. Unstaged and untracked changes are excluded.'
    git -c core.fsmonitor=false ls-files --stage -z > "$tmp/entries"
  fi
  printf 'HEAD=%s BASE_SHA=%s\n' "$head" "$BASE_SHA"

  # Transfer reachable history and (for --staged) just the extra index blobs.
  # No remote, alternates, credential helpers, hooks, reflogs or other branches.
  printf '%s\n' "$head" > "$tmp/revisions"
  shopt -s nocasematch
  while IFS= read -r -d '' entry; do
    [[ ${entry%%$'\t'*} =~ ^100(644|755)\ ([0-9a-f]{40})\ 0$ ]] ||
      fail 'Conflicted index, symlinks and submodules are unsupported.'
    if [[ -z $ref ]]; then printf '%s\n' "${BASH_REMATCH[2]}" >> "$tmp/revisions"; fi
    path=/${entry#*$'\t'}
    case "$path" in
      */.local/*|*/deploy/secrets/*|*/deploy/compose.env|*/claude.md)
        fail 'Private configuration in the selected Git snapshot.' ;;
      */.env.example) ;;
      */.env|*/.env.*)
        fail 'Private configuration in the selected Git snapshot.' ;;
    esac
  done < "$tmp/entries"
  shopt -u nocasematch

  git init --quiet --template= "$tmp/work"
  git pack-objects --revs --stdout < "$tmp/revisions" |
    git -C "$tmp/work" index-pack --stdin >/dev/null
  cd "$tmp/work"
  # Avoid generating a new reflog with the host's username and hostname.
  git -c core.logAllRefUpdates=false update-ref --no-deref HEAD "$head"
  git update-index -z --index-info < "$tmp/entries"
  [[ $(git rev-parse --verify :scripts/ci.sh) == "$runner" ]] || fail 'Runner changed during snapshot.'
  git checkout-index --all
}

local_docker() {
  local endpoint plugin
  endpoint=${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}
  [[ $endpoint == unix:///* && -S ${endpoint#unix://} ]] || fail 'A local Docker Unix socket is required.'
  unset DOCKER_CONTEXT
  export DOCKER_HOST="$endpoint" COMPOSE_DISABLE_ENV_FILE=1
  # Docker Desktop installs Compose and Buildx under HOME. Keep only the CLI
  # plugins, not the user's registry credentials, proxies or remote builders.
  mkdir -p "$tmp/home/.docker/cli-plugins"
  for plugin in docker-compose docker-buildx; do
    if [[ -x "$HOME/.docker/cli-plugins/$plugin" ]]; then
      ln -s "$HOME/.docker/cli-plugins/$plugin" "$tmp/home/.docker/cli-plugins/$plugin"
    fi
  done
  export HOME="$tmp/home" TMPDIR="$tmp" ENV_FILE=/dev/null CI=true
  docker compose version
}

check_worker_network() {
  local network=$1 member=${2:-} info
  info=$(docker network inspect --format \
    '{{.Name}} {{index .Labels "trippocket.ci.run"}} {{.Driver}} {{.Internal}}{{range $id, $_ := .Containers}} {{$id}}{{end}}' \
    "$network") || return 1
  [[ $info == "$worker_network ${worker_label#*=} bridge false${member:+ $member}" ]]
}

remove_worker_network() {
  local id
  [[ -n ${worker_network:-} ]] || return 0
  # A signal can interrupt network create before it returns the ID.
  id=$(docker network ls -q --no-trunc --filter "label=$worker_label") || return 1
  [[ -n $id ]] || return 0
  [[ $id =~ ^[0-9a-f]{64}$ && $id == "${worker_network_id:-$id}" ]] || return 1
  check_worker_network "$id" || return 1
  docker network rm "$id" >/dev/null || return 1
  id=$(docker network ls -q --no-trunc --filter "label=$worker_label") || return 1
  [[ -z $id ]]
}

stop_worker() {
  local id=$1 info
  [[ $id =~ ^[0-9a-f]{64}$ && $id == "${TRIPPOCKET_CI_WORKER:-$id}" ]] || return 1
  info=$(docker inspect --type container --format \
    '{{.Id}} {{index .Config.Labels "trippocket.ci"}} {{index .Config.Labels "trippocket.ci.run"}} {{.State.Status}}' \
    "$id") || return 1
  case "$info" in
    "$id worker ${worker_label#*=} running") docker stop --time 10 "$id" >/dev/null ;;
    "$id worker ${worker_label#*=} created"|"$id worker ${worker_label#*=} exited") ;;
    *) return 1 ;;
  esac
}

remove_worker() {
  local id attempt remaining
  # An interrupted docker run can return before the daemon lists the worker.
  for attempt in 1 2 3 4; do
    id=$(docker ps -aq --no-trunc --filter "label=$worker_label") || return 1
    [[ -z $id ]] || break
    [[ -z ${TRIPPOCKET_CI_WORKER:-} && $attempt -lt 4 ]] || return 0
    sleep 1 || return 1
  done
  stop_worker "$id" || return 1
  # Wait for explicit removal before releasing the image. Docker's automatic
  # removal can outlast docker stop when the writable layer is large.
  docker rm "$id" >/dev/null || return 1
  remaining=$(docker ps -aq --no-trunc --filter "label=$worker_label") || return 1
  [[ -z $remaining ]] || return 1
  printf '%s\n' "$id"
}

cleanup() {
  local status=$? failed=0 removed_worker worker_clean=0
  trap - EXIT
  trap '' HUP INT TERM
  if [[ -n ${worker_label:-} ]]; then
    if removed_worker=$(remove_worker); then
      worker_clean=1
    else
      echo "Could not verify removal of worker $worker_label. Keeping its image." >&2
      failed=1
    fi
    remove_worker_network || failed=1
    if (( worker_clean )); then
      ci_remove_image "$worker_label" "$tmp/worker.iid" "$removed_worker" || failed=1
    fi
  fi
  cd / || failed=1
  rm -rf -- "$tmp" && [[ ! -e $tmp ]] || failed=1
  if (( failed )); then
    echo "Cleanup failed. Check $tmp and Docker label ${worker_label:-none}." >&2
    if (( status == 0 )); then status=1; fi
  fi
  exit "$status"
}

step() {
  local title=$1 start=$SECONDS
  shift
  if [[ $GITHUB_ACTIONS == true ]]; then printf '::group::%s\n' "$title"; else printf '\n== %s\n' "$title"; fi
  "$@"
  printf '%s completed in %ss\n' "$title" "$((SECONDS - start))"
  if [[ $GITHUB_ACTIONS == true ]]; then echo '::endgroup::'; fi
}

start_worker() {
  local node_version image run_id network_id
  node_version=$(cat .nvmrc)
  [[ $node_version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'Expected x.y.z in .nvmrc.'
  source scripts/ci/image.sh
  run_id=$(openssl rand -hex 16)
  [[ $run_id =~ ^[0-9a-f]{32}$ ]] || fail 'Invalid Docker run ID.'
  worker_label="trippocket.ci.run=$run_id"
  image=$(docker build --quiet --label "$worker_label" --iidfile "$tmp/worker.iid" \
    --build-arg NODE_VERSION="$node_version" - < scripts/ci/Dockerfile)
  [[ $image =~ ^sha256:[0-9a-f]{64}$ ]] || fail 'Invalid Docker image ID.'
  # Browsers need a default route to exercise real online/offline transitions.
  worker_network="trippocket-ci-$run_id"
  network_id=$(docker network create --driver bridge --label "$worker_label" "$worker_network")
  [[ $network_id =~ ^[0-9a-f]{64}$ ]] || fail 'Invalid Docker network ID.'
  worker_network_id=$network_id
  TRIPPOCKET_CI_WORKER=$(docker run --init -d --shm-size=1g --security-opt=no-new-privileges \
    --add-host open.er-api.com:127.0.0.1 --add-host challenges.cloudflare.com:127.0.0.1 \
    --network "$worker_network" --label trippocket.ci=worker --label "$worker_label" -w /work "$image" sleep infinity)
  [[ $TRIPPOCKET_CI_WORKER =~ ^[0-9a-f]{64}$ ]] || fail 'Invalid Docker worker ID.'
  check_worker_network "$worker_network_id" "$TRIPPOCKET_CI_WORKER" || fail 'Expected a dedicated CI network.'
  export TRIPPOCKET_CI_WORKER
  export TRIPPOCKET_CI_RUN="${worker_label#*=}"
  docker cp "$PWD/." "$TRIPPOCKET_CI_WORKER:/work/"
  # Docker Desktop can preserve the Mac UID on .git. Match the worker's UID
  # without disabling Git's repository ownership checks.
  docker exec "$TRIPPOCKET_CI_WORKER" chown -R 0:0 /work
}

run_ci() {
  trap cleanup EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  umask 022
  snapshot "$1"
  local_docker
  step 'Build Linux worker' start_worker
  step 'Check history, secrets and dependencies' docker exec -e BASE_SHA="$BASE_SHA" \
    "$TRIPPOCKET_CI_WORKER" bash scripts/ci/checks.sh prepare
  check_worker_network "$worker_network_id" "$TRIPPOCKET_CI_WORKER" || fail 'Unexpected CI network membership.'
  step 'Lint, test, build and scan artifacts' docker exec -e BASE_SHA="$BASE_SHA" \
    "$TRIPPOCKET_CI_WORKER" bash scripts/ci/checks.sh verify
  docker cp "$TRIPPOCKET_CI_WORKER:/work/dist-web-pilot" .
  step 'PostgreSQL, sync and browser tests' bash scripts/ci-postgres.sh
  TEST_REAL_WEB_BUNDLE=1 step 'Deploy, Caddy and backup tests' bash deploy/tests/scripts/run-all.sh
  step 'Protected restore' bash server/scripts/test-protected-restore.sh
}
