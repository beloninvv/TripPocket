#!/bin/sh
# Shared helpers for the disposable deploy tests. Every test only touches its
# own Compose project, volumes and temporary directory.
set -eu

REPO_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
DEPLOY_DIR="$REPO_ROOT/deploy"
COMPOSE_FILE="$DEPLOY_DIR/compose.yaml"
TEST_OVERRIDE="$DEPLOY_DIR/tests/fixtures/compose.test.yaml"
TEST_BASE="$DEPLOY_DIR/tests/.tmp"
. "$REPO_ROOT/scripts/ci/postgres.sh"
POSTGRES_IMAGE="$CI_POSTGRES_IMAGE"
CURL_IMAGE="${CURL_IMAGE:-curlimages/curl:8.16.0}"
ALPINE_IMAGE="${ALPINE_IMAGE:-alpine:3.22.2}"

info() {
  printf '== %s\n' "$*"
}

die() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

dc() {
  docker compose --env-file "$STACK_ENV" \
    -f "$COMPOSE_FILE" \
    -f "$TEST_OVERRIDE" \
    -p "$PROJECT" "$@"
}

assert_eq() {
  actual=$1
  expected=$2
  label=$3
  if [ "$actual" != "$expected" ]; then
    die "$label: expected [$expected], got [$actual]"
  fi
  printf 'ok: %s\n' "$label"
}

assert_contains() {
  haystack=$1
  needle=$2
  label=$3
  case "$haystack" in
    *"$needle"*) printf 'ok: %s\n' "$label" ;;
    *) die "$label: missing [$needle]" ;;
  esac
}

assert_not_contains() {
  haystack=$1
  needle=$2
  label=$3
  case "$haystack" in
    *"$needle"*) die "$label: found forbidden [$needle]" ;;
    *) printf 'ok: %s\n' "$label" ;;
  esac
}

assert_file_absent() {
  [ ! -e "$1" ] || die "expected $1 to be absent"
}

container_field() {
  service=$1
  format=$2
  id=$(dc ps -q "$service")
  [ -n "$id" ] || die "no container for $service"
  docker inspect -f "$format" "$id"
}
