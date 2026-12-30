#!/usr/bin/env python3
"""No real operator files, external requests or bound ports."""
import base64
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
from unittest.mock import patch
import uuid

deploy = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(deploy / 'scripts'))
import pilot


def refused(fn, *args):
    try:
        fn(*args)
    except SystemExit as error:
        assert 'synthetic-password' not in str(error)
        return
    raise AssertionError(f'{fn.__name__} accepted an invalid pilot')


def interrupted(signum, frame):
    raise SystemExit(128 + signum)


defaults = pilot.config(deploy / '.env.example')
settings = dict(defaults, COMPOSE_PROJECT_NAME=pilot.PROJECT, RESTIC_BACKUP_HOST=pilot.PROJECT,
                PUBLIC_ORIGIN='https://pilot.wallet.org', PUBLIC_HOSTNAME='pilot.wallet.org',
                SMTP_HOST='smtp.wallet.org', SMTP_FROM='relay@wallet.org', SMTP_USER='sender',
                SMTP_PASS='synthetic-password $X#only', TURNSTILE_SITE_KEY='synthetic-public-site-key',
                TURNSTILE_SECRET_KEY='synthetic-secret-widget-key', PILOT_EDGE='tunnel',
                RESTIC_REPOSITORY='s3:https://storage.wallet.org/pilot',
                AWS_ACCESS_KEY_ID='synthetic-user', AWS_SECRET_ACCESS_KEY='synthetic-password')
pilot.validate_operator(settings, defaults)
funnel = dict(settings, PILOT_EDGE='funnel', PUBLIC_ORIGIN='https://pilot.wallet.ts.net',
              PUBLIC_HOSTNAME='pilot.wallet.ts.net')
pilot.validate_operator(funnel, defaults)
for host in ('pilot.wallet.org', 'wallet.ts.net', 'a.b.c.ts.net', 'a.b.ts.net.local',
             'wallet.ts.net.attacker.org', 'app.wallet.ts.net:443'):
    refused(pilot.validate_operator, dict(funnel, PUBLIC_HOSTNAME=host, PUBLIC_ORIGIN='https://' + host), defaults)
pilot.validate_operator(dict(settings, PILOT_EDGE='direct', RESTIC_REPOSITORY='rest:https://storage.wallet.org',
                             RESTIC_REST_USERNAME='test', RESTIC_REST_PASSWORD='synthetic-password'), defaults)
for field, value in (
        ('COMPOSE_PROJECT_NAME', 'trippocket-stage'), ('COMPOSE_PROFILES', 'tunnel'),
        ('WEB_DIST_DIR', '..'), ('RUNTIME_ENV_FILE', './stage-state/secrets/runtime.env'),
        ('AUTH_TEST_MODE', 'true'), ('PILOT_EDGE', 'both'), ('CADDY_ACCESS_LOG', 'log'),
        ('CLOUDFLARED_TRUSTED_CIDR', '0.0.0.0/0'), ('SMTP_USER', ''),
        ('SMTP_REQUIRE_TLS', 'false'), ('SMTP_REJECT_UNAUTHORIZED', 'false'),
        ('SMTP_PORT', '465'), ('SMTP_FROM', 'me@wallet.test'), ('AWS_ACCESS_KEY_ID', ''),
        ('TURNSTILE_EXPECTED_ACTION', 'login'), ('TURNSTILE_SECRET_KEY', '1x' + '0' * 31 + 'AA'),
        ('TURNSTILE_SITE_KEY', '1x' + '0' * 20 + 'AA'), ('PUBLIC_ORIGIN', 'https://other.wallet.org'),
        ('RESTIC_REPOSITORY', '/backup/repo'), ('RESTIC_REPOSITORY', 'rest:http://store.wallet.org'),
        ('RESTIC_REPOSITORY', 'rest:https://user:synthetic-password@store.wallet.org')):
    refused(pilot.validate_operator, {**settings, field: value}, defaults)
for host in ('localhost', '192.168.1.245', '127.0.0.1', 'wallet.test', 'wallet.example.org', 'wallet.org/path'):
    refused(pilot.validate_operator, dict(settings, PUBLIC_HOSTNAME=host, PUBLIC_ORIGIN='https://' + host), defaults)

# New DB bootstrap must finish protection before API startup. A missing marker
# during a normal restart must never turn into an implicit conversion.
with patch.object(pilot, 'dc', return_value='t') as dc, patch.object(pilot, 'run', return_value='0'), \
        patch.object(pilot, 'marker', side_effect=['f', 't', 'f']):
    pilot.initialize(True)
    calls = [call.args for call in dc.call_args_list]
    assert [args[-1] for args in calls if args[0] in ('up', 'run')] == [
        'backup-grants', '--dry-run', '--apply', 'api', 'caddy']
    assert all('--profile' not in args or 'maintenance' in args for args in calls)
    dc.reset_mock()
    refused(pilot.initialize, False)
    assert not any('enable' in call.args for call in dc.call_args_list)

