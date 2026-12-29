"""One local HomeServer check. Only predefined labels leave this host."""
import argparse
import datetime
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time

DEPLOY = Path('/opt/trippocket-stage/deploy')
STATE = Path('/var/lib/home-server-monitor/status.json')
CONFIG = Path('/etc/home-server/telegram.json')
TRACKER = Path('/etc/home-server/heartbeat')
PILOT = Path('/etc/home-server/pilot-enabled')
PILOT_FUNNEL = Path('/etc/home-server/pilot-funnel-enabled')
PILOT_STATE = Path('/var/lib/docker/volumes/trippocket-pilot_backup_state/_data')
PILOT_VERIFIED = Path('/var/lib/trippocket-ops-check/success')
WARNINGS = {'tls', 'dbtls'}
ORIGIN = '192.168.1.245:8443'
COMPOSE = ['docker', 'compose', '--env-file', 'compose.env', '-f', 'compose.yaml',
           '-f', 'stage/compose.yaml']
LABELS = {
    'disk': 'На диске Ubuntu осталось менее 5 ГиБ',
    'ram': 'Доступно менее 256 МиБ памяти',
    'time': 'Часы Ubuntu не синхронизированы',
    'filter': 'Проверь сетевой фильтр и шлюз VM',
    'docker': 'Docker недоступен',
    'postgres': 'Тест · PostgreSQL не готов',
    'api': 'Тест · API не готов',
    'caddy': 'Тест · Caddy не готов',
    'https': 'Тест · TripPocket не отвечает по HTTPS внутри VM',
    'tls': 'Тест · Проверь HTTPS-сертификаты, до окончания может оставаться менее 14 дней',
    'dbtls': 'Тест · Проверь TLS PostgreSQL, до окончания может оставаться менее 30 дней',
    'timer': 'Тест · Таймер копирования выключен или запуск завершился ошибкой',
    'backup': 'Тест · Проверь снимок restic, БД и диск копий. Допустимый возраст снимка 36 ч',
    'pilot_postgres': 'Прод · PostgreSQL не готов',
    'pilot_api': 'Прод · API не готов',
    'pilot_caddy': 'Прод · проверь Caddy и внешний вход через HTTPS',
    'pilot_timers': 'Прод · проверь расписание и еженедельную проверку архива',
    'pilot_backup': 'Прод · сбой копирования или нет свежей копии за 36 ч',
    'pilot_ops': 'Прод · проверка сервера и архива не прошла или старше 2 ч',
}


def run(*cmd, timeout=6, cwd=DEPLOY):
    result = subprocess.run(cmd, cwd=cwd, stdin=subprocess.DEVNULL,
                            capture_output=True, timeout=timeout, check=True, text=True)
    return result.stdout.strip()


def healthy(name, *, pilot=False, measurements=None):
    container = ('trippocket-pilot-' if pilot else 'trippocket-stage-') + name + '-1'
    value = run('docker', 'inspect', '--format', '{{.State.Health.Status}}',
                container, cwd='/')
    if value != 'healthy':
        return False
    if name == 'api':
        run('docker', 'exec', container, 'node', '-e',
            "fetch('http://127.0.0.1:8787/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))",
            cwd='/')
    if pilot and name == 'caddy':
        body = run('curl', '--noproxy', '*', '--fail', '--silent', '--max-time', '5',
                   'http://127.0.0.1:8080/healthz', cwd='/')
        if json.loads(body).get('status') != 'ok':
            return False
        # Opt in separately from publish. Losing the route or deployment must
        # not silently turn the public check back into a loopback-only check.
        if PILOT_FUNNEL.is_file():
            output = run('/usr/bin/python3', '-I', '-B', '/opt/trippocket/deploy/scripts/pilot.py',
                         'funnel-health', cwd='/', timeout=32)
            if measurements is not None and output:
                values = json.loads(output)
                for key in ('tls_expiry_seconds', 'https_duration_seconds'):
                    if type(values.get(key)) in (int, float) and 0 <= values[key] < 10**11:
                        measurements[key] = values[key]
    return True


def job_ok(name):
    # Missing oneshot units can still report a default Result=success.
    props = run('systemctl', 'show', '-p', 'LoadState', '-p', 'Result',
                'trippocket-' + name + '.service', cwd='/')
    return set(props.splitlines()) == {'LoadState=loaded', 'Result=success'}


