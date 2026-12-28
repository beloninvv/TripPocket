"""Isolated analytics tests. No Docker, operator keys, network egress or live wallets."""
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import Mock, patch
import json
import os
import runpy
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest

PANEL = Path(__file__).resolve().parents[2] / 'analytics'
sys.path.insert(0, str(PANEL))
from access import Access, LIFETIME, PAIR_LIFETIME, pair_loop
from report import ReportCache, read_report, live_reports, END, PILOT_END, EXPORT_SOCKET, PILOT_SOCKET, MAX_REPORT
from server import Dashboard


def wait_for(check):
    end = time.monotonic() + 4
    while not check():
        if time.monotonic() >= end:
            raise TimeoutError('No result')
        threading.Event().wait(.005)


class Base(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.store = self.root / 'sessions'
        self.now = 1800000000
        self.clock = lambda: self.now
        self.access = Access(self.store, self.clock, self.clock)

    def enroll(self):
        return self.access.connect(self.access.issue())


class Credentials(Base):
    def test_one_success_even_with_concurrent_redemptions(self):
        ticket = self.access.issue()
        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(self.access.connect, [ticket] * 16))
        self.assertEqual(1, sum(bool(key) for key in results))
        self.assertFalse(self.access.valid(ticket))
        self.assertFalse(self.access.valid(''))
        self.assertFalse(self.access.valid('x' * 43))

    def test_ticket_replacement_and_exact_expiry(self):
        first = self.access.issue()
        next_ticket = self.access.issue()
        self.assertIsNone(self.access.connect(first))
        self.now += PAIR_LIFETIME
        self.assertIsNone(self.access.connect(next_ticket))

    def test_restart_expiry_and_logout(self):
        key = self.enroll()
        other = self.enroll()
        self.assertNotIn(key, self.store.read_text())
        self.assertEqual(0o600, os.stat(self.store).st_mode & 0o777)
        restarted = Access(self.store, self.clock)
        self.assertTrue(restarted.valid(key))
        restarted.disconnect(key)
        self.assertFalse(Access(self.store, self.clock).valid(key))
        self.assertTrue(restarted.valid(other))
        self.now += LIFETIME
        self.assertFalse(restarted.valid(other))

    def test_limited_number_of_browsers(self):
        keys = [self.enroll() for _ in range(5)]
        self.assertFalse(self.access.valid(keys[0]))
        self.assertTrue(all(map(self.access.valid, keys[1:])))

    def test_broken_store_fails_closed(self):
        self.store.write_text('{"invalid": 0}')
        with self.assertRaises(ValueError):
            Access(self.store)

    def test_socket_issues_ticket_only(self):
        server = Mock()
        endpoint, client = socket.socketpair()
        server.accept.side_effect = [(endpoint, None), StopIteration]
        with client:
            with self.assertRaises(StopIteration):
                pair_loop(self.access, server)
            ticket = client.recv(128).decode('ascii').strip()
            self.assertRegex(ticket, r'^[A-Za-z0-9_-]{43}$')
            self.assertTrue(self.access.connect(ticket))


