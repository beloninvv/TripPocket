#!/usr/bin/env python3
"""Exercise both HTTPS ingress layouts with a real export, without host listeners."""
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys

DEPLOY = Path(__file__).resolve().parents[2]
FIXTURES = DEPLOY / 'tests/fixtures'
sys.path.insert(0, str(DEPLOY / 'scripts'))
import pilot


def check_isolation(model, root):
    services = model['services']
    if (model['name'] != root.name or 'cloudflared' in services or
            any(s.get('ports') or s.get('network_mode') not in (None, 'none')
                for s in services.values()) or
            'edge' not in model['networks'] or
            not all(n.get('internal') and not n.get('external') and
                    n['name'] == f'{root.name}_{name}' for name, n in model['networks'].items()) or
            any(v.get('external') or v['name'] != f'{root.name}_{name}'
                for name, v in model['volumes'].items())):
        raise SystemExit('Refusing to start a non-isolated stack')
    expected = {'NODE_ENV': 'production', 'AUTH_TEST_MODE': 'false',
                'PUBLIC_ORIGIN': 'https://trippocket.test',
                'SYNC_WRAPPING_KEY_FILE': '/run/trippocket/wrapping.key'}
    if (any(services[k]['environment']['PUBLIC_HOSTNAME'] != 'trippocket.test'
            for k in ('direct', 'funnel')) or
            not expected.items() <= services['api']['environment'].items() or
            services['migrate']['image'] != f'{root.name}-server:local'):
        raise SystemExit('Unexpected test API or HTTPS settings')
    for service, target, source in [('direct', '/etc/caddy/Caddyfile', 'Caddyfile.local'),
                                    ('funnel', '/etc/caddy/Caddyfile', DEPLOY / 'Caddyfile.funnel'),
                                    ('caddy', '/srv', 'export'),
                                    ('api', '/run/trippocket/wrapping.key', 'active.key')]:
        if not any(v['target'] == target and v['source'] == str(root / source) and v.get('read_only')
                   for v in services[service]['volumes']):
            raise SystemExit(f'Unexpected mount on {service} at {target}')


