#!/bin/sh
# Compose can reuse unlabelled volumes by name, including inactive profiles.
# Require an unused prefix before startup and only our own volumes at teardown.
project_volumes_safe() {
  volumes=$(docker volume ls -q --filter "name=${PROJECT}_") || return 1
  [ -n "$volumes" ] || return 0
  [ "$stack_started" = yes ] || return 1
  owned=$(docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT") || return 1
  for volume in $volumes; do
    printf '%s\n' "$owned" | grep -Fxq "$volume" || return 1
  done
}

cleanup_stack() {
  result=$?
  trap - EXIT
  trap '' HUP INT TERM
  failed=0
  if [ "$stack_started" = yes ]; then
    set -- -v
    if ! project_volumes_safe; then
      echo "Cannot confirm ownership of all $PROJECT volumes. Preserving them." >&2
      failed=1
      set --
    fi
    dc --profile tunnel --profile maintenance --profile restore --profile remote \
      down "$@" --remove-orphans >/dev/null || failed=1
    for tag in "$PROJECT-server:local" "$PROJECT-backup:local"; do
      if image=$(docker image ls --quiet "$tag"); then
        [ -n "$image" ] || continue
        owner=$(docker image inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "$tag") || owner=
        if [ "$owner" = "$PROJECT" ]; then
          docker image rm "$tag" >/dev/null || failed=1
        else
          echo "Refusing to remove unrelated image $tag" >&2
          failed=1
        fi
      else
        failed=1
      fi
    done
  fi
  rm -rf "$TEST_ROOT" || failed=1
  if [ "$failed" != 0 ]; then
    echo "Failed to clean up disposable project $PROJECT" >&2
    if [ "$result" = 0 ]; then result=1; fi
  fi
  exit "$result"
}

stack_started=no
trap cleanup_stack EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
project_volumes_safe || die "Cannot reserve volume names for $PROJECT"
for kind in container volume network; do
  flags=-q
  if [ "$kind" = container ]; then flags=-aq; fi
  existing=$(docker "$kind" ls "$flags" --filter "label=com.docker.compose.project=$PROJECT")
  [ -z "$existing" ] || die "Compose project already in use: $PROJECT"
done
for tag in "$PROJECT-server:local" "$PROJECT-backup:local"; do
  existing=$(docker image ls --quiet "$tag")
  [ -z "$existing" ] || die "Image tag already in use: $tag"
done
stack_started=yes
