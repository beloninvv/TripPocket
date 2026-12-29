"""Static metrics and status endpoints on a Docker-internal network."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import ipaddress
import json
from pathlib import Path
import time


def render(sample, path, now):
    data = sample['metrics']
    if not 0 <= now - data['sample_timestamp_seconds'] < 105:
        return 503, 'stale'
    checks = sample['checks']
    def recent(key):
        return key in data and 0 <= now - data[key] <= 36 * 3600

    if path == '/metrics':
        lines = [f'home_{k} {v}' for k, v in data.items()]
        lines += [f'home_check{{name="{k}"}} {v}' for k, v in checks.items()]
        routes = sample.get('funnel_routes')
        if not isinstance(routes, dict) or len(routes) > 12:
            routes = {}
        for address, result in routes.items():
            # Use canonical, unscoped IPs only. Never expose a raw label or error.
            try:
                ip = ipaddress.ip_address(address)
            except ValueError:
                continue
            if not ip.is_global or ip.is_multicast or ip.is_reserved or str(ip) != address or '%' in address:
                continue
            label = f'{{address="{ip}"}}'
            if result in ('unreachable', 'failed'):
                status = -1 if result == 'unreachable' else 0
            elif type(result) in (float, int) and 0 <= result <= 18:
                status = 1
                lines.append(f'home_pilot_funnel_route_duration_seconds{label} {result}')
            else:
                continue
            lines.append(f'home_pilot_funnel_route_status{label} {status}')
        return 200, '\n'.join(lines) + '\n'
    targets = {
        '/ubuntu': data['monitor_fresh'] and all(checks.get(k) for k in ('disk', 'time', 'filter', 'ram', 'docker')),
        '/api': checks.get('api'),
        '/postgres': checks.get('postgres'),
        '/https': data['https_up'],
        '/backup': checks.get('backup') and checks.get('timer') and recent('backup_timestamp_seconds'),
        '/pilot': all(checks.get(k) for k in ('pilot_api', 'pilot_postgres', 'pilot_caddy')),
        '/pilot-backup': all(checks.get(k) for k in ('pilot_backup', 'pilot_timers', 'pilot_ops'))
                         and recent('pilot_backup_timestamp_seconds'),
    }
    if path == '/pilot-status':
        # Two bits for the Mac watcher. No logs, credentials or application data.
        if not data.get('monitor_fresh') or not all(
                name in checks for name in ('pilot_api', 'pilot_postgres', 'pilot_caddy',
                                             'pilot_backup', 'pilot_timers', 'pilot_ops')):
            return 503, 'missing'
        return 200, json.dumps({'pilot': bool(targets['/pilot']),
                                'pilot_backup': bool(targets['/pilot-backup'])})
    if path not in targets:
        return 404, 'unknown'
    return (200, 'ok') if targets[path] else (503, 'failed')


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        try:
            code, body = render(json.loads(Path('/sample/sample.json').read_text()), self.path, time.time())
        except (OSError, ValueError, KeyError, TypeError):
            code, body = 503, 'missing'
        self.send_response(code)
        self.send_header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
        self.send_header('Content-Length', str(len(body.encode())))
        self.end_headers()
        self.wfile.write(body.encode())

    def log_message(self, *args):
        pass


if __name__ == '__main__':
    HTTPServer(('0.0.0.0', 9100), Handler).serve_forever()