class CacheTests(Base):
    def setUp(self):
        super().setUp()
        self.runs = 0

        def compute():
            self.runs += 1
            return str(self.runs)

        self.cache = ReportCache(compute, self.clock, self.clock)

    def run_cache(self, manual=False):
        self.assertEqual(self.cache.refresh(manual), 'started')
        wait_for(lambda: not self.cache.state()['refreshing'])

    def test_refresh_on_start_and_hour_transition_without_a_browser(self):
        self.now = 1800000000 + 3590
        self.run_cache()
        self.assertEqual(self.cache.state()['next'], 1800003600)
        self.now += 9
        self.assertEqual(self.cache.refresh(), 'idle')
        self.now += 1
        self.run_cache()
        self.assertEqual(self.cache.state()['html'], '2')
        self.assertEqual(self.cache.state()['generated'], self.now)

    def test_manual_refresh_does_not_move_the_next_hour(self):
        self.run_cache()
        due = self.cache.state()['next']
        self.now += 100
        self.run_cache(True)
        self.assertEqual(self.cache.state()['next'], due)
        self.assertEqual(self.cache.refresh(True), 'limited')
        self.now += 30
        self.run_cache(True)
        self.assertEqual(self.runs, 3)

    def test_refresh_is_single_flight_and_reads_do_not_wait(self):
        self.run_cache()
        gate = threading.Event()
        self.addCleanup(gate.set)
        self.cache.load = lambda: gate.wait(timeout=3) and 'complete'
        self.assertEqual(self.cache.refresh(True), 'started')
        self.assertEqual(self.cache.refresh(True), 'running')
        self.assertEqual(self.cache.state()['html'], '1')
        self.assertTrue(self.cache.state()['refreshing'])
        gate.set()
        wait_for(lambda: self.cache.state()['html'] == 'complete')

    def test_failure_retains_report_temporarily_and_retries(self):
        self.run_cache()
        good = self.cache.state()
        self.now += 3600
        before = self.cache.load
        self.cache.load = lambda: 1 / 0
        self.run_cache()
        self.assertEqual(self.cache.state()['html'], good['html'])
        self.assertEqual(self.cache.state()['generated'], good['generated'])
        self.assertEqual(self.cache.state()['next'], self.now + 300)
        self.assertTrue(self.cache.state()['failed'])
        self.now += 300
        self.cache.load = before
        self.run_cache()
        self.assertFalse(self.cache.state()['failed'])
        self.assertEqual(self.cache.state()['html'], '2')
        self.now += 86400
        self.assertIsNone(self.cache.state()['html'])

    def test_time_correction_forces_fresh_data(self):
        self.run_cache()
        self.now -= 600
        self.assertIsNone(self.cache.state()['html'])
        self.run_cache()
        self.assertEqual(self.cache.state()['html'], '2')


