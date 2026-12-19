"""Local Mac watcher. No credentials in notification text or command arguments."""
import datetime
import json
import os
from pathlib import Path
import subprocess
import time

BASE = Path.home() / 'Library/Application Support/HomeServer'
BACKUP = BASE.parent / 'TripPocketBackup/status.json'
ADDRESS = '192.168.1.158'
TITLE = {
    'pwa': 'TripPocket по HTTPS', 'grafana': 'Grafana', 'kuma': 'Uptime Kuma',
    'backup': 'Копия на Mac старше 72 ч или недоступна',
}


def run(*args):
    try:
        proc = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True,
                              check=True, timeout=16, text=True)
        return proc.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None


def get(url, *args):
    return run('/usr/bin/curl', '--noproxy', '*', '--silent', '--fail', '--max-time', '6', *args, url)


def fresh(path, now):
    try:
        data = json.loads(path.read_text())
        stamp = datetime.datetime.fromisoformat(data['snapshot']).timestamp()
        return 0 <= now - stamp <= 72 * 3600
    except (OSError, KeyError, ValueError, TypeError):
        return False


def advance(old, checks):
    misses = {key: 0 if ok else min(2, old.get('misses', {}).get(key, 0) + 1)
              for key, ok in checks.items()}
    active = sorted(key for key, count in misses.items() if count == 2)
    previous = set(old.get('active', []))
    text = ''
    if set(active) != previous:
        text = ('Проверьте · ' + ', '.join(TITLE[key] for key in active)
                if active else 'Все локальные проверки снова проходят')
    return {'active': active, 'misses': misses}, text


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
    if run('/usr/sbin/ipconfig', 'getifaddr', 'en0') != ADDRESS:
        return
    tunnel = run(str(BASE / 'open.command'), '--connect') is not None
    pwa = get('https://192.168.1.245:8443/healthz', '--cacert', str(BASE / 'stage-ca.pem'))
    try:
        live = json.loads(pwa or '{}').get('status') == 'ok'
    except (ValueError, AttributeError):
        live = False
    checks = {
        'pwa': live,
        'grafana': tunnel and '"ok"' in (get('http://127.0.0.1:13000/api/health') or ''),
        'kuma': tunnel and 'Uptime Kuma' in (get('http://127.0.0.1:13001/dashboard') or ''),
        'backup': fresh(BACKUP, now),
    }
    state, msg = advance(old, checks)
    state.update(checked=now, checks=checks)
    tmp = BASE / 'watch.tmp'
    tmp.write_text(json.dumps(state))
    tmp.replace(status)
    if msg:
        print(msg)


if __name__ == '__main__':
    main()
