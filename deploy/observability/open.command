#!/bin/zsh
set -eu
umask 077
cd "$(dirname "$0")"
cfg=ssh_config
base="$HOME/Library/Application Support/HomeServer"
mkdir -p "$base"
ctrl="$base/control"
if ! /usr/bin/ssh -F "$cfg" -S "$ctrl" -O check home-panels >/dev/null 2>&1; then
  /usr/bin/ssh -fNT -F "$cfg" -M -S "$ctrl" home-panels
fi
if [[ "${1:-}" != "--connect" ]]; then
  open http://127.0.0.1:13000/d/home-server/ http://127.0.0.1:13001/dashboard
fi
