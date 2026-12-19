#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $(pwd) == /opt/trippocket-stage/deploy && $EUID == 0 ]]
umask 077
if [[ ! -e compose.env ]]; then
  # Use only the isolated secret/TLS generator, never the destructive test harness.
  paths=$(bash tests/scripts/setup-env.sh)
  tmp=$(dirname "$paths")
  dir="$PWD/stage-state"
  test ! -e "$dir"
  mv "$tmp" "$dir"
  sed -i "s|$tmp|$dir|g" "$dir/stack.env"
  sed -i -e '/^SMTP_/d' -e '/^TURNSTILE_/d' -e 's/^NODE_ENV=.*/NODE_ENV=test/' \
    -e 's/^AUTH_TEST_MODE=.*/AUTH_TEST_MODE=true/' -e 's|^PUBLIC_ORIGIN=.*|PUBLIC_ORIGIN=https://192.168.1.245:8443|' \
    -e 's/^OTP_HTTP_IP_LIMIT=.*/OTP_HTTP_IP_LIMIT=60/' -e 's/^OTP_EMAIL_HOURLY_LIMIT=.*/OTP_EMAIL_HOURLY_LIMIT=20/' \
    -e 's/^OTP_COOLDOWN_SECONDS=.*/OTP_COOLDOWN_SECONDS=10/' -e 's/^OTP_MIN_RESPONSE_MS=.*/OTP_MIN_RESPONSE_MS=350/' "$dir/secrets/runtime.env"
  sed -e 's/^COMPOSE_PROJECT_NAME=.*/COMPOSE_PROJECT_NAME=trippocket-stage/' \
    -e 's|^WEB_DIST_DIR=.*|WEB_DIST_DIR=/opt/trippocket-stage/web|' \
    -e 's|^CADDYFILE=.*|CADDYFILE=/opt/trippocket-stage/deploy/stage.Caddyfile|' \
    -e 's/^CADDY_ACCESS_LOG=.*/CADDY_ACCESS_LOG=/' \
    -e 's|^PUBLIC_ORIGIN=.*|PUBLIC_ORIGIN=https://192.168.1.245:8443|' \
    -e 's/^PUBLIC_HOSTNAME=.*/PUBLIC_HOSTNAME=192.168.1.245/' "$dir/stack.env" > compose.env.new
  mv compose.env.new compose.env
fi
gateway=$(ip -4 route show default dev eth0 | awk 'NR==1 {print $3}')
edge=$(sed -n 's/^EDGE_SUBNET=\(172\.31\.[0-9]*\.\)0\/24$/\1/p' compose.env)
[[ $gateway =~ ^172\.(1[6-9]|2[0-9]|3[01])\.[0-9]+\.[0-9]+$ && -n $edge ]]
# Local health only. Reject requests outside the private Hyper-V path or with a different Host.
sed -e 's/^:8080 {$/http:\/\/127.0.0.1:8080 {\n  reverse_proxy \/healthz api:8787\n}\nhttps:\/\/:8443 {\n  tls \/stage-tls\/server.pem \/stage-tls\/server.key\n  @wrong not host 192.168.1.245\n  abort @wrong\n  @external not remote_ip '$gateway' '${edge}1' 127.0.0.1\n  abort @external/' \
    -e 's|root \* /srv$|root * /srv/current|' \
    -e 's/header_up Host {host}/header_up Host {hostport}/' Caddyfile > stage.Caddyfile
chmod 644 stage.Caddyfile stage/api.mjs
chown -R 10001:10001 stage-tls
chmod 700 stage-tls
chmod 600 stage-tls/server.key

printf 'd /run/trippocket-stage-otp 2750 10001 %s -\n' "$(id -g serveradmin)" > /etc/tmpfiles.d/trippocket-stage-otp.conf
chmod 644 /etc/tmpfiles.d/trippocket-stage-otp.conf
systemd-tmpfiles --create /etc/tmpfiles.d/trippocket-stage-otp.conf
