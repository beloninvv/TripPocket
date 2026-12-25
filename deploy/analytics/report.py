"""In-memory cache of the existing HTML report. No database or Docker access."""
import re
import secrets
import socket
import sys
import threading
import time

EXPORT_SOCKET = '/run/trippocket-analytics-export.sock'
END = b'\nTRIPPOCKET-REPORT-COMPLETE\n'
MAX_REPORT = 512 * 1024
HOUR = 3600
RETRY = 300
COOLDOWN = 30


def read_report(path=EXPORT_SOCKET):
    # The privileged side accepts no input. Reject partial output even when
    # the CLI prints a full page and subsequently exits with an error.
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(45)
        client.connect(path)
        with client.makefile('rb') as stream:
            data = stream.read(MAX_REPORT + 1)
    if len(data) > MAX_REPORT or not data.endswith(END):
        raise ValueError('Incomplete report')
    html = data[:-len(END)].decode('utf-8')
    if (not html.startswith('<!doctype html>') or not html.rstrip().endswith('</html>')
            or not all(item in html for item in ('Content-Security-Policy', "default-src 'none'",
                                                'Закрытый отчёт', 'Первые 7 суток', 'DAU', 'D30'))
            or re.search(r'<script|<iframe|<object|<link|<form|<embed|https?://|@import|[\w.+-]+@[\w.-]+\.[a-z]+',
                         html, re.I)):
        raise ValueError('Unexpected report')
    # The live toolbar replaces only the standalone document's brand row.
    return re.sub(r'<header>.*?</header>', '', html, count=1, flags=re.S)


class ReportCache:
    """Refresh at startup and the start of each hour, even with no visitors."""
    def __init__(self, load=read_report, clock=time.time, monotonic=time.monotonic):
        self.load = load
        self.clock = clock
        self.monotonic = monotonic
        self.lock = threading.Lock()
        self.document = None
        self.generated = None
        self.version = None
        self.busy = False
        self.failed = False
        self.due = 0
        self.manual_after = 0

    def refresh(self, manual=False):
        with self.lock:
            now = int(self.clock())
            if self.busy:
                return 'running'
            if manual:
                if self.monotonic() < self.manual_after:
                    return 'limited'
                self.manual_after = self.monotonic() + COOLDOWN
            elif now < self.due <= now + HOUR:
                return 'idle'
            self.busy = True
        threading.Thread(target=self._rebuild, args=(now,), daemon=True).start()
        return 'started'

    def _rebuild(self, started):
        ok = False
        try:
            html = self.load()
            ok = True
        except Exception:
            # Keep database errors, paths, report contents and credentials out of HTTP and logs.
            print('Analytics refresh failed. Retrying in five minutes.', file=sys.stderr, flush=True)
        finally:
            with self.lock:
                now = int(self.clock())
                self.busy = False
                self.failed = not ok
                boundary = (started // HOUR + 1) * HOUR
                if ok:
                    self.document = html
                    self.generated = started
                    self.version = secrets.token_hex(12)
                    # A generation spanning midnight must be repeated for the new day.
                    self.due = boundary
                    print('Analytics refresh complete.', file=sys.stderr, flush=True)
                else:
                    self.due = min(now + RETRY, (now // HOUR + 1) * HOUR)

    def state(self, seen=None):
        with self.lock:
            now = int(self.clock())
            age = now - self.generated if self.generated is not None else None
            if age is not None and not 0 <= age < 24 * HOUR:
                self.document = self.generated = self.version = None
            result = dict(generated=self.generated, version=self.version, next=self.due or None,
                          untilNext=max(0, self.due - now), failed=self.failed, refreshing=self.busy,
                          cooldown=max(0, int(self.manual_after - self.monotonic() + .999)))
            if not self.version or self.version != seen:
                result['html'] = self.document
            return result
