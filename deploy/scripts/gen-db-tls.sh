#!/bin/sh
# Generate (or rotate) the private database CA and the PostgreSQL server
# certificate. The CA private key is stored outside secrets/tls and is never
# mounted into the API or backup containers.
#
# Usage:
#   gen-db-tls.sh                # create CA and server cert if missing
#   gen-db-tls.sh --force        # rotate CA and server cert
#   gen-db-tls.sh --server-only  # rotate only the server cert, keep CA
set -eu
umask 077

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
DEPLOY_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
SECRETS_DIR="$DEPLOY_DIR/secrets"
CA_DIR="$SECRETS_DIR/ca"
TLS_DIR="$SECRETS_DIR/tls"

MODE="ensure"
case "${1:-}" in
  "" ) MODE="ensure" ;;
  --force ) MODE="force" ;;
  --server-only ) MODE="server" ;;
  * ) echo "usage: $0 [--force|--server-only]" >&2; exit 2 ;;
esac

mkdir -p "$CA_DIR" "$TLS_DIR"
chmod 0700 "$SECRETS_DIR" "$CA_DIR" "$TLS_DIR"

if [ "$MODE" = "force" ] || [ ! -s "$CA_DIR/ca.key" ] || [ ! -s "$CA_DIR/ca.crt" ]; then
  echo "generating database CA" >&2
  openssl genrsa -out "$CA_DIR/ca.key" 4096
  openssl req -x509 -new -nodes -sha256 -days 3650 \
    -key "$CA_DIR/ca.key" \
    -subj "/CN=TripPocket self-hosted database CA" \
    -out "$CA_DIR/ca.crt"
fi

if [ "$MODE" = "server" ] || [ "$MODE" = "force" ] || [ ! -s "$TLS_DIR/server.key" ] || [ ! -s "$TLS_DIR/server.crt" ]; then
  echo "generating PostgreSQL server certificate" >&2
  openssl genrsa -out "$TLS_DIR/server.key" 3072
  openssl req -new -sha256 \
    -key "$TLS_DIR/server.key" \
    -subj "/CN=postgres" \
    -out "$TLS_DIR/server.csr"

  EXT_FILE="$(mktemp "${TMPDIR:-/tmp}/trippocket-tls-ext.XXXXXX")"
  trap 'rm -f "$EXT_FILE" "$TLS_DIR/server.csr" "$CA_DIR/ca.srl"' EXIT INT TERM

  cat > "$EXT_FILE" <<'EOF'
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:postgres,IP:127.0.0.1
EOF

  openssl x509 -req -sha256 -days 825 \
    -in "$TLS_DIR/server.csr" \
    -CA "$CA_DIR/ca.crt" \
    -CAkey "$CA_DIR/ca.key" \
    -CAcreateserial \
    -extfile "$EXT_FILE" \
    -out "$TLS_DIR/server.crt"

  cp "$CA_DIR/ca.crt" "$TLS_DIR/ca.crt"
  rm -f "$TLS_DIR/server.csr" "$CA_DIR/ca.srl"
  trap - EXIT INT TERM
fi

chmod 0600 "$CA_DIR/ca.key" "$TLS_DIR/server.key"
chmod 0644 "$CA_DIR/ca.crt" "$TLS_DIR/ca.crt" "$TLS_DIR/server.crt"
chmod 0700 "$SECRETS_DIR" "$CA_DIR" "$TLS_DIR"

openssl verify -CAfile "$CA_DIR/ca.crt" "$TLS_DIR/server.crt" >/dev/null
openssl x509 -in "$TLS_DIR/server.crt" -noout -ext subjectAltName \
  | grep -q 'DNS:postgres' \
  || { echo "server certificate is missing DNS:postgres SAN" >&2; exit 1; }

echo "database TLS material is ready (private CA key stays in secrets/ca/)" >&2
