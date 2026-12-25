#!/bin/bash
# First installation on the closed Ubuntu HomeServer, from a reviewed root-owned release.
# Existing deployments, unexpected key options and modified forwarding rules fail closed.
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
umask 077
cd "$(dirname "$0")"
[[ "$EUID" == 0 && "$(stat -c %u .)" == 0 ]]
app=/opt/trippocket-analytics
panel=/etc/ssh/home-observability.conf
key=/etc/home-observability-panels.pub
unit=trippocket-analytics
expected=../observability/sshd-panels.conf
exec 8>/run/trippocket-analytics-install.lock
flock -n 8

test -f /opt/trippocket-stage/deploy/stage/protected.sh
test -f /opt/trippocket-stage/server/migrations/012_pilot_usage.sql
test -f "$panel" && test -f "$key"
test ! -L "$panel"
test ! -L "$key"
test ! -e "$app"
test ! -L "$app"
test ! -e /var/lib/trippocket-analytics
test -z "$(ss -Htnl 'sport = :13002')"
for file in trippocket-analytics*.service trippocket-analytics*.socket; do
  test ! -e "/etc/systemd/system/$file"
  test ! -L "/etc/systemd/system/$file"
done
if getent passwd tp-analytics >/dev/null || getent group tp-analytics >/dev/null; then
  echo 'Review existing analytics account before installing.' >&2
  exit 1
fi
id serveradmin >/dev/null
id homepanels >/dev/null
sshd -t
sed 's/ 127\.0\.0\.1:13002$//' "$expected" | cmp -s - "$panel"
test "$(grep -cF '127.0.0.1:13002' "$expected")" = 1

saved=$(mktemp -d /var/backups/trippocket-analytics.XXXXXXXX)
echo "Saved panel configuration in $saved"
cp -p "$panel" "$key" "$saved/"
sshd -T -C user=serveradmin,host=home-server,addr=127.0.0.1 >"$saved/admin-before"
python3 -I - "$key" "$saved/updated.pub" <<'PY'
from pathlib import Path
import sys
prefix = 'restrict,port-forwarding,permitopen="172.31.58.2:3000",permitopen="172.31.58.3:3001"'
line = Path(sys.argv[1]).read_text()
if len(line.splitlines()) != 1 or not line.startswith(prefix + ' ssh-ed25519 '):
    sys.exit('Unexpected homepanels key restrictions')
Path(sys.argv[2]).write_text(prefix + ',permitopen="127.0.0.1:13002"' + line[len(prefix):])
PY
ssh-keygen -l -f "$saved/updated.pub" >/dev/null
systemd-analyze verify "$PWD"/trippocket-analytics*.service "$PWD"/trippocket-analytics*.socket

ssh_changed=0
rollback() {
  local error=$?
  trap - EXIT INT TERM
  ((error != 0)) || return 0
  set +e
  if ((ssh_changed)); then
    cp -p "$saved/home-observability.conf" "$panel"
    cp -p "$saved/home-observability-panels.pub" "$key"
    sshd -t && systemctl reload ssh
  fi
  systemctl disable --now "$unit.service" >/dev/null 2>&1
  systemctl stop "$unit-pair.socket" "$unit-export.socket" >/dev/null 2>&1
  echo 'Installation stopped. Check local service logs before continuing.' >&2
  exit "$error"
}
trap rollback EXIT
trap 'exit 1' INT TERM
useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin tp-analytics
install -d -o root -g root -m 755 "$app" "$app/web"
install -o root -g root -m 644 access.py report.py server.py "$app/"
install -o root -g root -m 644 web/{index.html,panel.css,panel.js} "$app/web/"
install -o root -g root -m 700 export.sh "$app/"
install -o root -g root -m 644 trippocket-analytics*.service trippocket-analytics*.socket /etc/systemd/system/
systemctl daemon-reload
started=$(date +%s)
systemctl start "$unit.service"
for i in {1..50}; do
  if journalctl -u "$unit.service" --since "@$started" -o cat --no-pager | grep -q '^Analytics refresh complete'; then
    break
  fi
  systemctl is-active --quiet "$unit.service"
  sleep 1
done
journalctl -u "$unit.service" --since "@$started" -o cat --no-pager | grep -q '^Analytics refresh complete'
test "$(stat -c %U:%a /run/trippocket-analytics-pair.sock)" = serveradmin:600
test "$(stat -c %U:%a /run/trippocket-analytics-export.sock)" = tp-analytics:600
test "$(ss -Htnl 'sport = :13002' | awk '{print $4}')" = 127.0.0.1:13002
test "$(curl --noproxy '*' -sS --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:13002/api/report)" = 401
echo 'Initial aggregate and loopback checks passed'

ssh_changed=1
install -m 644 "$expected" "$panel"
install -m 644 "$saved/updated.pub" "$key"
sshd -t
sshd -T -C user=serveradmin,host=home-server,addr=127.0.0.1 | cmp -s "$saved/admin-before" -
sshd -T -C user=homepanels,host=home-server,addr=127.0.0.1 > "$saved/panels-after"
grep -Fxq 'permitopen 172.31.58.2:3000 172.31.58.3:3001 127.0.0.1:13002' "$saved/panels-after"
grep -Fxq 'maxsessions 0' "$saved/panels-after"
grep -Fxq 'allowtcpforwarding local' "$saved/panels-after"
grep -Fxq 'allowstreamlocalforwarding no' "$saved/panels-after"
systemctl reload ssh
systemctl is-active --quiet ssh
systemctl enable "$unit.service"
echo 'TripPocket Analytics ready on Ubuntu'