def main():
    # Do not import the operator's Compose settings, test mail or backup credentials.
    env = {name: os.environ[name] for name in ('PATH', 'HOME')}

    def run(*cmd, capture=False, timeout=180, **kwargs):
        result = subprocess.run(cmd, check=True, env=env, cwd=DEPLOY, text=True,
                                timeout=timeout, stdout=subprocess.PIPE if capture else None, **kwargs)
        if capture:
            return result.stdout.strip()

    endpoint = run('docker', 'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}', capture=True)
    if not endpoint.startswith('unix://'):
        raise SystemExit('Use a local Docker context for the disposable test')
    web = DEPLOY.parent / 'dist-web-pilot'
    version = pilot.web_version(web)
    root = Path(run(DEPLOY / 'tests/scripts/setup-env.sh', capture=True)).parent
    if root.parent != DEPLOY / 'tests/.tmp' or not re.fullmatch(r'trippocket-test-\d{14}-\d+', root.name):
        raise SystemExit('Unexpected test directory')

    def compose(*args, **kwargs):
        return run('docker', 'compose', '--env-file', root / 'stack.env', '-p', root.name,
                   '-f', 'compose.yaml', '-f', 'compose.protected.yaml', '-f', 'compose.direct.yaml',
                   '-f', 'compose.funnel.yaml', '-f', FIXTURES / 'compose.test.yaml', '-f', root / 'private.yaml',
                   '--profile', 'direct', '--profile', 'funnel', *args, **kwargs)

    def probe(edge='direct', *, limits=False):
        ids = compose('ps', '-q', '--status', 'running', capture=True).split()
        if not ids or run('docker', 'inspect', '-f', '{{range .NetworkSettings.Ports}}{{if .}}published{{end}}{{end}}',
                          *ids, capture=True):
            raise SystemExit('Expected running containers without published ports')
        run('docker', 'run', '--rm', '-i', '--network', root.name + '_edge',
            '-e', f'EDGE={edge}', '-e', f'TEST_LIMITS={int(limits)}',
            '--read-only', '--user', '10001:10001', '--cap-drop', 'ALL',
            '--security-opt', 'no-new-privileges:true', '--memory', '256m', '--pids-limit', '50',
            '-v', f'{root}/trust.crt:/trust.crt:ro', '-v', f'{root}/export:/export:ro',
            settings['NODE_IMAGE'], 'node', '--input-type=module', '-',
            input=(FIXTURES / 'edge-release.mjs').read_text())

    started = False
    try:
        settings = pilot.config(root / 'stack.env')
        # Match package-pilot.py's permissions even with a private build umask.
        export = shutil.copytree(web, root / 'export')
        for path in [export, *export.rglob('*')]:
            path.chmod(0o755 if path.is_dir() else 0o644)
        key = root / 'active.key'
        key.write_bytes(os.urandom(32))
        if sys.platform.startswith('linux'):
            run('docker', 'run', '--rm', '--network', 'none', '-v', f'{key}:/key',
                settings['ALPINE_IMAGE'], 'chown', '10001:10001', '/key')

        # The CA lives only in this test's named volume. Never install it on the host.
        direct = (DEPLOY / 'Caddyfile.direct').read_text()
        if direct.count('admin off') != 1:
            raise SystemExit('Cannot set up local certificates')
        local = root / 'Caddyfile.local'
        local.write_text(direct.replace('admin off', 'admin off\n local_certs\n skip_install_trust'))
        local.chmod(0o644)
        env.update(TRIPPOCKET_KEY_PATH=str(key), WEB_DIST_DIR=str(export),
                   CADDY_ACCESS_LOG='', TEST_CADDYFILE=str(local))
        (root / 'private.yaml').write_text("""\
services:
  caddy:
    ports: !reset []
  direct:
    ports: !reset []
    volumes:
      - "${TEST_CADDYFILE}:/etc/caddy/Caddyfile:ro"
  funnel:
    ports: !reset []
networks:
  edge:
    internal: true
""")
        check_isolation(json.loads(compose('config', '--format', 'json', capture=True)), root)
        tag = f'{root.name}-server:local'
        if (run('docker', 'image', 'ls', '-q', tag, capture=True) or
                any(run('docker', kind, 'ls', '-q', '--filter', f'label=com.docker.compose.project={root.name}',
                        *(['-a'] if kind == 'container' else []), capture=True)
                    for kind in ('container', 'volume', 'network'))):
            raise SystemExit('Test project already exists')

        print(f'Testing PWA {version} in {root.name}', flush=True)
        started = True
        compose('build', 'migrate', timeout=900)
        compose('up', '-d', '--no-build', 'backup-grants')
        job = compose('ps', '-aq', 'backup-grants', capture=True)
        if run('docker', 'wait', job, capture=True, timeout=90) != '0':
            raise SystemExit('Database bootstrap failed')
        for mode in ('--dry-run', '--apply'):
            compose('run', '--rm', '-T', '--no-deps', '-v', f'{key}:/next.key:ro',
                    '-e', 'SYNC_NEXT_KEY_FILE=/next.key', 'migrate', 'dist/cli/protect-sync.js', 'enable', mode)
        if compose('exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', 'trippocket', '-tAc',
                   'SELECT EXISTS (SELECT FROM sync_protection)', capture=True) != 't':
            raise SystemExit('Missing sync protection state')
        for service in ('api', 'caddy'):
            compose('up', '-d', '--no-deps', '--wait', '--wait-timeout', '90', service)
        compose('run', '--rm', '-T', '--no-deps', 'direct-init')
        compose('up', '-d', '--no-deps', 'direct')
        cert = compose('exec', '-T', 'direct', 'sh', '-ec',
                       'p=/data/caddy/pki/authorities/local/root.crt; '
                       'for i in $(seq 1 15); do if test -s "$p"; then cat "$p"; exit; fi; sleep 1; done; exit 1',
                       capture=True)
        (root / 'trust.crt').write_text(cert + '\n')
        (root / 'trust.crt').chmod(0o644)
        probe()
        # Trust the original CA after recreation, never the replacement's response.
        compose('up', '-d', '--no-deps', '--force-recreate', 'direct')
        probe()
        compose('stop', 'direct')
        if compose('ps', '-q', '--status', 'running', 'direct', capture=True):
            raise SystemExit('Direct HTTPS is still running')
        # The same trusted /32 is occupied by only one ingress at a time.
        compose('up', '-d', '--no-deps', 'funnel')
        probe('funnel', limits=True)
        compose('up', '-d', '--no-deps', '--force-recreate', 'funnel')
        probe('funnel')
        compose('stop', 'funnel')
        if compose('ps', '-q', '--status', 'running', 'funnel', capture=True):
            raise SystemExit('Funnel listener is still running')
        compose('exec', '-T', 'api', 'node', '-e',
                "fetch('http://127.0.0.1:8787/readyz').then(r=>process.exit(r.ok?0:1))")
    finally:
        try:
            if started:
                compose('down', '-v')
                if run('docker', 'image', 'ls', '-q', tag, capture=True):
                    run('docker', 'image', 'rm', tag)
        finally:
            shutil.rmtree(root)
    print('ok: direct HTTPS, Funnel, persistent certificate storage and private API after shutdown')


if __name__ == '__main__':
    os.umask(0o077)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    main()
