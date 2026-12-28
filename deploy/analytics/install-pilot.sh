#!/bin/bash
# One-time, local upgrade of an existing dashboard. No changes to SSH, pairing
# credentials, app containers or public routing. Run from a reviewed root-owned tree.
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
umask 077
cd "$(dirname "$0")"
test "$EUID" = 0
test "$#" = 0
app=/opt/trippocket-analytics
units=/etc/systemd/system
unit=trippocket-analytics
dropin="$units/$unit.service.d"
exec 8>/run/trippocket-analytics-install.lock
flock -n 8
exec 9>/run/trippocket-pilot.lock
flock -n 9

for path in . web pilot "$app" "$app/web" report.py server.py web/{index.html,panel.js,panel.css} pilot/*; do
  test ! -L "$path"
  test "$(stat -c %u "$path")" = 0
  test -z "$(find "$path" -maxdepth 0 -perm /022 -print -quit)"
done
for path in "$dropin" "$app/export-pilot.sh" "$units/$unit-pilot.socket" "$units/$unit-pilot@.service"; do
  test ! -e "$path" && test ! -L "$path" || exit 1
done
for path in "$unit.service" "$unit-pair.socket" "$unit-export.socket" "$unit-export@.service"; do
  cmp -s "$path" "$units/$path"
done
cmp -s access.py "$app/access.py"
cmp -s export.sh "$app/export.sh"
test -x /opt/trippocket/deploy/scripts/metrics-report.sh
test -f /opt/trippocket/server/migrations/012_pilot_usage.sql
test -f /opt/trippocket-stage/deploy/stage/protected.sh
systemctl is-active --quiet "$unit.service"
systemd-analyze verify "$PWD"/pilot/"$unit"-pilot{.socket,@.service}
bash -n pilot/export-pilot.sh

saved=$(mktemp -d /var/backups/trippocket-analytics-pilot.XXXXXXXX)
mkdir "$saved/web"
cp -p "$app"/{report.py,server.py} "$saved/"
cp -p "$app"/web/{index.html,panel.js,panel.css} "$saved/web/"
echo "Saved previous dashboard in $saved"

files() {
  install -o root -g root -m 644 "$1"/{report.py,server.py} "$app/"
  install -o root -g root -m 644 "$1"/web/{index.html,panel.js,panel.css} "$app/web/"
}

rollback() {
  local error=$?
  trap - EXIT INT TERM
  ((error != 0)) || return 0
  set +e
  echo 'Pilot reports unavailable. Restoring previous dashboard.' >&2
  files "$saved"
  rm -f "$dropin/pilot.conf"
  rmdir "$dropin" 2>/dev/null
  systemctl stop "$unit-pilot.socket" 2>/dev/null
  rm -f "$units/$unit-pilot.socket" "$units/$unit-pilot@.service" "$app/export-pilot.sh"
  systemctl daemon-reload
  systemctl restart "$unit.service"
  exit "$error"
}
trap rollback EXIT
trap 'exit 1' INT TERM
files "$PWD"
install -o root -g root -m 700 pilot/export-pilot.sh "$app/"
install -o root -g root -m 644 pilot/"$unit"-pilot{.socket,@.service} "$units/"
install -d -o root -g root -m 755 "$dropin"
install -o root -g root -m 644 pilot/pilot.conf "$dropin/"
systemctl daemon-reload
systemctl restart "$unit.service"
invocation=$(systemctl show "$unit.service" -p InvocationID --value)
[[ "$invocation" =~ ^[0-9a-f]{32}$ ]] || exit 1
for i in {1..95}; do
  systemctl is-active --quiet "$unit.service"
  messages=$(journalctl "_SYSTEMD_INVOCATION_ID=$invocation" --no-pager -o cat)
  if grep -Fq 'Analytics refresh failed' <<<"$messages"; then exit 1; fi
  if grep -Fxq 'Analytics refresh complete (stage).' <<<"$messages" &&
     grep -Fxq 'Analytics refresh complete (pilot).' <<<"$messages"; then break; fi
  sleep 1
done
for source in stage pilot; do
  grep -Fxq "Analytics refresh complete ($source)." <<<"$messages"
  test "$(curl --noproxy '*' -sS --max-time 5 -H "X-Report-Source: $source" -o /dev/null -w '%{http_code}' http://127.0.0.1:13002/api/report)" = 401
done
test "$(stat -c %U:%a /run/$unit-pair.sock)" = serveradmin:600
for source in export pilot; do
  test "$(stat -c %U:%a "/run/$unit-$source.sock")" = tp-analytics:600
done
test "$(ss -Htnl 'sport = :13002' | awk '{print $4}')" = 127.0.0.1:13002
trap - EXIT INT TERM
echo 'Both reports verified on the private dashboard.'
