#!/bin/sh
# Map Docker secret files to the environment variables expected by the
# scripts and by restic. Never echo a secret.
set -eu

if [ -f /run/secrets/restic_password ]; then
  RESTIC_PASSWORD="$(cat /run/secrets/restic_password)"
  export RESTIC_PASSWORD
fi

if [ -f /run/secrets/trippocket_backup_password ]; then
  TRIPPOCKET_BACKUP_PASSWORD="$(cat /run/secrets/trippocket_backup_password)"
  export TRIPPOCKET_BACKUP_PASSWORD
fi

if [ -f /run/secrets/postgres_admin_password ]; then
  POSTGRES_ADMIN_PASSWORD="$(cat /run/secrets/postgres_admin_password)"
  export POSTGRES_ADMIN_PASSWORD
fi

# Optional S3/B2/REST credentials come from the host-owned raw backup env file.

case "${1:-backup}" in
  backup|prune|restore-data|ops-check)
    exec "/usr/local/bin/${1}.sh"
    ;;
  *)
    exec "$@"
    ;;
esac
