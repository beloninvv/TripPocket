"""Publish allow-listed numbers only. No database or Docker socket access."""
import http.client
import json
import os
from pathlib import Path
import shutil
import socket
import ssl
import time

OUT = Path('/var/lib/home-observability')
STATUS = Path('/var/lib/home-server-monitor/status.json')
BACKUP = Path('/var/lib/docker/volumes/trippocket-stage_backup_state/_data/last-success-epoch')
BASE = Path('/opt/trippocket-stage/deploy')
CHECKS = 'disk ram time filter docker postgres api caddy https tls dbtls timer backup'.split()


def read_checks(now):
    try:
        state = json.loads(STATUS.read_text())
        if not 0 <= now - int(state['checked']) < 900:
            return {}
        return {key: int(state['checks'][key] is True) for key in CHECKS}
    except (OSError, KeyError, ValueError, TypeError):
        return {}


def probe():
    ctx = ssl.create_default_context(cafile=str(BASE / 'stage-ca.pem'))
    start = time.monotonic()
    with socket.create_connection(('127.0.0.1', 8443), 4) as raw:
        with ctx.wrap_socket(raw, server_hostname='192.168.1.245') as conn:
            expiry = ssl.cert_time_to_seconds(conn.getpeercert()['notAfter'])
            conn.sendall(b'GET /healthz HTTP/1.1\r\nHost: 192.168.1.245:8443\r\nConnection: close\r\n\r\n')
            with http.client.HTTPResponse(conn) as response:
                response.begin()
                if response.status != 200 or json.loads(response.read(1024)).get('status') != 'ok':
                    raise ValueError('Health check failed')
    return expiry, time.monotonic() - start


def collect(now):
    cpu = list(map(int, Path('/proc/stat').read_text().splitlines()[0].split()[1:9]))
    memory = {line.split(':')[0]: int(line.split()[1]) * 1024
              for line in Path('/proc/meminfo').read_text().splitlines() if line.startswith(('MemTotal:', 'MemAvailable:'))}
    disk = shutil.disk_usage('/')
    checks = read_checks(now)
    data = dict(sample_timestamp_seconds=now, cpu_total_ticks_total=sum(cpu),
                cpu_idle_ticks_total=cpu[3]+cpu[4], memory_bytes=memory['MemTotal'],
                available_memory_bytes=memory['MemAvailable'], disk_bytes=disk.total,
                free_disk_bytes=disk.free, monitor_fresh=int(bool(checks)), https_up=0)
    try:
        stamp = int(BACKUP.read_text())
        if 0 < stamp <= now:
            data['backup_timestamp_seconds'] = stamp
    except (OSError, ValueError):
        pass
    try:
        expiry, delay = probe()
        data.update(tls_expiry_seconds=expiry, https_duration_seconds=delay, https_up=1)
    except (OSError, KeyError, ValueError, AttributeError, http.client.HTTPException):
        pass
    return {'metrics': data, 'checks': checks}


if __name__ == '__main__':
    tmp = OUT / '.next'
    tmp.write_text(json.dumps(collect(int(time.time()))))
    os.chmod(tmp, 0o644)
    tmp.replace(OUT / 'sample.json')