def pilot_timers(now):
    for name in ('backup', 'prune-backups', 'ops-check'):
        timer = 'trippocket-' + name + '.timer'
        if (run('systemctl', 'is-enabled', timer, cwd='/') != 'enabled' or
                run('systemctl', 'is-active', timer, cwd='/') != 'active'):
            return False
    # Allow the first weekly run to come due, even across a reboot.
    prune = PILOT_STATE / 'last-prune'
    last = (prune if prune.exists() else PILOT).stat().st_mtime
    return job_ok('prune-backups') and 0 <= now - int(last) <= 8 * 86400


def pilot_backup(now):
    # Local upload success and the hourly remote verification are independent.
    stamp = int((PILOT_STATE / 'last-success-epoch').read_text())
    return (0 < stamp <= now and now - stamp <= 36 * 3600 and
            not (PILOT_STATE / 'last-failure').exists() and job_ok('backup'))


def pilot_ops(now):
    return (job_ok('ops-check') and
            0 <= now - int(PILOT_VERIFIED.stat().st_mtime) <= 2 * 3600)


def cert(path, days):
    run('openssl', 'x509', '-in', path, '-noout', '-checkend', str(days * 86400))
    return True


def https():
    body = run('curl', '--noproxy', '*', '--fail', '--silent', '--max-time', '5',
               '--cacert', 'stage-ca.pem', '--connect-to', ORIGIN + ':127.0.0.1:8443',
               'https://' + ORIGIN + '/healthz')
    return json.loads(body).get('status') == 'ok'


def firewall():
    route = run('ip', '-4', 'route', 'show', 'default', 'dev', 'eth0').split()
    if route[:2] != ['default', 'via']:
        return False
    rules = json.loads(run('nft', '-j', 'list', 'table', 'inet', 'homeserver'))['nftables']
    chains = {e['chain']['hook']: e['chain'] for e in rules if 'chain' in e}
    return (chains['input']['policy'] == 'drop' and 'forward' in chains and
            any(e.get('set', {}).get('name') == 'gateway' and
                e['set'].get('elem') == [route[2]] for e in rules))


def checks(state, now, force=False):
    results = {}

    def check(key, fn):
        try:
            results[key] = bool(fn())
        except (OSError, ValueError, KeyError, IndexError, AttributeError, TypeError, subprocess.SubprocessError):
            results[key] = False

    check('disk', lambda: shutil.disk_usage('/').free >= 5 * 1024**3)
    check('ram', lambda: any(s.startswith('MemAvailable:') and int(s.split()[1]) >= 262144
                             for s in Path('/proc/meminfo').read_text().splitlines()))
    check('time', lambda: run('timedatectl', 'show', '-p', 'NTPSynchronized', '--value') == 'yes')
    check('filter', firewall)
    check('docker', lambda: run('systemctl', 'is-active', 'docker.service') == 'active')
    for name in ('postgres', 'api', 'caddy'):
        check(name, lambda: healthy(name))
    check('https', https)
    check('tls', lambda: cert('stage-tls/server.pem', 14) and cert('stage-ca.pem', 14))
    check('dbtls', lambda: cert('stage-state/secrets/tls/server.crt', 30)
          and cert('stage-state/secrets/tls/ca.crt', 30))
    check('timer', lambda: run('systemctl', 'is-active', 'trippocket-stage-backup.timer') == 'active'
          and run('systemctl', 'show', '-p', 'Result', '--value', 'trippocket-stage-backup.service') == 'success')
    # The heavier check reads the latest real snapshot, hourly and on retries.
    if force or not 0 <= now - state.get('backup_checked', -3600) < 3600 or not state.get('checks', {}).get('backup'):
        check('backup', lambda: 'ops-check ok' in run(*COMPOSE, '--profile', 'maintenance',
              'run', '--rm', '--no-deps', '--pull', 'never', 'ops-check', timeout=60))
        state['backup_checked'] = now
    else:
        results['backup'] = True
    # An explicit opt-in survives a missing deployment or a deleted timer.
    state.pop('public_probe', None)
    state.pop('funnel_routes', None)
    if PILOT.is_file():
        metrics = {}
        for name in ('postgres', 'api', 'caddy'):
            check('pilot_' + name, lambda: healthy(name, pilot=True, measurements=metrics))
        if results['pilot_caddy'] and metrics:
            state['public_probe'] = metrics
        # Keep the actual hostname probe authoritative, even if a different
        # relay works. Optional diagnostics must never turn a failed check green.
        if PILOT_FUNNEL.is_file():
            try:
                report = json.loads(run('/usr/bin/python3', '-I', '-B',
                                        '/opt/trippocket/deploy/scripts/pilot.py', 'funnel-routes',
                                        cwd='/', timeout=18))
                if isinstance(report, dict) and 0 < len(report) <= 12:
                    state['funnel_routes'] = report
            except (OSError, ValueError, subprocess.SubprocessError):
                # The missing series in Grafana distinguishes this from a failed relay.
                pass
        check('pilot_timers', lambda: pilot_timers(now))
        check('pilot_backup', lambda: pilot_backup(now))
        check('pilot_ops', lambda: pilot_ops(now))
    return results


