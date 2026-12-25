#!/bin/bash
# Called only by the local export socket. Never parse caller input.
set -euo pipefail
exec </dev/null
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
cd /opt/trippocket-stage/deploy
/bin/bash stage/protected.sh run --rm --no-deps -T migrate dist/cli/admin.js metrics report
printf '\nTRIPPOCKET-REPORT-COMPLETE\n'
