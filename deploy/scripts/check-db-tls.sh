#!/bin/sh
# Verify the PostgreSQL server certificate chain, SAN and expiry.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
DEPLOY_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
TLS_DIR="$DEPLOY_DIR/secrets/tls"

if [ ! -s "$TLS_DIR/ca.crt" ] || [ ! -s "$TLS_DIR/server.crt" ] || [ ! -s "$TLS_DIR/server.key" ]; then
  echo "database TLS material is missing; run scripts/generate-secrets.sh" >&2
  exit 1
fi

openssl verify -CAfile "$TLS_DIR/ca.crt" "$TLS_DIR/server.crt" >/dev/null
openssl x509 -in "$TLS_DIR/server.crt" -noout -ext subjectAltName \
  | grep -q 'DNS:postgres' \
  || { echo "server certificate is missing DNS:postgres SAN" >&2; exit 1; }

# Fail if the certificate expires within 30 days.
if ! openssl x509 -in "$TLS_DIR/server.crt" -noout -checkend 2592000 >/dev/null; then
  echo "database server certificate expires within 30 days; rotate it" >&2
  openssl x509 -in "$TLS_DIR/server.crt" -noout -enddate >&2
  exit 1
fi

echo "database TLS certificate ok"
openssl x509 -in "$TLS_DIR/server.crt" -noout -enddate
