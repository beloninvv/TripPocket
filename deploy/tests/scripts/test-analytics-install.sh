#!/bin/sh
# Real Linux file operations, dummy systemd and loopback checks. No host
# credentials, writable mounts, network, Docker socket or live dashboard.
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
docker run --rm -i --network none --security-opt no-new-privileges \
  -v "$root/deploy/analytics:/input:ro" node:22.23.5-bookworm-slim bash -seu <<'TEST'
set -o pipefail
unit=trippocket-analytics
app=/opt/$unit
units=/etc/systemd/system
mkdir -p "$units" "$app/web" /root/src /var/backups /opt/trippocket/deploy/scripts \
  /opt/trippocket/server/migrations /opt/trippocket-stage/deploy/stage
cp -R /input/. /root/src/
cd /root/src
chmod -R go-w .
cp "$unit"*.{socket,service} "$units/"
cp access.py export.sh "$app/"
for file in server.py report.py web/{index.html,panel.js,panel.css}; do
  echo previous >"$app/$file"
done
touch /opt/trippocket/server/migrations/012_pilot_usage.sql /opt/trippocket-stage/deploy/stage/protected.sh
install -m 755 /bin/false /opt/trippocket/deploy/scripts/metrics-report.sh
useradd -r serveradmin
useradd -r tp-analytics
install -m 600 -o serveradmin /dev/null /run/$unit-pair.sock
for source in export pilot; do install -m 600 -o tp-analytics /dev/null "/run/$unit-$source.sock"; done
cat >/usr/local/sbin/mock <<'MOCK'
#!/bin/bash
set -eu
case "${0##*/}" in
  systemd-analyze) test "$1" = verify && test -f "$2" && test -f "$3" ;;
  systemctl)
    echo "$*" >>/tmp/actions
    if [[ $1 == show ]]; then echo 0123456789abcdef0123456789abcdef; fi ;;
  journalctl)
    echo 'Analytics refresh complete (stage).'
    echo "Analytics refresh $RESULT (pilot)." ;;
  curl) echo 401 ;;
  ss) echo 'LISTEN 0 24 127.0.0.1:13002 0.0.0.0:*' ;;
  *) exit 2 ;;
esac
MOCK
chmod 755 /usr/local/sbin/mock
for name in systemctl systemd-analyze journalctl curl ss; do ln -s mock "/usr/local/sbin/$name"; done
if RESULT=failed bash install-pilot.sh; then exit 1; fi
for file in server.py report.py web/{index.html,panel.js,panel.css}; do grep -qx previous "$app/$file"; done
test ! -e "$units/$unit.service.d"
test ! -e "$units/$unit-pilot.socket"
test ! -e "$units/$unit-pilot@.service"
test ! -e "$app/export-pilot.sh"
RESULT=complete bash install-pilot.sh
for file in server.py report.py web/{index.html,panel.js,panel.css}; do cmp "$file" "$app/$file"; done
cmp pilot/pilot.conf "$units/$unit.service.d/pilot.conf"
test "$(stat -c '%U:%a' "$app/export-pilot.sh")" = root:700
test "$(grep -c '^restart trippocket-analytics.service$' /tmp/actions)" = 3
if RESULT=complete bash install-pilot.sh; then exit 1; fi
test "$(grep -c '^restart ' /tmp/actions)" = 3
echo 'ok: private report upgrade, rollback and duplicate installation guard'
TEST
