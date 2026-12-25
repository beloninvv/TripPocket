"""Check the Mac's existing SSH forwards and recover a confirmed stalled tunnel."""
from concurrent.futures import ThreadPoolExecutor
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

BASE = Path.home() / 'Library/Application Support/HomeServer'
JOB = f'gui/{os.getuid()}/local.homeserver.panels'
TARGETS = {
    'grafana': (13000, '/api/health'),
    'kuma': (13001, '/dashboard'),
    'analytics': (13002, '/'),
}


def run(*args, timeout=6, data=None):
    try:
        result = subprocess.run(
            args, stdin=subprocess.DEVNULL if data is None else None, input=data,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, check=True, timeout=timeout)
        return result.stdout
    except (OSError, subprocess.SubprocessError):
        return None


def owner():
    """Require all three loopback listeners on one known SSH process."""
    status = run('/usr/bin/ssh', '-F', BASE / 'ssh_config', '-S', BASE / 'control',
                 '-O', 'check', 'home-panels', timeout=2)
    match = re.search(rb'Master running \(pid=(\d+)\)', status or b'')
    # A wedged control socket may not answer. Fall back only to the PID of
    # this Mac's registered job. Pairing independently requires a live master.
    pid = int(match[1]) if match else managed_pid()
    if not pid:
        return None
    listeners = run('/usr/sbin/lsof', '-nP', '-a', '-c', 'ssh', '-p', str(pid), '-iTCP:13000-13002',
                    '-sTCP:LISTEN', '-Fpn', timeout=3)
    addresses = {s for s in (listeners or b'').splitlines() if s.startswith(b'n')}
    if addresses == {f'n127.0.0.1:{port}'.encode() for port, _ in TARGETS.values()}:
        return pid
    return None


def managed_pid():
    """None means unregistered, zero means registered but currently between runs."""
    job = run('/bin/launchctl', 'print', JOB, timeout=3)
    if job is None:
        return None
    match = re.search(rb'^\s*pid = (\d+)$', job, re.M)
    return int(match[1]) if match else 0


def check(name):
    # None means no HTTP response. Even a 503 proves that forwarding works.
    port, path = TARGETS[name]
    reply = run('/usr/bin/curl', '-q', '--noproxy', '*', '--silent', '--max-time', '3',
                '--max-filesize', '262144', '--write-out', '\n%{http_code}',
                f'http://127.0.0.1:{port}{path}', timeout=4)
    if not reply:
        return None
    body, _, code = reply.rpartition(b'\n')
    if code != b'200':
        return False
    if name == 'grafana':
        try:
            return json.loads(body).get('database') == 'ok'
        except (ValueError, AttributeError):
            return False
    if name == 'kuma':
        return b'<title>Uptime Kuma</title>' in body
    return b'<title>TripPocket Analytics</title>' in body


def probe():
    with ThreadPoolExecutor(max_workers=len(TARGETS)) as pool:
        return dict(zip(TARGETS, pool.map(check, TARGETS)))


def responding(results):
    return any(value is not None for value in results.values())


def fresh_connection():
    # No shell, browser credentials or report data. Bypass the old control socket
    # and keep the same restricted identity, pinned host key and route selection.
    candidates = [
        ('127.0.0.1:13002', 13002, '/', b'<title>TripPocket Analytics</title>'),
        ('172.31.58.2:3000', 13000, '/public/img/grafana_icon.svg', b'<svg'),
    ]
    for destination, port, path, marker in candidates:
        request = f'GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n'
        response = run('/usr/bin/ssh', '-F', BASE / 'ssh_config', '-S', 'none', '-T',
                       '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
                       '-o', 'ControlMaster=no', '-o', 'ClearAllForwardings=yes',
                       '-W', destination, 'home-panels', timeout=8, data=request.encode())
        if response and re.search(rb'^HTTP/1\.[01] 200 ', response, re.M) and marker in response:
            return True
    return False


def wait_for_master(previous):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        pid = owner()
        if pid and pid != previous:
            results = probe()
            if responding(results):
                return results
        time.sleep(0.35)
    return dict.fromkeys(TARGETS)


def ensure():
    """Share recovery between the existing watcher and both manual launchers."""
    missing = dict.fromkeys(TARGETS)
    pid = owner()
    if pid:
        first = probe()
        if responding(first):
            return first, 'connected'
    # Serialize repairs. Never start a competing SSH master or stop a different job.
    with (BASE / 'panels.lock').open('a+') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return wait_for_master(None), 'busy'
        managed = managed_pid()
        if pid and managed != pid and owner() != pid:
            return wait_for_master(pid), 'changed'
        if managed is None or (pid and managed != pid):
            return missing, 'unmanaged'
        if managed and not pid:
            return wait_for_master(None), 'starting'
        fresh = fresh_connection()
        if owner() != pid or managed_pid() != managed:
            return wait_for_master(pid), 'changed'
        if pid:
            second = probe()
            if responding(second):
                return second, 'transient'
        if not fresh:
            return missing, 'unreachable'
        # A concurrent reconnect can happen during a slow HTTP request.
        if managed_pid() != managed or owner() != pid:
            return wait_for_master(pid), 'changed'
        lock.seek(0)
        stamp = lock.read(24).strip()
        if stamp.isdigit() and 0 <= time.time() - int(stamp) < 60:
            return missing, 'cooldown'
        lock.seek(0)
        lock.truncate()
        lock.write(str(int(time.time())))
        lock.flush()
        flags = ['-k'] if pid else []
        if run('/bin/launchctl', 'kickstart', *flags, JOB, timeout=8) is None:
            return missing, 'start_failed'
        return wait_for_master(pid), 'restarted' if pid else 'started'


if __name__ == '__main__':
    os.umask(0o077)
    statuses, _ = ensure()
    requested = ('analytics',) if sys.argv[1:] == ['--analytics'] else ('grafana', 'kuma')
    if not any(statuses[key] is True for key in requested):
        sys.exit('Панели HomeServer пока недоступны. Проверьте подключение к сети.')