class ExportTests(Base):
    def test_isolated_loaders_and_serial_execution(self):
        self.assertEqual(list(live_reports(False)), ['stage'])
        reports = live_reports(True)
        occupied = threading.Event()
        release = threading.Event()
        self.addCleanup(release.set)

        def fetch(path, end):
            if path == EXPORT_SOCKET and end == END:
                occupied.set()
                release.wait(timeout=3)
                return 'stage-only'
            if path == PILOT_SOCKET and end == PILOT_END:
                return 'pilot-only'
            raise ValueError('Wrong export binding')

        with patch('report.read_report', side_effect=fetch) as reader:
            reports['stage'].refresh()
            self.assertTrue(occupied.wait(timeout=2))
            self.assertEqual(reports['pilot'].refresh(), 'started')
            self.assertEqual(reader.call_count, 1)
            self.assertTrue(reports['pilot'].state()['refreshing'])
            release.set()
            wait_for(lambda: not any(r.state()['refreshing'] for r in reports.values()))
            self.assertEqual(reader.call_count, 2)
            self.assertEqual(reports['stage'].state()['html'], 'stage-only')
            self.assertEqual(reports['pilot'].state()['html'], 'pilot-only')

    def test_fixed_pilot_export_guard(self):
        # Replace the two absolute paths in a copy. No host files, Compose or Docker.
        original = (PANEL / 'pilot/export-pilot.sh').read_text()
        self.assertIn('cd /opt/trippocket/deploy\n', original)
        self.assertIn('export PATH=/usr/local/sbin:', original)
        script = original.replace('cd /opt/trippocket/deploy', 'cd "$MOCK"').replace(
            'export PATH=/', 'export PATH="$MOCK":/')
        docker = self.root / 'docker'
        docker.write_text("""#!/bin/bash
set -eu
if [[ $1 == inspect ]]; then
    printf '%s' "$VOLUME"
elif [[ $1 == compose && $6 == config ]]; then
    printf '%s' "$MODEL"
elif [[ $1 == compose && $6 == ps ]]; then
    printf '%s' "$PG"
else
    exit 1
fi
""")
        docker.chmod(0o700)
        (self.root / 'scripts').mkdir()
        exporter = self.root / 'scripts/metrics-report.sh'
        exporter.write_text("""#!/bin/bash
set -eu
[[ "$COMPOSE_PROJECT_NAME" == trippocket-pilot && -z "${COMPOSE_FILE:-}" && -z "${COMPOSE_EXTRA_FILE:-}" ]] || exit 1
if read -r line; then exit 2; fi
printf 'fixed HTML'
exit "$RC"
""")
        exporter.chmod(0o700)
        project = 'trippocket-pilot'
        volume = project + '_postgres_data'
        model = dict(name=project, volumes=dict(postgres_data=dict(name=volume)),
                     networks=dict(db=dict(name=project+'_db')),
                     services=dict(migrate=dict(networks=dict(db={}), image=project+'-server:local')))
        config = self.root / 'compose.env'
        config.write_text('COMPOSE_PROJECT_NAME=trippocket-pilot\n')

        def run(*args, **changes):
            env = dict(MOCK=str(self.root), MODEL=json.dumps(model), RC='0',
                       VOLUME=volume, PG='a'*64, COMPOSE_FILE='foreign', COMPOSE_EXTRA_FILE='foreign')
            env.update(changes)
            return subprocess.run(['bash', '-c', script, 'test', *args], env=env,
                                  input=b'ignored\n', capture_output=True)

        ok = run()
        self.assertEqual(ok.returncode, 0, ok.stderr)
        self.assertEqual(ok.stdout, b'fixed HTML' + PILOT_END)
        for result in [run('stage'), run(PG=''), run(PG='bad id'), run(VOLUME='foreign'),
                       run(RC='1'), run(MODEL=json.dumps(model).replace('trippocket-pilot_db', 'stage_db')),
                       run(MODEL=json.dumps(model).replace('trippocket-pilot-server', 'stage-server'))]:
            self.assertNotEqual(0, result.returncode)
            self.assertNotIn(PILOT_END, result.stdout)
        config.write_text('COMPOSE_PROJECT_NAME=trippocket-stage\n')
        self.assertNotEqual(0, run().returncode)

    def test_socket_integrity_and_input_boundary(self):
        html = ("<!doctype html><html><meta http-equiv=\"Content-Security-Policy\" "
                "content=\"default-src 'none'\"><header>Закрытый отчёт</header>"
                "<main>Первые 7 суток · DAU · D30</main></html>").encode()
        with socket.socket(socket.AF_UNIX) as server:
            path = str(self.root / 'export')
            server.bind(path)
            server.listen()

            def send(data):
                conn, _ = server.accept()
                with conn:
                    conn.sendall(data)

            with ThreadPoolExecutor(max_workers=1) as pool:
                job = pool.submit(send, html + END)
                self.assertIn('<main>', read_report(path))
                job.result()
                job = pool.submit(send, html + PILOT_END)
                self.assertIn('<main>', read_report(path, PILOT_END))
                job.result()
                job = pool.submit(send, html + END)
                with self.assertRaises(ValueError):
                    read_report(path, PILOT_END)
                job.result()
                for bad in [html, html + PILOT_END, b'broken' + END, html.replace(b'<main>', b'<script>') + END,
                            html.replace(b'DAU', b'DAU info@foo.test') + END, b'x' * (MAX_REPORT + 1)]:
                    job = pool.submit(send, bad)
                    with self.assertRaises(ValueError):
                        read_report(path)
                    job.result()


