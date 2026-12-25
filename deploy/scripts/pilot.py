#!/usr/bin/env python3
"""Guarded Linux pilot deployment. No DNS, mail or tunnel calls during check."""
import argparse
import base64
import http.client
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import unquote
import uuid

DEPLOY = Path(__file__).resolve().parents[1]
KEY = Path('/etc/trippocket-pilot/keys/v1.bin')
PROJECT = 'trippocket-pilot'
# Do not inherit Docker/Compose, stage, restore or test overrides from the shell.
ENV = {'PATH': os.defpath + ':/usr/local/bin', 'HOME': os.environ.get('HOME', '/root'),
       'TRIPPOCKET_KEY_PATH': str(KEY), 'COMPOSE_PROJECT_NAME': PROJECT}


def require(ok, message):
    if not ok:
        raise SystemExit('Pilot refused: ' + message)


def private(path):
    require(path.is_file() and not path.is_symlink() and path.stat().st_mode & 0o077 == 0,
            f'expected a private regular file: {path.name}')


def config(path):
    result = {}
    for line in path.read_text().splitlines():
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        match = re.fullmatch(r'([A-Z][A-Z0-9_]*)=([^\x00-\x1f\x7f]*)', line)
        require(match and match[1] not in result, 'invalid or duplicate KEY=value')
        result[match[1]] = match[2]
    return result


def domain(name):
    labels = name.split('.')
    return (len(name) <= 253 and len(labels) >= 2 and
            all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', item) for item in labels)
            and re.fullmatch('[a-z]{2,63}|xn--[a-z0-9-]+', labels[-1])
            and labels[-1] not in ('local', 'localhost', 'test', 'invalid', 'internal', 'lan', 'example')
            and 'example' not in labels)


def validate_operator(settings, defaults):
    # Keep the reviewed paths, image pins, network addresses and proxy /32.
    # This project has no LAN override, catch-all profile or arbitrary web root.
    overrides = {'COMPOSE_PROJECT_NAME': PROJECT, 'RESTIC_BACKUP_HOST': PROJECT}
    required = {**defaults, **overrides}
    editable = {'PUBLIC_ORIGIN', 'PUBLIC_HOSTNAME', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE',
                'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'SMTP_REPLY_TO', 'TURNSTILE_SITE_KEY',
                'TURNSTILE_SECRET_KEY', 'RESTIC_REPOSITORY', 'AWS_ACCESS_KEY_ID',
                'AWS_SECRET_ACCESS_KEY', 'AWS_DEFAULT_REGION', 'RESTIC_REST_USERNAME',
                'RESTIC_REST_PASSWORD', 'PILOT_EDGE'}
    require(settings.keys() == required.keys() | {'PILOT_EDGE'},
            'use the current .env.example plus PILOT_EDGE only')
    for key in required.keys() - editable:
        require(settings[key] == required[key], f'unexpected {key}')
    require(settings['PILOT_EDGE'] in ('tunnel', 'direct'), 'PILOT_EDGE must be tunnel or direct')
    host = settings['PUBLIC_HOSTNAME']
    require(domain(host) and settings['PUBLIC_ORIGIN'] == 'https://' + host, 'public HTTPS origin')
    require(domain(settings['SMTP_HOST']), 'SMTP_HOST')
    port = settings['SMTP_PORT']
    require(port.isdigit() and 1 <= int(port) <= 65535 and
            settings['SMTP_SECURE'] == ('true' if port == '465' else 'false'), 'SMTP_PORT/SMTP_SECURE')
    for field in ('SMTP_FROM', 'SMTP_REPLY_TO'):
        value = settings[field]
        if value or field == 'SMTP_FROM':
            local, _, address = value.partition('@')
            require(re.fullmatch(r'[^\s<>@]+', local) and domain(address), field)

    repo = re.fullmatch(r'(s3|rest):https://([a-z0-9.-]+)(?::[0-9]+)?(/[a-zA-Z0-9._/-]+)?',
                        settings['RESTIC_REPOSITORY'])
    require(repo and domain(repo[2]) and (repo[1] != 's3' or repo[3]),
            'use a dedicated offsite s3:https://host/bucket or rest:https://host/path')
    provider = ('AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY') if repo[1] == 's3' else (
        'RESTIC_REST_USERNAME', 'RESTIC_REST_PASSWORD')
    for field in ('SMTP_USER', 'SMTP_PASS', 'TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY', *provider):
        value = settings[field]
        require(value and value.strip() == value and
                not re.search(r'change[_-]?me|replace[_-]?me|placeholder|^your[-_]', value, re.I), field)
        if field.startswith('TURNSTILE_'):
            require(len(value) >= 20 and not re.search(r'^\dx0{10}', value), 'dummy ' + field)
    require(settings['TURNSTILE_SITE_KEY'] != settings['TURNSTILE_SECRET_KEY'], 'Turnstile keys match')


