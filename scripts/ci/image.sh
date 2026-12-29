#!/bin/sh
# Only remove untagged images built for this invocation. A cancelled build
# can reach the daemon before Buildx writes its ID file.
ci_remove_image() (
  label=$1
  iidfile=$2
  if [ -s "$iidfile" ]; then
    image=$(cat "$iidfile") || exit 1
  else
    image=$(docker image ls --quiet --no-trunc --filter "label=$label") || exit 1
    [ -n "$image" ] || exit 0
  fi
  case "$image" in
    sha256:*) digest=${image#sha256:} ;;
    *) exit 1 ;;
  esac
  case "$digest" in *[!0-9a-f]*) exit 1 ;; esac
  [ "${#digest}" = 64 ] || exit 1
  format="{{len .RepoTags}} {{index .Config.Labels \"${label%%=*}\"}}"
  owner=$(docker image inspect --format "$format" "$image") || exit 1
  if [ "$owner" != "0 ${label#*=}" ]; then
    echo "Refusing to remove tagged or unrelated image $image" >&2
    exit 1
  fi
  docker image rm --no-prune "$image" >/dev/null
)