class HTTP(Base):
    with_pilot = False

    def setUp(self):
        super().setUp()
        cache = ReportCache(lambda: 'fake account aggregates', self.clock, self.clock)
        reports = {'stage': cache}
        if self.with_pilot:
            reports['pilot'] = ReportCache(lambda: 'pilot-only', self.clock, self.clock, source='pilot')
        self.app = Dashboard(self.access, reports, 0)
        self.addCleanup(self.app.server_close)
        self.origin = 'http://' + self.app.host
        self.thread = threading.Thread(target=self.app.serve_forever, args=(.03,), daemon=True)
        self.thread.start()
        self.addCleanup(self.app.shutdown)
        wait_for(lambda: all(r.state()['html'] for r in reports.values()))

    def send(self, path, key=None, post=False, headers=None, body=None):
        client = HTTPConnection(self.app.host, timeout=3)
        info = {}
        if post:
            info['Origin'] = self.origin
        if key:
            info['Authorization'] = 'Bearer ' + key
        info.update(headers or {})
        try:
            client.request('POST' if post else 'GET', path, body=body, headers=info)
            response = client.getresponse()
            return response.status, response.read(), response.headers
        finally:
            client.close()

    def test_no_public_report_or_secret(self):
        key = self.enroll()
        self.assertEqual(self.app.server_address[0], '127.0.0.1')
        for path in ['/', '/panel.js', '/panel.css']:
            code, data, headers = self.send(path)
            self.assertEqual(200, code)
            self.assertNotIn(key.encode(), data)
            self.assertNotIn(b'fake account', data)
            self.assertIn('no-store', headers['Cache-Control'])
            self.assertIn("frame-ancestors 'none'", headers['Content-Security-Policy'])
            self.assertNotIn('Access-Control-Allow-Origin', headers)
            self.assertNotIn('Set-Cookie', headers)
        for path in ['/api/ticket', '/private-report.html', '/data', '/server.py', '/api/report?x=1']:
            self.assertEqual(self.send(path, key)[0], 404)
        self.assertEqual(self.send('/api/report', headers={'Cookie': 'session=' + key})[0], 401)
        self.assertEqual(self.send('/api/refresh', post=True)[0], 401)
        self.assertEqual(self.send('/api/disconnect', post=True)[0], 401)

    def test_exact_host_origin_and_no_bodies(self):
        key = self.enroll()
        for bad in [{'Origin': 'null'}, {'Host': 'example.test'}, {'Origin': 'https://example.test'},
                    {'Sec-Fetch-Site': 'cross-site'}, {'Origin': 'http://127.0.0.1:13000'}]:
            with self.subTest(headers=bad):
                self.assertEqual(self.send('/api/refresh', key, True, bad)[0], 403)
        self.assertEqual(self.send('/api/report', key, headers={'Host': 'localhost'})[0], 403)
        self.assertEqual(self.send('/api/refresh', key, True, body='{}')[0], 403)
        self.assertEqual(self.send('/api/report', key, headers={'Sec-Fetch-Site': 'cross-site'})[0], 403)

    def test_lifecycle_and_refresh(self):
        ticket = self.access.issue()
        code, result, _ = self.send('/api/connect', ticket, True)
        self.assertEqual(code, 200)
        key = json.loads(result)['key']
        self.assertEqual(self.send('/api/connect', ticket, True)[0], 401)
        report = json.loads(self.send('/api/report', key)[1])
        self.assertIn('fake account', report['html'])
        self.assertEqual(report['source'], 'stage')
        if not self.with_pilot:
            self.assertEqual(report['sources'], ['stage'])
            self.assertEqual(self.send('/api/report', key, headers={'X-Report-Source': 'pilot'})[0], 404)
        headers = {'X-Report-Version': report['version']}
        self.assertNotIn('html', json.loads(self.send('/api/report', key, headers=headers)[1]))
        self.assertEqual(self.send('/api/refresh', key, True)[0], 202)
        wait_for(lambda: not self.app.reports['stage'].state()['refreshing'])
        self.assertIn('html', json.loads(self.send('/api/report', key, headers=headers)[1]))
        self.assertEqual(self.send('/api/refresh', key, True)[0], 429)
        self.assertEqual(self.send('/api/disconnect', key, True)[0], 204)
        self.assertEqual(self.send('/api/report', key)[0], 401)


