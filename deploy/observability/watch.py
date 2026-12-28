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
    'pwa': 'Тест · TripPocket по HTTPS', 'grafana': 'Grafana', 'kuma': 'Uptime Kuma',
    'analytics': 'TripPocket Analytics', 'tunnel': 'Соединение с HomeServer',
    'backup': 'Тест · копия на Mac старше 72 ч или недоступна',
    'pilot_monitor': 'Прод · мониторинг недоступен',
    'pilot': 'Прод · доступность TripPocket',
    'pilot_backup': 'Прод · копия в Яндексе или её проверка',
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


def message_for(active):
    return ('Проверьте · ' + ', '.join(TITLE[key] for key in active)
            if active else 'Все локальные проверки снова проходят')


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
    text = message_for(active) if set(active) != previous else ''
    return {'active': active, 'misses': misses}, text


def pilot_checks(connected):
    results = dict.fromkeys(('pilot_monitor', 'pilot', 'pilot_backup'))
    if not connected:
        return results
    results['pilot_monitor'] = False
    # A short, host-key-pinned stdio connection. No listening port, privileged
    # shell, Grafana login or Yandex credentials are needed on the Mac.
    raw = panels.run('/usr/bin/ssh', '-F', BASE / 'ssh_config', '-S', 'none', '-T',
                     '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
                     '-o', 'ControlMaster=no', '-o', 'ClearAllForwardings=yes',
                     '-W', '172.31.58.4:9100', 'home-panels', timeout=12,
                     data=b'GET /pilot-status HTTP/1.0\r\nHost: samples\r\nConnection: close\r\n\r\n')
    header, _, body = (raw or b'').partition(b'\r\n\r\n')
    if not header.startswith((b'HTTP/1.0 200 ', b'HTTP/1.1 200 ')):
        return results
    try:
        status = json.loads(body)
    except ValueError:
        return results
    if (isinstance(status, dict) and set(status) == {'pilot', 'pilot_backup'}
            and all(isinstance(v, bool) for v in status.values())):
        results.update(status, pilot_monitor=True)
    return results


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
    if (BASE / 'pilot-enabled').is_file():
        checks.update(pilot_checks(connected))
    return checks, action


def main(background=False):
    os.umask(0o077)
    now = int(time.time())
    status = BASE / 'watch.json'
    pending = BASE / 'notification.pending'
    try:
        old = json.loads(status.read_text())
    except (OSError, ValueError):
        old = {}
    if not isinstance(old, dict) or not isinstance(old.get('misses', {}), dict):
        old = {}
    if not background:
        # The existing signed applet delivers a prepared alert without running
        # the checks a second time. Rebuild text only from known labels.
        if pending.is_file():
            pending.unlink(missing_ok=True)
            keys = old.get('active')
            checked = old.get('checked')
            if (isinstance(checked, int) and 0 <= now - checked < 900 and
                    isinstance(keys, list) and all(isinstance(k, str) and k in TITLE for k in keys)):
                print(message_for(keys))
            return
        # Never turn the manual rehearsal into a real incident.
        rehearsal = BASE / 'test-notification.once'
        if rehearsal.is_file():
            rehearsal.unlink(missing_ok=True)
            print('Тест · ' + message_for(['pwa']) + '. Сбой смоделирован.')
            return
    checks, action = collect_checks(now)
    state, msg = advance(old, checks)
    state.update(checked=now, checks=checks, tunnel_action=action)
    tmp = BASE / 'watch.tmp'
    tmp.write_text(json.dumps(state))
    tmp.replace(status)
    if background:
        # A modal AppleScript startup dialog must not block the next check.
        # If delivery stalled, request the current state again on the next run.
        if msg:
            pending.touch()
        if pending.is_file():
            run('/usr/bin/open', '-gj', str(Path.home() / 'Applications/HomeServer Watch.app'))
    elif msg:
        print(msg)


if __name__ == '__main__':
    main(background=sys.argv[1:] == ['--background'])
