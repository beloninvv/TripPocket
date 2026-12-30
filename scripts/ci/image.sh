#!/bin/sh
# Only remove untagged images built for this invocation. A cancelled build
# can reach the daemon before Buildx writes its ID file.
ci_remove_image() (
  label=$1
  iidfile=$2
  worker=${3:-}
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
  for attempt in 1 2 3 4; do
    owner=$(docker image inspect --format "$format" "$image") || exit 1
    if [ "$owner" != "0 ${label#*=}" ]; then
      echo "Refusing to remove tagged or unrelated image $image" >&2
      exit 1
    fi
    status=0
    error=$(docker image rm --no-prune "$image" 2>&1 >/dev/null) || status=$?
    [ -z "$error" ] || printf '%s\n' "$error" >&2
    [ "$status" != 0 ] || exit 0

    # Classic Docker can still hold the image after --rm hides the worker
    # from docker ps. Retry only that conflict with our confirmed worker.
    [ "$attempt" -lt 4 ] && [ "${label%%=*}" = trippocket.ci.run ] &&
      [ "${#worker}" = 64 ] || exit "$status"
    case "$worker" in *[!0-9a-f]*) exit "$status" ;; esac
    # Match the entire diagnostic so a second error cannot trigger a retry.
    conflict="Error response from daemon: conflict: unable to delete $(printf '%.12s' "$digest")"
    conflict="$conflict (must be forced) - image is being used by stopped container"
    case "$error" in
      "$conflict $worker"|"$conflict $(printf '%.12s' "$worker")") ;;
      *) exit "$status" ;;
    esac
    sleep 1 || exit "$status"
  done
)
