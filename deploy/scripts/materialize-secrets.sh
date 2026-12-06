#!/bin/sh
# Root-only, network-free bootstrap. Source files keep their operator-owned
# 0600 permissions. Consumers receive only their own files in Linux volumes.
set -eu
umask 077

install_group() {
  directory=$1
  owner=$2
  shift 2
  mkdir -p "$directory"
  for name in "$@"; do
    test -s "/run/secrets/$name"
    temporary="$directory/.$name.tmp"
    cp "/run/secrets/$name" "$temporary"
    chown "$owner:$owner" "$temporary"
    chmod 0600 "$temporary"
    mv -f "$temporary" "$directory/$name"
  done
  chown "$owner:$owner" "$directory"
  chmod 0700 "$directory"
}

install_group /output/postgres 999 database_ca postgres_admin_password \
  trippocket_app_password trippocket_migrator_password trippocket_backup_password
install_group /output/migrator 10001 database_ca \
  trippocket_app_password trippocket_migrator_password
install_group /output/runtime 10001 database_ca trippocket_app_password
install_group /output/backup 999 database_ca trippocket_backup_password restic_password
install_group /output/restore 999 database_ca postgres_admin_password restic_password