class TwoSources(HTTP):
    with_pilot = True

    def test_refuse_mislabeled_or_shared_cache(self):
        stage = self.app.reports['stage']
        pilot = self.app.reports['pilot']
        for invalid in ({'stage': pilot}, {'stage': stage, 'pilot': stage}, {'pilot': pilot}):
            with self.assertRaises(ValueError):
                Dashboard(self.access, invalid, 0)

    def test_explicit_and_default_sources_and_version_isolation(self):
        key = self.enroll()
        stage = json.loads(self.send('/api/report', key)[1])
        default = json.loads(self.send('/api/report', key, headers={'X-Report-Source': 'default'})[1])
        self.assertEqual(default['source'], 'pilot')
        self.assertEqual(default['html'], 'pilot-only')
        self.assertEqual(set(default['sources']), {'stage', 'pilot'})
        self.assertNotEqual(stage['version'], default['version'])
        headers = {'X-Report-Source': 'stage', 'X-Report-Version': default['version']}
        self.assertEqual(json.loads(self.send('/api/report', key, headers=headers)[1]), stage)
        headers = {'X-Report-Source': 'pilot', 'X-Report-Version': stage['version']}
        self.assertEqual(self.send('/api/report', headers=headers)[0], 401)
        self.assertEqual(self.send('/api/refresh', post=True, headers=headers)[0], 401)
        self.assertEqual(self.send('/api/refresh', key, True, headers)[0], 202)
        wait_for(lambda: not self.app.reports['pilot'].state()['refreshing'])
        self.assertEqual(self.send('/api/refresh', key, True, headers)[0], 429)
        self.assertEqual(json.loads(self.send('/api/report', key)[1]), stage)
        self.assertEqual(self.send('/api/refresh', key, True, {'X-Report-Source': 'stage'})[0], 202)

    def test_source_names_are_exact_and_unambiguous(self):
        key = self.enroll()
        for value in ('unknown', 'stage,pilot', '', 'Pilot', 'both'):
            header = {'X-Report-Source': value}
            self.assertEqual(self.send('/api/report', key, headers=header)[0], 400)
            self.assertEqual(self.send('/api/refresh', key, True, header)[0], 400)
        client = HTTPConnection(self.app.host, timeout=3)
        self.addCleanup(client.close)
        client.putrequest('GET', '/api/report')
        client.putheader('Authorization', 'Bearer ' + key)
        for value in ('stage', 'pilot'):
            client.putheader('X-Report-Source', value)
        client.endheaders()
        self.assertEqual(client.getresponse().status, 400)

    def test_pilot_outage_never_returns_stage_data(self):
        key = self.enroll()
        pilot = self.app.reports['pilot']
        pilot.load = Mock(side_effect=RuntimeError('test'))
        self.now += 3600
        wait_for(lambda: pilot.state()['failed'])
        stale = json.loads(self.send('/api/report', key, headers={'X-Report-Source': 'pilot'})[1])
        self.assertTrue(stale['failed'])
        self.assertEqual(stale['html'], 'pilot-only')
        self.now += 86400
        expired = json.loads(self.send('/api/report', key, headers={'X-Report-Source': 'default'})[1])
        self.assertEqual(expired['source'], 'pilot')
        self.assertIsNone(expired['html'])
        wait_for(lambda: self.app.reports['stage'].state()['html'])
        self.assertEqual(json.loads(self.send('/api/report', key)[1])['html'], 'fake account aggregates')


class Launcher(unittest.TestCase):
    def test_no_ticket_if_the_panel_is_unreachable(self):
        script = runpy.run_path(str(PANEL / 'TripPocket Analytics.command'))
        error = subprocess.CalledProcessError(1, 'panels.py')
        with patch.object(subprocess, 'run', side_effect=error) as preflight, \
                patch.object(subprocess, 'check_output') as commands:
            with self.assertRaises(subprocess.CalledProcessError):
                script['launch']()
            commands.assert_not_called()
            self.assertEqual(preflight.call_args.args[0][-1], '--analytics')
            self.assertTrue(preflight.call_args.kwargs['check'])

    def test_private_ssh_setup_and_no_ticket_in_argv(self):
        script = runpy.run_path(str(PANEL / 'TripPocket Analytics.command'))
        token = 's' * 43
        answers = [b'Master running (pid=1234)', b'n127.0.0.1:13002']
        with patch.object(subprocess, 'check_output', side_effect=answers+[token.encode()]+answers) as commands:
            self.assertEqual(script['pair'](), token)
            self.assertIn('StrictHostKeyChecking=yes', commands.call_args_list[2].args[0])
        with patch.object(subprocess, 'run') as command:
            script['open_panel'](token)
            self.assertNotIn(token, repr(command.call_args.args))
            self.assertIn(('#'+token).encode(), command.call_args.kwargs['input'])

    def test_refuses_a_different_local_listener(self):
        script = runpy.run_path(str(PANEL / 'TripPocket Analytics.command'))
        with patch.object(subprocess, 'check_output', side_effect=[b'Master running (pid=12)', b'n127.0.0.1:12999']):
            with self.assertRaises(RuntimeError):
                script['pair']()


if __name__ == '__main__':
    unittest.main()
