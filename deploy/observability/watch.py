"""Local Mac watcher. No credentials in notification text or command arguments."""
import datetime
import json
import os
from pathlib import Path
import subprocess
import sys
import time

# HomeServer Watch runs with Python -I. Load only the adjacent installed helper.
sys.path.insert(0, str(Path(__file__).resolve().parent))
import panels

BASE = Path.home() / 'Library/Application Support/HomeServer'
BACKUP = BASE.parent / 'TripPocketBackup/status.json'
HOME_LAN = Path.home() / '.local/share/homeserver-ts/home-lan'
TITLE = {
    'pwa': 'TripPocket по HTTPS', 'grafana': 'Grafana', 'kuma': 'Uptime Kuma',
    'analytics': 'TripPocket Analytics', 'tunnel': 'Соединение с HomeServer',
    'backup': 'Копия на Mac старше 72 ч или недоступна',
}


def run(*args):
    try:
        proc = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True,
                              check=True, timeout=16, text=True)
        return proc.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None


def local_https():
    # Windows admits only the reserved Mac address on the home network.
    # Elsewhere, never probe an unrelated device at the same private address.
    if run(str(HOME_LAN)) is None:
        return None
    body = run('/usr/bin/curl', '-q', '--noproxy', '*', '--silent', '--fail', '--max-time', '6',
               '--cacert', str(BASE / 'stage-ca.pem'), 'https://192.168.1.245:8443/healthz')
    try:
        return json.loads(body or '{}').get('status') == 'ok'
    except (ValueError, AttributeError):
        return False


def fresh(path, now):
    try:
        data = json.loads(path.read_text())
        stamp = datetime.datetime.fromisoformat(data['snapshot']).timestamp()
        return 0 <= now - stamp <= 72 * 3600
    except (OSError, KeyError, ValueError, TypeError):
        return False


def advance(old, checks):
    # A skipped probe is neither a failure nor proof of recovery.
    misses = {}
    for key, ok in checks.items():
        count = old.get('misses', {}).get(key, 0)
        if ok is not None:
            count = 0 if ok else min(2, count + 1)
        misses[key] = count
    active = sorted(key for key, count in misses.items() if count == 2)
    previous = set(old.get('active', []))
    text = ''
    if set(active) != previous:
        text = ('Проверьте · ' + ', '.join(TITLE[key] for key in active)
                if active else 'Все локальные проверки снова проходят')
    return {'active': active, 'misses': misses}, text


def collect_checks(now):
    try:
        results, action = panels.ensure()
    except OSError:
        # A local recovery lock error must not suppress the backup and HTTPS checks.
        results, action = dict.fromkeys(panels.TARGETS), 'check_failed'
    connected = panels.responding(results)
    checks = {
        'tunnel': connected, 'pwa': local_https(), 'backup': fresh(BACKUP, now),
        **{name: (ok is True if connected else None) for name, ok in results.items()},
    }
    return checks, action


def main():
    os.umask(0o077)
    # One-shot manual rehearsal. Keep synthetic failures out of watch.json.
    try:
        (BASE / 'test-notification.once').unlink()
    except FileNotFoundError:
        pass
    else:
        state, _ = advance({}, {'pwa': False})
        _, message = advance(state, {'pwa': False})
        print('Тест · ' + message + '. Сбой смоделирован.')
        return
    now = int(time.time())
    status = BASE / 'watch.json'
    try:
        old = json.loads(status.read_text())
    except (OSError, ValueError):
        old = {}
    if not isinstance(old, dict) or not isinstance(old.get('misses', {}), dict):
        old = {}
    checks, action = collect_checks(now)
    state, msg = advance(old, checks)
    state.update(checked=now, checks=checks, tunnel_action=action)
    tmp = BASE / 'watch.tmp'
    tmp.write_text(json.dumps(state))
    tmp.replace(status)
    if msg:
        print(msg)


if __name__ == '__main__':
    main()
