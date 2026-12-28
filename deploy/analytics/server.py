"""Private TripPocket Analytics, served only on host loopback through the panels tunnel."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sys
import threading

# Run with python3 -I -B. Only the root-owned install directory is added.
ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
from access import Access, pair_loop, pair_socket
from report import live_reports

PORT = 13002
POLICY = ("default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
          "connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; form-action 'none'; "
          "base-uri 'none'; object-src 'none'")
ASSETS = {'/': ('text/html', 'index.html'), '/panel.js': ('text/javascript', 'panel.js'),
          '/panel.css': ('text/css', 'panel.css')}


class Dashboard(ThreadingHTTPServer):
    request_queue_size = 24

    def __init__(self, access, reports, port=PORT):
        self.access = access
        if (set(reports) not in ({'stage'}, {'stage', 'pilot'})
                or any(name != cache.source for name, cache in reports.items())):
            raise ValueError('Expected independent report caches')
        self.reports = reports
        self.default = 'pilot' if 'pilot' in reports else 'stage'
        self.slots = threading.BoundedSemaphore(16)
        self.assets = {url: (mime, (ROOT / 'web' / file).read_bytes())
                       for url, (mime, file) in ASSETS.items()}
        super().__init__(('127.0.0.1', port), Handler)
        self.host = f'127.0.0.1:{self.server_port}'

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        request.settimeout(6)
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()

    def handle_error(self, request, client_address):
        # Never log a request, browser session, ticket, path or response.
        print('Analytics request interrupted.', flush=True)

    def service_actions(self):
        for report in self.reports.values():
            report.refresh()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send_error(self, code, message=None, explain=None):
        self.answer(code)

    def answer(self, code, data=b'', mime='text/plain'):
        self.close_connection = True
        self.send_response_only(code)
        for name, value in {
            'Cache-Control': 'private, no-store', 'Content-Security-Policy': POLICY,
            # With no-referrer, WebKit replaces the Origin of a local POST
            # with null. Keep exact Origin enforcement and never refer off-site.
            'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
            'Cross-Origin-Resource-Policy': 'same-origin', 'Cross-Origin-Opener-Policy': 'same-origin',
            'X-Content-Type-Options': 'nosniff', 'Connection': 'close',
        }.items():
            self.send_header(name, value)
        if code != 204:
            self.send_header('Content-Type', mime + '; charset=utf-8')
            self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        if self.command != 'HEAD' and data:
            self.wfile.write(data)

    def json(self, data, status=200):
        self.answer(status, json.dumps(data, ensure_ascii=False).encode(), 'application/json')

    def allowed(self):
        headers = self.headers
        site = headers.get_all('Sec-Fetch-Site', [])
        origin = headers.get_all('Origin', [])
        return (headers.get_all('Host') == [self.server.host]
                and (origin == ['http://' + self.server.host] or (not origin and self.command != 'POST'))
                and (not site or site in (['none'], ['same-origin']) or self.path == '/')
                and 'Transfer-Encoding' not in headers and 'Expect' not in headers
                and headers.get_all('Content-Length', ['0']) == ['0'])

    def token(self):
        values = self.headers.get_all('Authorization', [])
        if len(values) != 1 or not values[0].startswith('Bearer '):
            return ''
        return values[0][7:]

    def snapshot(self, refresh=False):
        # A tab opened before the update has no selector. Preserve its original
        # source until reload. Never substitute one environment for the other.
        values = self.headers.get_all('X-Report-Source', ['stage'])
        if len(values) != 1 or values[0] not in ('default', 'stage', 'pilot'):
            return self.answer(400)
        source = self.server.default if values[0] == 'default' else values[0]
        cache = self.server.reports.get(source)
        if cache is None:
            return self.answer(404)
        code = 200
        if refresh:
            code = 429 if cache.refresh(manual=True) == 'limited' else 202
        data = cache.state(self.headers.get('X-Report-Version'))
        data.update(source=source, sources=list(self.server.reports))
        return self.json(data, code)

    def do_GET(self):
        if not self.allowed():
            return self.answer(403)
        if self.path in self.server.assets:
            mime, data = self.server.assets[self.path]
            return self.answer(200, data, mime)
        if self.path != '/api/report':
            return self.answer(404)
        if not self.server.access.valid(self.token()):
            return self.answer(401)
        return self.snapshot()

    do_HEAD = do_GET

    def do_POST(self):
        if not self.allowed():
            return self.answer(403)
        access = self.server.access
        if self.path == '/api/connect':
            key = access.connect(self.token())
            return self.json({'key': key}) if key else self.answer(401)
        if self.path not in ('/api/refresh', '/api/disconnect'):
            return self.answer(404)
        if not access.valid(self.token()):
            return self.answer(401)
        if self.path == '/api/disconnect':
            access.disconnect(self.token())
            return self.answer(204)
        return self.snapshot(refresh=True)


if __name__ == '__main__':
    access = Access('/var/lib/trippocket-analytics/browsers.json')
    listener = pair_socket()
    reports = live_reports(os.environ.get('TRIPPOCKET_ANALYTICS_PILOT') == '1')
    with listener, Dashboard(access, reports) as app:
        threading.Thread(target=pair_loop, args=(access, listener), daemon=True).start()
        app.service_actions()
        app.serve_forever(poll_interval=3)
