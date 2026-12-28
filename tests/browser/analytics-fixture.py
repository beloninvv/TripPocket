"""Loopback-only test server. No HomeServer, SSH, production credentials or real reports."""
import json
from pathlib import Path
import signal
import sys
import tempfile
import threading

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'deploy/analytics'))
from access import Access
from report import ReportCache
from server import Dashboard

signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
html = json.loads(sys.stdin.readline())
with tempfile.TemporaryDirectory(prefix='trippocket-analytics-') as test:
    access = Access(Path(test) / 'sessions')
    clock = [1798235999]  # 00:59:59 in Moscow. Advance only through the test pipe.

    def tick():
        if sys.stdin.readline().strip() == 'hour':
            clock[0] += 1

    def report(source, label):
        count = 0

        def load():
            nonlocal count
            count += 1
            return html.replace('Активность аккаунтов', label + ' ' + str(count))

        return ReportCache(load, lambda: clock[0], source=source)

    reports = {'stage': report('stage', 'Домашний отчёт'), 'pilot': report('pilot', 'Синтетический отчёт')}
    with Dashboard(access, reports, port=0) as app:
        app.service_actions()
        print(json.dumps(dict(origin='http://' + app.host, ticket=access.issue())), flush=True)
        threading.Thread(target=tick, daemon=True).start()
        app.serve_forever(poll_interval=0.1)