def telegram(text):
    cfg = json.loads(CONFIG.read_text())
    token, chat = cfg['token'], cfg['chat_id']
    if not re.fullmatch(r'[0-9]+:[A-Za-z0-9_-]+', token) or not re.fullmatch('[1-9][0-9]*', str(chat)):
        raise ValueError('Invalid notification settings')
    conn = http.client.HTTPSConnection('api.telegram.org', timeout=10)
    try:
        conn.request('POST', '/bot' + token + '/sendMessage',
                     json.dumps({'chat_id': chat, 'text': text}).encode(),
                     {'Content-Type': 'application/json'})
        response = conn.getresponse()
        return response.status == 200 and json.load(response).get('ok') is True
    finally:
        conn.close()


def heartbeat():
    token = TRACKER.read_text().strip().removeprefix('https://hb.tracker.ru/ping/')
    if not re.fullmatch('[a-f0-9]{32}', token):
        return False
    conn = http.client.HTTPSConnection('hb.tracker.ru', timeout=10)
    try:
        conn.request('GET', '/ping/' + token)
        response = conn.getresponse()
        return response.status == 200 and json.load(response).get('ok') is True
    finally:
        conn.close()


def signal(state):
    if not TRACKER.exists():
        return 'off'
    if set(state['alerts']) - WARNINGS:
        return 'paused'
    try:
        if heartbeat():
            return 'ok'
    except (OSError, ValueError, TypeError, AttributeError, http.client.HTTPException):
        pass
    return 'failed'


def advance(state, results, now, send):
    old = set(state.get('notified', []))
    counts = state.get('failures', {})
    for key, ok in results.items():
        counts[key] = 0 if ok else min(2, counts.get(key, 0) + 1)
    active = {k for k, n in counts.items() if k in results and n >= 2}
    state.update(checked=now, checks=results, failures=counts, alerts=sorted(active))
    state['delivery'] = 'local' if send is None else 'ok'
    if send is None or old == active:
        return
    lines = ['HomeServer']
    if active - old:
        lines += ['⚠️ ' + LABELS[k] for k in sorted(active - old)]
    if old - active:
        lines.append('✅ Восстановлено: ' + ', '.join(sorted(old - active)))
    try:
        if send('\n'.join(lines)):
            state['notified'] = sorted(active)
            return
    except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException):
        pass
    state['delivery'] = 'failed'


def report(state):
    print('UTC', datetime.datetime.fromtimestamp(state['checked'], datetime.timezone.utc).isoformat())
    print('Telegram', state['delivery'])
    print('Heartbeat', state.get('heartbeat', 'off'))
    for key, ok in state['checks'].items():
        print(key, 'OK' if ok else ('WARN' if key in WARNINGS else 'FAIL'), '' if ok else LABELS[key])


def failed(state):
    return bool(set(state['alerts']) - WARNINGS or state['delivery'] == 'failed'
                or state.get('heartbeat') == 'failed')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--status', action='store_true')
    parser.add_argument('--full', action='store_true')
    args = parser.parse_args()
    state = json.loads(STATE.read_text()) if STATE.exists() else {}
    if args.status:
        if not state:
            return 1
        report(state)
        return int(not 0 <= time.time() - state['checked'] < 900 or
                   failed(state))
    os.umask(0o077)
    now = int(time.time())
    results = checks(state, now, args.full)
    advance(state, results, now, telegram if CONFIG.exists() else None)
    state['heartbeat'] = signal(state)
    tmp = STATE.with_suffix('.tmp')
    tmp.write_text(json.dumps(state) + '\n')
    tmp.replace(STATE)
    report(state)
    return int(failed(state))


if __name__ == '__main__':
    sys.exit(main())