with tempfile.TemporaryDirectory(prefix='trippocket-pilot-') as name:
    temp = Path(name)
    credentials = temp / 'secrets/cloudflared'
    credentials.mkdir(parents=True)
    (temp / 'cloudflared').mkdir()
    shutil.copy(deploy / 'cloudflared/config.yml.example', temp / 'cloudflared')
    tunnel = str(uuid.uuid4())
    source = credentials / (tunnel + '.json')
    source.write_text(json.dumps({'AccountTag': 'synthetic', 'TunnelID': tunnel,
                                  'TunnelSecret': base64.b64encode(os.urandom(32)).decode()}))
    source.chmod(0o600)
    config = pilot.tunnel_config(temp, settings['PUBLIC_HOSTNAME'])
    assert 'hostname: pilot.wallet.org' in config and f'/creds/{tunnel}.json' in config
    assert 'service: http://caddy:8080' in config and config.rstrip().endswith('service: http_status:404')
    tunnel_file = temp / 'tunnel.yml'
    tunnel_file.write_text(config)
    tunnel_file.chmod(0o644)
    subprocess.run(['docker', 'run', '--rm', '--network', 'none',
                    '-v', f'{tunnel_file}:/etc/cloudflared/config.yml:ro', defaults['CLOUDFLARED_IMAGE'],
                    'tunnel', '--no-autoupdate', '--config', '/etc/cloudflared/config.yml',
                    'ingress', 'validate'], check=True)
    source.chmod(0o644)
    refused(pilot.tunnel_config, temp, settings['PUBLIC_HOSTNAME'])
    source.chmod(0o600)
    source.rename(credentials / (str(uuid.uuid4()) + '.json'))
    refused(pilot.tunnel_config, temp, settings['PUBLIC_HOSTNAME'])

    web = temp / 'web'
    shutil.copytree(deploy / 'tests/fixtures/webdist', web)
    refused(pilot.web_version, web)
    (web / 'assets/app.js').unlink()  # Synthetic Caddy cache fixture, not an Expo asset.
    version = '0' * 20
    (web / 'index.html').write_text(f'<meta name="trippocket-build" content="{version}">')
    for item in ('icon-192.png', 'icon-512.png', 'apple-touch-icon.png', '_expo/static/js/web/entry-123.js',
                 'login/login.js'):
        (web / item).write_text('fixture')
    files = ['/' + p.relative_to(web).as_posix() for p in web.rglob('*')
             if p.is_file() and p.name != 'service-worker.js' and p.parent.name != 'login']
    (web / 'service-worker.js').write_text(
        f"const CACHE = 'trippocket-pilot-{version}';\nconst FILES = {json.dumps(files)};")
    assert pilot.web_version(web) == version
    script = web / 'login/login.js'
    script.unlink()
    refused(pilot.web_version, web)
    script.write_text('fixture')
    worker = web / 'service-worker.js'
    original = worker.read_text()
    worker.write_text(original.replace('const FILES = [', 'const FILES = ["/login/login.js",'))
    refused(pilot.web_version, web)
    worker.write_text(original)
    # Relisting a personal file inside the worker must not make it public.
    for name in ('trippocket-backup-2026-12-25.json', 'assets/addresses.csv', 'trippocket-metrics.html'):
        (web / name).write_text('private')
        worker.write_text(original.replace('const FILES = [', f'const FILES = ["/{name}",'))
        refused(pilot.web_version, web)
        (web / name).unlink()
        worker.write_text(original)
    (web / 'unlisted.json').write_text('{}')
    refused(pilot.web_version, web)
    (web / 'unlisted.json').unlink()
    (web / '.env').write_text('secret')
    refused(pilot.web_version, web)
    (web / '.env').unlink()
    (web / 'link').symlink_to(credentials)
    refused(pilot.web_version, web)

    # Resolve the real production model without running any public service.
    pilot.DEPLOY = temp
    for filename in ('compose.yaml', 'compose.protected.yaml', 'compose.direct.yaml', 'compose.funnel.yaml'):
        shutil.copy(deploy / filename, temp)
    for name in ('runtime', 'backup', 'migrator'):
        (temp / f'secrets/{name}.env').touch()
    (temp / 'compose.env').write_text(f'COMPOSE_PROJECT_NAME={pilot.PROJECT}\n')
    for edge in ('direct', 'tunnel', 'funnel'):
        model = json.loads(pilot.dc(*pilot.ingress({'PILOT_EDGE': edge}), '--profile', 'restore',
                                    'config', '--format', 'json', capture=True,
                                    PUBLIC_HOSTNAME=settings['PUBLIC_HOSTNAME'],
                                    RESTORE_ALLOW_PRODUCTION='YES_I_HAVE_A_VERIFIED_BACKUP'))
        services = model['services']
        assert model['name'] == pilot.PROJECT
        assert services['restore-data']['environment']['RESTORE_ALLOW_PRODUCTION'] == 'YES_I_HAVE_A_VERIFIED_BACKUP'
        assert services['api']['environment']['SYNC_WRAPPING_KEY_FILE'] == '/run/trippocket/wrapping.key'
        assert ('direct' in services) == (edge == 'direct')
        assert ('cloudflared' in services) == (edge == 'tunnel')
        assert ('funnel' in services) == (edge == 'funnel')
        for service, spec in services.items():
            for port in spec.get('ports', []):
                if service == 'caddy':
                    assert port['host_ip'] == '127.0.0.1'
                elif service == 'funnel':
                    assert port['host_ip'] == '127.0.0.1' and port['published'] == str(pilot.FUNNEL_PORT)
                    assert port['target'] == 8944 and port['protocol'] == 'tcp'
                else:
                    assert service == 'direct' and port['published'] in ('80', '443')
        if edge == 'funnel':
            proxy = services['funnel']
            assert proxy['read_only'] and proxy['cap_drop'] == ['ALL'] and proxy['user'] == '10001:10001'
            assert proxy['restart'] == 'unless-stopped' and len(proxy['ports']) == 1
            assert set(proxy['networks']) == {'edge'}
            assert proxy['networks']['edge']['ipv4_address'] == defaults['CLOUDFLARED_IP']
            assert len(proxy['volumes']) == 1 and proxy['volumes'][0]['read_only']
            assert proxy['volumes'][0]['source'].endswith('/Caddyfile.funnel')
        if edge == 'direct':
            direct = services['direct']
            assert set(direct['networks']) == {'edge'}
            assert direct['networks']['edge']['ipv4_address'] == defaults['CLOUDFLARED_IP']
            assert direct['environment']['PUBLIC_HOSTNAME'] == settings['PUBLIC_HOSTNAME']
            assert {p['published'] for p in direct['ports']} == {'80', '443'}
            assert any(v['target'] == '/data' and v['type'] == 'volume' for v in direct['volumes'])

    # Exercise HTTP redirect and local TLS on a loopback-only network. Inject
    # a temporary CA and echo upstream. No listening ports on the host.
    direct_file = temp / 'Caddyfile'
    direct_file.write_text((deploy / 'Caddyfile.direct').read_text()
                           .replace('admin off', 'admin off\n local_certs\n skip_install_trust')
                           .replace('caddy:8080', '127.0.0.1:8080') +
                           '\n:8080 {\n respond "{header.X-Forwarded-For}|{header.X-Forwarded-Proto}|'
                           '{header.CF-Connecting-IP}"\n}\n')
    direct_file.chmod(0o644)
    label = f'trippocket.ci.caddy={uuid.uuid4().hex}'
    signals = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)
    for sig in signals:
        signal.signal(sig, interrupted)
    try:
        # Finish registration before handling a cancellation. Otherwise the
        # daemon could create Caddy after the cleanup already queried its label.
        previous = signal.pthread_sigmask(signal.SIG_BLOCK, signals)
        try:
            container = subprocess.check_output([
                'docker', 'run', '-d', '--rm', '--label', label, '--network', 'none',
                '--read-only', '--cap-drop', 'ALL', '--user', '10001:10001', '--tmpfs', '/tmp',
                '-e', 'XDG_CONFIG_HOME=/tmp/config', '-e', 'XDG_DATA_HOME=/tmp/data',
                '-e', 'PUBLIC_HOSTNAME=pilot.wallet.test',
                '-v', f'{direct_file}:/etc/caddy/Caddyfile:ro', defaults['CADDY_IMAGE'],
            ], text=True, start_new_session=True, timeout=120).strip()
        finally:
            signal.pthread_sigmask(signal.SIG_SETMASK, previous)
        curl = ['docker', 'run', '--rm', '--label', label, '--network', 'container:' + container]
        redirect = subprocess.check_output(curl + [
            defaults['CURL_IMAGE'], '-fsSI', '--retry', '3', '--retry-connrefused',
            '--resolve', 'pilot.wallet.test:8081:127.0.0.1', 'http://pilot.wallet.test:8081/login/',
        ], text=True)
        assert 'Location: https://pilot.wallet.test/login/' in redirect
        ca = temp / 'local.crt'
        ca.write_bytes(subprocess.check_output([
            'docker', 'exec', container, 'cat', '/tmp/data/caddy/pki/authorities/local/root.crt']))
        ca.chmod(0o644)
        result = subprocess.check_output(curl + [
            '-v', f'{ca}:/ca.crt:ro', defaults['CURL_IMAGE'], '-fsS', '--cacert', '/ca.crt',
            '--resolve', 'pilot.wallet.test:8443:127.0.0.1', '-H', 'CF-Connecting-IP: 203.0.113.1',
            '-H', 'X-Forwarded-For: 203.0.113.1', 'https://pilot.wallet.test:8443/',
        ], text=True)
        assert result == '127.0.0.1|https|'
    finally:
        for sig in signals:
            signal.signal(sig, signal.SIG_IGN)
        ids = subprocess.check_output(['docker', 'ps', '-aq', '--no-trunc', '--filter', f'label={label}'],
                                      text=True).split()
        if ids:
            subprocess.run(['docker', 'rm', '-f', *ids], check=True, stdout=subprocess.DEVNULL)
print('ok: isolated pilot configuration, PWA, direct TLS, Funnel and tunnel profiles')
