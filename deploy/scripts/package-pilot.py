#!/usr/bin/env python3
"""Package reviewed server inputs, production deployment files and the PWA."""
from datetime import datetime, timezone
import tarfile
from pilot import DEPLOY, web_version

root = DEPLOY.parent
version = web_version(root / 'dist-web-pilot')
timestamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
target = root / 'artifacts' / f'trippocket-pilot-{timestamp}-{version}.tar.gz'
target.parent.mkdir(exist_ok=True)


def public_mode(entry):
    # A restrictive local umask must not make the export unreadable to Caddy.
    entry.uid = entry.gid = 0
    entry.uname = entry.gname = ''
    entry.mode = 0o755 if entry.isdir() or entry.name.endswith(('.sh', '.py')) else 0o644
    return entry


with tarfile.open(target, 'w:gz') as archive:
    for pattern in (
        '.dockerignore', 'server/Dockerfile', 'server/package.json', 'server/package-lock.json',
        'server/tsconfig.json', 'server/tsconfig.build.json', 'server/src/**/*.ts', 'server/migrations/*.sql',
        'deploy/compose.yaml', 'deploy/compose.protected.yaml', 'deploy/compose.direct.yaml',
        'deploy/compose.funnel.yaml', 'deploy/Caddyfile.funnel',
        'deploy/Caddyfile', 'deploy/Caddyfile.direct', 'deploy/cloudflared/config.yml.example',
        'deploy/.env.example', 'deploy/backup/Dockerfile', 'deploy/backup/*.sh',
        'deploy/scripts/*.sh', 'deploy/scripts/pilot.py', 'deploy/sql', 'deploy/sql/init',
        'deploy/sql/*.sql', 'deploy/sql/init/*.sh',
        'deploy/systemd/*.timer', 'deploy/systemd/*backup*.service', 'deploy/systemd/trippocket-ops-check.service',
        'deploy/systemd/trippocket-prune-auth.service', 'dist-web-pilot', 'dist-web-pilot/**/*',
    ):
        paths = sorted(root.glob(pattern))
        if not paths:
            raise SystemExit(f'Missing release input: {pattern}')
        for path in paths:
            if path.resolve() != path or not (path.is_dir() or path.is_file()):
                raise SystemExit('Unexpected release input')
            archive.add(path, arcname=path.relative_to(root), recursive=False, filter=public_mode)
print(target)
