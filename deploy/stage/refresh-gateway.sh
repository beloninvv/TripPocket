#!/bin/bash
# Called before Docker starts. Replace only the Hyper-V address, leaving
# the Compose bridge and the localhost health check as configured.
set -euo pipefail
cd /opt/trippocket-stage/deploy
gateway=$(ip -4 route show default dev eth0 | awk '$1=="default" && $2=="via" {print $3}')
[[ $gateway =~ ^172\.(1[6-9]|2[0-9]|3[01])\.[0-9]{1,3}\.[0-9]{1,3}$ ]]
test -f stage.Caddyfile && test ! -L stage.Caddyfile
work=$(mktemp .stage-gateway.XXXXXXXX)
trap 'rm -f -- "$work"' EXIT
awk -v gw="$gateway" '
  $1=="@external" && $2=="not" && $3=="remote_ip" {
    if (NF!=6 || $4 !~ /^172\./ || $5 !~ /^172\.31\./ || $6!="127.0.0.1") exit 1
    count++
    if ($4!=gw) { $4=gw; $0="  " $0 }
  }
  {print}
  END { if (count!=1) exit 1 }
' stage.Caddyfile > "$work"
if ! cmp -s "$work" stage.Caddyfile; then
  chmod 644 "$work"
  mv -fT "$work" stage.Caddyfile
fi