def tunnel_config(deploy, host):
    files = list((deploy / 'secrets/cloudflared').glob('*.json'))
    require(len(files) == 1, 'provide exactly one private tunnel UUID.json')
    file = files[0]
    private(file)
    credentials = json.loads(file.read_bytes())
    require(str(uuid.UUID(file.stem)) == file.stem == credentials.get('TunnelID')
            and credentials.get('AccountTag') and
            len(base64.b64decode(credentials['TunnelSecret'], validate=True)) >= 32,
            'invalid tunnel credentials')
    template = (deploy / 'cloudflared/config.yml.example').read_text()
    return template.replace('REPLACE_WITH_TUNNEL_UUID', file.stem).replace('trippocket.example', host)


def web_version(web):
    require(web.is_dir() and not web.is_symlink(), 'missing dist-web-pilot')
    resources = set()
    for file in web.rglob('*'):
        require(not file.is_symlink() and (file.is_file() or file.is_dir()), 'unexpected PWA file')
        require((not file.name.startswith('.') or file.relative_to(web).as_posix() == '_expo/.routes.json')
                and file.name.lower() not in ('claude.md', 'trippocket-import.json')
                and file.suffix.lower() not in ('.sqlite', '.sqlite3', '.db', '.pem', '.key', '.env'),
                'private artifact in PWA')
        if file.is_file():
            rel = file.relative_to(web).as_posix()
            approved = {'index.html', 'login/index.html', 'login/login.js', 'manifest.json', 'service-worker.js',
                        '_headers', '_redirects', '_expo/.routes.json', 'metadata.json', 'favicon.ico',
                        'pwa-icon.png', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'}
            require(rel in approved or re.fullmatch(r'_expo/static/js/web/[^/.][^/]*\.js', rel) or
                    re.fullmatch(r'assets/(?:[^/.][^/]*/)*[^/.][^/]*\.(png|ttf|wasm)', rel),
                    'unapproved PWA file')
            resources.add('/' + rel)
    for name in ('index.html', 'login/index.html', 'login/login.js', 'manifest.json', 'service-worker.js',
                 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'):
        require((web / name).is_file() and (web / name).stat().st_size, f'missing PWA file: {name}')
    require(any(web.glob('_expo/static/js/web/entry-*.js')) and any(web.rglob('*.wasm')),
            'missing Expo JS or SQLite WASM')
    version = re.search(r'name="trippocket-build" content="([a-f0-9]{20})"', (web / 'index.html').read_text())
    worker = (web / 'service-worker.js').read_text()
    require(version and f'trippocket-pilot-{version[1]}' in worker,
            'inconsistent PWA build and service worker')
    manifest = re.search(r'^const FILES = (\[.*\]);$', worker, re.M)
    exempt = {'/_headers', '/_redirects', '/_expo/.routes.json', '/service-worker.js',
              '/login/index.html', '/login/login.js'}
    require(manifest and {unquote(url) for url in json.loads(manifest[1])} == resources - exempt,
            'PWA files differ from offline cache manifest')
    return version[1]


def run(*args, capture=False, **variables):
    result = subprocess.run(args, cwd=DEPLOY, env={**ENV, **variables}, check=True, text=True,
                            stdout=subprocess.PIPE if capture else None)
    if capture:
        return result.stdout.strip()


def dc(*args, **kwargs):
    return run('docker', 'compose', '--env-file', 'compose.env', '-f', 'compose.yaml',
               '-f', 'compose.protected.yaml', *args, **kwargs)


def prepare():
    private(DEPLOY / '.env')
    settings = config(DEPLOY / '.env')
    validate_operator(settings, config(DEPLOY / '.env.example'))
    require(not (DEPLOY / 'stage-state').exists() and not (DEPLOY / 'compose.override.yaml').exists(),
            'unexpected stage or Compose override')
    if (DEPLOY / 'compose.env').exists():
        require(config(DEPLOY / 'compose.env').get('COMPOSE_PROJECT_NAME') == PROJECT, 'foreign compose.env')
    private(KEY)
    require(KEY.stat().st_size == 32 and KEY.stat().st_uid == 10001 and KEY.stat().st_mode & 0o777 == 0o400,
            'v1.bin must be 32 bytes, UID 10001, mode 0400')
    secrets = DEPLOY / 'secrets'
    passwords = set()
    for name in ('postgres_admin_password', 'trippocket_app_password', 'trippocket_migrator_password',
                 'trippocket_backup_password', 'restic_password', 'better_auth_secret'):
        private(secrets / name)
        value = (secrets / name).read_text().rstrip('\n')
        require(re.fullmatch('[a-f0-9]{64,96}', value) and value not in passwords, name)
        passwords.add(value)
    private(secrets / 'tls/server.key')
    private(secrets / 'ca/ca.key')
    version = web_version(DEPLOY.parent / 'dist-web-pilot')
    run('./scripts/check-db-tls.sh')
    if settings['PILOT_EDGE'] == 'tunnel':
        rendered = tunnel_config(DEPLOY, settings['PUBLIC_HOSTNAME'])
        target = DEPLOY / 'cloudflared/config.yml'
        require(not target.is_symlink(), 'unexpected tunnel symlink')
        target.write_text(rendered)
        target.chmod(0o600)
    run('./scripts/render-env.sh')
    # Keep ad hoc Compose checks and certificate rotation on the same key
    # overlay. Deliberately leave both ingress profiles disabled.
    with (DEPLOY / 'compose.env').open('a') as output:
        output.write(f'COMPOSE_FILE=compose.yaml:compose.protected.yaml\nTRIPPOCKET_KEY_PATH={KEY}\n')
    dc(*ingress(settings), '--profile', 'maintenance', '--profile', 'restore', 'config', '--quiet',
       PUBLIC_HOSTNAME=settings['PUBLIC_HOSTNAME'])
    print(f'Pilot configuration ready. PWA {version}. No public connectivity checked.', flush=True)
    return settings, version


def ingress(settings):
    if settings['PILOT_EDGE'] == 'direct':
        return ['-f', 'compose.direct.yaml', '--profile', 'direct']
    return ['--profile', 'tunnel']


def marker():
    return dc('exec', '-T', 'postgres', 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres',
              '-d', 'trippocket', '-tAc', 'SELECT EXISTS (SELECT FROM sync_protection)', capture=True)


def initialize(first):
    if not first:
        run('docker', 'volume', 'inspect', '-f', '{{.Name}}', PROJECT + '_postgres_data')
    dc('--profile', 'maintenance', 'build', 'migrate', 'backup')
    dc('stop', 'caddy', 'api')
    dc('up', '-d', 'backup-grants')
    grants = dc('ps', '-aq', 'backup-grants', capture=True)
    require(grants and run('docker', 'wait', grants, capture=True) == '0', 'database bootstrap failed')
    if marker() == 'f':
        require(first, 'missing v1 marker in existing deployment')
        empty = dc('exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', 'trippocket', '-tAc',
                   'SELECT NOT EXISTS (SELECT FROM "user") AND NOT EXISTS (SELECT FROM allowed_emails)',
                   capture=True)
        require(empty == 't', 'refusing automatic conversion of an existing database')
        for mode in ('--dry-run', '--apply'):
            dc('run', '--rm', '--no-deps', '-v', f'{KEY}:/next.key:ro', '-e',
               'SYNC_NEXT_KEY_FILE=/next.key', 'migrate', 'dist/cli/protect-sync.js', 'enable', mode)
    require(marker() == 't', 'v1 storage is not enabled')
    dc('up', '-d', '--no-deps', '--force-recreate', '--wait', 'api')
    dc('up', '-d', '--no-deps', '--force-recreate', '--wait', 'caddy')


def probe(settings, version, public):
    host = settings['PUBLIC_HOSTNAME']
    if public:
        conn = http.client.HTTPConnection(host, timeout=10)
        conn.request('GET', '/')
        response = conn.getresponse()
        conn.close()
        require(response.status in (301, 308) and response.getheader('Location') == f'https://{host}/',
                'expected HTTP redirect to the public HTTPS origin')
    for path in ('/healthz', '/readyz', '/', '/login/', '/login/login.js', '/service-worker.js', '/api/auth-config'):
        conn = (http.client.HTTPSConnection(host, timeout=10) if public else
                http.client.HTTPConnection('127.0.0.1', int(settings['CADDY_HTTP_PORT']), timeout=10))
        conn.request('GET', path, headers={'Host': host})
        response = conn.getresponse()
        data = response.read()
        conn.close()
        require(response.status == (404 if path == '/readyz' else 200), 'unexpected status at ' + path)
        if path in ('/', '/login/'):
            headers = ('Cross-Origin-Opener-Policy', 'Cross-Origin-Embedder-Policy')
            expected = ('same-origin', 'require-corp') if path == '/' else ('unsafe-none', 'unsafe-none')
            require(tuple(response.getheader(h) for h in headers) == expected, 'isolation at ' + path)
        if path in ('/', '/service-worker.js'):
            require(version.encode() in data, 'wrong PWA build at ' + path)
        if path in ('/login/', '/login/login.js', '/api/auth-config'):
            require('no-store' in response.getheader('Cache-Control', ''), 'cache policy at ' + path)
        if path == '/login/':
            script = re.search(r'(?:^|;)\s*script-src\s+([^;]+)',
                               response.getheader('Content-Security-Policy', ''))
            require(script and "'unsafe-inline'" not in script[1] and 'https://challenges.cloudflare.com' in script[1],
                    'login script policy')
        if path == '/login/login.js':
            require(data and 'javascript' in response.getheader('Content-Type', ''), 'login script')
        if path == '/api/auth-config':
            require(json.loads(data) == {'challengeRequired': True, 'action': 'trippocket-otp',
                                         'siteKey': settings['TURNSTILE_SITE_KEY']}, 'Turnstile configuration')
        if public and path == '/':
            require(response.getheader('Strict-Transport-Security'), 'missing HSTS')
    print(('HTTPS' if public else 'Loopback') + ' checks passed')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['check', 'init', 'start', 'publish', 'verify', 'close'])
    action = parser.parse_args().action
    require(DEPLOY == Path('/opt/trippocket/deploy') and os.geteuid() == 0,
            'run as root from /opt/trippocket/deploy')
    os.umask(0o077)
    # Emergency stop must still work with an expired cert or broken config.
    if action == 'close':
        for service in ('cloudflared', 'direct'):
            ids = run('docker', 'ps', '-q', '--filter', f'label=com.docker.compose.project={PROJECT}',
                      '--filter', f'label=com.docker.compose.service={service}', capture=True)
            if ids:
                run('docker', 'stop', *ids.split())
        return
    if action == 'verify':
        settings = config(DEPLOY / '.env')
        validate_operator(settings, config(DEPLOY / '.env.example'))
        return probe(settings, web_version(DEPLOY.parent / 'dist-web-pilot'), True)
    settings, version = prepare()
    if action == 'check':
        return
    for service in ('cloudflared', 'direct'):
        require(not run('docker', 'ps', '-q', '--filter', f'label=com.docker.compose.project={PROJECT}',
                        '--filter', f'label=com.docker.compose.service={service}', capture=True),
                'run close before starting or changing public ingress')
    if action in ('init', 'start'):
        initialize(action == 'init')
        return probe(settings, version, False)
    require(marker() == 't', 'v1 storage is not enabled')
    dc('exec', '-T', 'api', 'node', '-e',
       "const e = process.env; process.exit(e.NODE_ENV === 'production' && e.AUTH_TEST_MODE === 'false'"
       " && e.SYNC_WRAPPING_KEY_FILE === '/run/trippocket/wrapping.key'"
       " && e.PUBLIC_ORIGIN === process.argv[1] ? 0 : 1)", settings['PUBLIC_ORIGIN'])
    probe(settings, version, False)
    run('./scripts/ops-check.sh')
    service = 'direct' if settings['PILOT_EDGE'] == 'direct' else 'cloudflared'
    init = 'direct-init' if service == 'direct' else 'tunnel-init'
    env = {'PUBLIC_HOSTNAME': settings['PUBLIC_HOSTNAME']}
    dc(*ingress(settings), 'run', '--rm', '--no-deps', init, **env)
    dc(*ingress(settings), 'up', '-d', '--no-deps', '--force-recreate', service, **env)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, AttributeError, http.client.HTTPException,
            subprocess.CalledProcessError) as error:
        # Never print credentials, raw configuration or a rendered Compose model.
        sys.exit(f'Pilot failed ({type(error).__name__}). Check files, services and provider settings.')
