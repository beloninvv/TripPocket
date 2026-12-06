#!/usr/bin/env python3
"""Run the production renderer against private disposable operator config."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

root = Path(__file__).resolve().parents[3]
with tempfile.TemporaryDirectory(prefix='trippocket-render-') as name:
    deploy = Path(name) / 'deploy'
    deploy.mkdir()
    shutil.copytree(root / 'deploy/scripts', deploy / 'scripts')
    shutil.copy(root / 'deploy/compose.yaml', deploy / 'compose.yaml')
    shutil.copy(root / 'deploy/.env.example', deploy / '.env.example')
    config = (deploy / '.env.example').read_text()
    replacements = {
        'PUBLIC_ORIGIN': 'https://wallet.test',
        'PUBLIC_HOSTNAME': 'wallet.test',
        'SMTP_HOST': 'smtp.wallet.test',
        'SMTP_FROM': 'sender@wallet.test',
        'TURNSTILE_SITE_KEY': 'site-key-for-disposable-render-test',
        'TURNSTILE_SECRET_KEY': 'secret-key-for-disposable-render-test',
    }
    # Starts with an unmatched quote deliberately: this is a literal value,
    # not a dotenv expression. No command, interpolation or quote decoding.
    expected = '\"  p$UNSET_TRIPPOCKET_TEST # \'both quotes\\ and spaces  '
    replacements['SMTP_PASS'] = expected
    replacements['AWS_SECRET_ACCESS_KEY'] = expected
    lines = []
    for line in config.splitlines():
        key = line.split('=', 1)[0]
        lines.append(f'{key}={replacements[key]}' if key in replacements else line)
    (deploy / '.env').write_text('\n'.join(lines) + '\n')
    os.chmod(deploy / '.env', 0o600)
    subprocess.run([str(deploy / 'scripts/generate-secrets.sh')], check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    subprocess.run([str(deploy / 'scripts/render-env.sh')], check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    structural = (deploy / 'compose.env').read_text()
    assert 'SMTP_PASS' not in structural and 'AWS_SECRET_ACCESS_KEY' not in structural
    probe = deploy / 'probe.yaml'
    probe.write_text('services:\n  probe:\n    image: alpine:3.22.2\n    network_mode: none\n'
                     '    env_file:\n      - path: ./secrets/runtime.env\n        format: raw\n')
    output = subprocess.run(['docker', 'compose', '--env-file', str(deploy / 'compose.env'),
                             '-f', str(probe), 'config', '--format', 'json'], check=True,
                            capture_output=True, text=True)
    # `compose config` escapes dollars for a re-loadable model. The actual
    # container below, rather than that serialized representation, is the
    # authority for literal credential bytes.
    assert 'SMTP_PASS' in json.loads(output.stdout)['services']['probe']['environment']
    raw_backup = (deploy / 'secrets/backup.env').read_text()
    assert f'AWS_SECRET_ACCESS_KEY={expected}\n' in raw_backup
    for file in ('runtime.env', 'migrator.env', 'backup.env'):
        assert (deploy / 'secrets' / file).stat().st_mode & 0o777 == 0o600
    # Actual container receives precisely the configured bytes too.
    output = subprocess.run(['docker', 'compose', '--env-file', str(deploy / 'compose.env'),
                             '-f', str(probe), 'run', '--rm', '--no-deps', 'probe',
                             'sh', '-c', 'printf %s "$SMTP_PASS"'], check=True,
                            capture_output=True)
    assert output.stdout == expected.encode(), 'Container credential changed'
    (deploy / '.env').write_text((deploy / '.env').read_text() + 'INVALID LINE\n')
    invalid = subprocess.run([str(deploy / 'scripts/render-env.sh')],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    assert invalid.returncode != 0, 'Invalid configuration was accepted'
print('ok: literal credentials survive rendering, Compose and container startup')
