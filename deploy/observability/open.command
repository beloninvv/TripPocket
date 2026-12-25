#!/bin/zsh
set -eu
umask 077
cd "$(dirname "$0")"
base="$HOME/Library/Application Support/HomeServer"
# Preserve manual standalone installations. Never compete with a loaded LaunchAgent.
if ! /bin/launchctl print "gui/$(id -u)/local.homeserver.panels" >/dev/null 2>&1 &&
   ! /usr/bin/ssh -F "$base/ssh_config" -S "$base/control" -O check home-panels >/dev/null 2>&1; then
  /usr/bin/ssh -fNT -F "$base/ssh_config" -M -S "$base/control" home-panels
fi
/usr/bin/python3 -I -B "$base/panels.py"
if [[ "${1:-}" != "--connect" ]]; then
  open http://127.0.0.1:13000/d/home-server/ http://127.0.0.1:13001/dashboard
fi
