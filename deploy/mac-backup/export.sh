#!/bin/bash
# Called by root after successful stage maintenance. Export ciphertext only.
set -euo pipefail
umask 077
out=/var/lib/trippocket-export
repo=$(docker volume inspect trippocket-stage_backup_repo --format '{{.Mountpoint}}')
state=$(docker volume inspect trippocket-stage_backup_state --format '{{.Mountpoint}}')
exec 9>"$state/backup.lock"
flock -w 30 9
test -s "$state/last-success-epoch"
test -s "$repo/config"
install -d -o root -g serveradmin -m 0750 "$out"
tmp=$(mktemp "$out/.repo.XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT
tar -C "$repo" -cf "$tmp" config keys snapshots index data
chgrp serveradmin "$tmp"
chmod 0640 "$tmp"
mv -f "$tmp" "$out/repo.tar"
