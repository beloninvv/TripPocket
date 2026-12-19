#!/bin/bash
set -euo pipefail
# One Hyper-V NIC on the Default Switch. Never widen access on lookup failure.
gateway=$(ip -4 route show default dev eth0 | awk '$1=="default" && $2=="via" {print $3}')
[[ $gateway =~ ^172\.(1[6-9]|2[0-9]|3[01])\.[0-9]{1,3}\.[0-9]{1,3}$ ]] || {
  echo 'Expected a single private Hyper-V gateway on eth0' >&2
  exit 1
}
nft -f - <<RULES
flush set inet homeserver gateway
add element inet homeserver gateway { $gateway }
RULES
