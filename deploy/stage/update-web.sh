#!/bin/bash
# Mac, from the repository root. Update static files only, no Docker access needed.
set -euo pipefail
npm run build:web:pilot
test -s dist-web-pilot/service-worker.js
test -s dist-web-pilot/login/index.html
test -s dist-web-pilot/login/login.js
test -s dist-web-pilot/index.html
COPYFILE_DISABLE=1 tar --no-xattrs -czf - -C dist-web-pilot . | ssh -F .local/ssh/config home-server '
  set -eu
  cd /opt/trippocket-stage/web
  umask 022
  release=$(mktemp -d release.XXXXXXXX)
  tar -xzf - -C "$release"
  test -s "$release/index.html"
  test -s "$release/service-worker.js"
  test -s "$release/login/index.html"
  test -s "$release/login/login.js"
  chmod -R a+rX "$release"
  ln -s "$release" "$release.link"
  mv -Tf "$release.link" current
  echo "Active web release: $release"
'
