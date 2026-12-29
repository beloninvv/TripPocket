import fcntl
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import collect
import panels
import serve
import watch


class PanelsTest(unittest.TestCase):
    def test_dashboard_distinguishes_no_data_from_failure(self):
        board = json.loads((Path(__file__).parent / 'dashboards/home.json').read_text())
        tiles = [p for p in board['panels'] if p['title'] in {
            'Сбор данных', 'Ubuntu', 'API', 'PostgreSQL', 'Вход · HTTPS', 'Расписание', 'Архив в Яндексе'
        }]
        self.assertEqual(len(tiles), 7)
        for tile in tiles:
            with self.subTest(tile=tile['title']):
                labels = tile['fieldConfig']['defaults']['mappings'][0]['options']
                self.assertEqual({k: v['text'] for k, v in labels.items()},
                                 {'-1': 'НЕТ ДАННЫХ', '0': 'СБОЙ', '1': 'OK'})
                query = tile['targets'][0]['expr']
                self.assertIn('time() - timestamp(up{job="home"}) < 105', query)
                self.assertTrue(query.endswith('or on() vector(-1)'))
                if tile['title'] != 'Сбор данных':
                    self.assertIn('up{job="home"} == 1', query)

    def setUp(self):
        self.now = 1800000000
        self.sample = {
            'metrics': {'sample_timestamp_seconds': self.now, 'monitor_fresh': 1,
                        'https_up': 1, 'backup_timestamp_seconds': self.now - 3600},
            'checks': {key: 1 for key in collect.CHECKS},
        }

    def test_expired_sample(self):
        for path in ['/api', '/postgres', '/https', '/ubuntu', '/backup', '/metrics']:
            self.assertEqual(serve.render(self.sample, path, self.now)[0], 200)
            for delta in [-30, 106]:
                self.assertEqual(serve.render(self.sample, path, self.now + delta)[0], 503)

    def test_status_age_and_allowlist(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'status'
            data = dict(checked=self.now, checks={k: True for k in collect.CHECKS})
            data['checks']['extra'] = 'private'
            path.write_text(json.dumps(data))
            with patch.object(collect, 'STATUS', path):
                self.assertEqual(set(collect.read_checks(self.now)), set(collect.CHECKS))
                self.assertEqual(collect.read_checks(self.now+900), {})
                self.assertEqual(collect.read_checks(self.now-1), {})
                path.write_text('broken')
                self.assertEqual(collect.read_checks(self.now), {})

    def test_only_public_address_labels_and_safe_measurements_reach_metrics(self):
        data = dict(checked=self.now, checks={'pilot_caddy': False}, funnel_routes={
            '1.1.1.1': 0.42, '8.8.8.8': 'failed', '2606:4700:4700::1111': 'unreachable',
            '127.0.0.1': 3, '1.0.0.1': False, '9.9.9.9': 150, '224.0.0.1': 3,
            '8.8.4.4': 'extra', '2606:4700:4700::1111%extra': 4, 'bad"\nsecret': 1})
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'status'
            path.write_text(json.dumps(data))
            with patch.object(collect, 'STATUS', path):
                routes = {}
                collect.read_checks(self.now, routes=routes)
                self.assertEqual(routes, {'1.1.1.1': 0.42, '8.8.8.8': 'failed',
                                          '2606:4700:4700::1111': 'unreachable'})
                stale = {}
                collect.read_checks(self.now + 901, routes=stale)
                self.assertFalse(stale)
        sample = dict(self.sample, funnel_routes=routes)
        code, output = serve.render(sample, '/metrics', self.now)
        self.assertEqual(code, 200)
        self.assertIn('home_pilot_funnel_route_status{address="1.1.1.1"} 1\n', output)
        self.assertIn('home_pilot_funnel_route_status{address="8.8.8.8"} 0\n', output)
        self.assertIn('home_pilot_funnel_route_status{address="2606:4700:4700::1111"} -1\n', output)
        self.assertIn('home_pilot_funnel_route_duration_seconds{address="1.1.1.1"} 0.42\n', output)
        self.assertEqual(output.count('home_pilot_funnel_route_duration_seconds'), 1)
        self.assertNotIn('secret', output)
        self.assertNotIn('1.1.1.1', serve.render(sample, '/pilot-status', self.now)[1])

    def test_bad_optional_route_sample_does_not_break_other_metrics(self):
        for report in (None, [], {'bad"\nlabel': 1}, {'10.0.0.1': 1},
                       {'ff02::1': 'failed'}, {'8.8.8.8': True}, {'1.1.1.1': -1},
                       {f'8.8.8.{x}': 1 for x in range(13)}):
            with self.subTest(report=report):
                sample = dict(self.sample, funnel_routes=report)
                code, output = serve.render(sample, '/metrics', self.now)
                self.assertEqual(code, 200)
                self.assertIn('home_monitor_fresh 1', output)
                self.assertNotIn('funnel_route', output)

    def test_dashboard_distinguishes_unroutable_addresses_and_does_not_invent_latency(self):
        board = json.loads((Path(__file__).parent / 'dashboards/home.json').read_text())
        charts = {panel['id']: panel for panel in board['panels']}
        self.assertEqual(len(charts), len(board['panels']))
        status, latency = charts[22], charts[23]
        for panel in (status, latency):
            self.assertEqual(panel['targets'][0]['legendFormat'], '{{address}}')
        query = status['targets'][0]
        self.assertTrue(query['instant'])
        self.assertIn('home_pilot_funnel_route_status', query['expr'])
        self.assertIn('time() - timestamp(up{job="home"}) < 105', query['expr'])
        self.assertIn('up{job="home"} == 1', query['expr'])
        labels = status['fieldConfig']['defaults']['mappings'][0]['options']
        self.assertEqual(labels['-1']['text'], 'НЕТ МАРШРУТА')
        self.assertEqual(labels['0']['text'], 'СБОЙ')
        self.assertEqual(latency['targets'][0]['expr'], '1000 * home_pilot_funnel_route_duration_seconds')
        self.assertFalse(latency['fieldConfig']['defaults']['custom']['spanNulls'])

    def test_statuses(self):
        self.sample['metrics']['backup_timestamp_seconds'] = self.now - 36*3600 - 1
        self.assertEqual(serve.render(self.sample, '/backup', self.now)[0], 503)
        self.sample['checks'] = {}
        for path in ['/postgres', '/api', '/ubuntu']:
            self.assertEqual(serve.render(self.sample, path, self.now)[0], 503)
        self.assertEqual(serve.render(self.sample, '/https', self.now)[0], 200)
        self.assertEqual(serve.render(self.sample, '/other', self.now)[0], 404)

    def test_alert_and_recovery(self):
        first, msg = watch.advance({}, {'pwa': False})
        self.assertEqual(msg, '')
        second, msg = watch.advance(first, {'pwa': False})
        self.assertIn('HTTPS', msg)
        third, msg = watch.advance(second, {'pwa': False})
        self.assertEqual(msg, '')
        _, msg = watch.advance(third, {'pwa': True})
        self.assertIn('снова', msg)

    def test_pilot_tiles_have_separate_slots_and_freshness_guards(self):
        board = json.loads((Path(__file__).parent / 'dashboards/home.json').read_text())
        self.assertEqual(board['title'], 'TripPocket · Прод')
        tiles = [p for p in board['panels'] if p['id'] in (4, 16, 17, 18, 19, 20, 21)]
        self.assertEqual(len(tiles), 7)
        queries = ' '.join(t['expr'] for panel in board['panels'] for t in panel['targets'])
        for key in ('tls_expiry_seconds', 'https_duration_seconds', 'backup_timestamp_seconds'):
            self.assertIn('home_pilot_' + key, queries)
            self.assertNotIn('home_' + key, queries)
        for key in ('postgres', 'api', 'caddy', 'backup', 'https', 'timer'):
            self.assertNotIn(f'name="{key}"', queries)
        used = set()
        for panel in board['panels']:
            pos = panel['gridPos']
            cells = {(x, y) for x in range(pos['x'], pos['x']+pos['w'])
                     for y in range(pos['y'], pos['y']+pos['h'])}
            self.assertFalse(cells & used)
            used |= cells
            self.assertLessEqual(pos['x'] + pos['w'], 24)
        exprs = [p['targets'][0]['expr'] for p in tiles]
        for check in collect.PILOT_CHECKS:
            self.assertIn(f'name="{check}"', ' '.join(exprs))
        for expr in exprs:
            self.assertIn('up{job="home"} == 1', expr)
            self.assertIn('time() - timestamp(up{job="home"}) < 105', expr)
            if 'home_check' in expr:
                self.assertTrue(expr.endswith('or on() vector(-1)'))

    def test_pilot_is_independent_and_copy_expires(self):
        sample = self.sample
        self.assertEqual(serve.render(sample, '/pilot-status', self.now)[0], 503)
        sample['checks'].update(dict.fromkeys(collect.PILOT_CHECKS, 1))
        sample['metrics']['pilot_backup_timestamp_seconds'] = self.now - 36*3600
        def result(path, delta=0):
            return serve.render(sample, path, self.now + delta)
        self.assertEqual(result('/pilot-backup')[0], 200)
        self.assertEqual(result('/pilot-backup', 1)[0], 503)
        self.assertEqual(result('/backup', 1)[0], 200)
        self.assertEqual(result('/pilot-status', 105)[0], 503)
        for key in collect.PILOT_CHECKS:
            with self.subTest(key=key):
                sample['checks'][key] = 0
                app_ok = key in ('pilot_timers', 'pilot_backup', 'pilot_ops')
                self.assertEqual(result('/pilot')[0], 200 if app_ok else 503)
                self.assertEqual(result('/pilot-backup')[0], 503 if app_ok else 200)
                self.assertEqual(json.loads(result('/pilot-status')[1]),
                                 {'pilot': app_ok, 'pilot_backup': not app_ok})
                self.assertEqual(result('/api')[0], 200)
                self.assertEqual(result('/backup')[0], 200)
                sample['checks'][key] = 1
        del sample['metrics']['pilot_backup_timestamp_seconds']
        self.assertEqual(result('/pilot-backup')[0], 503)
        del sample['checks']['pilot_ops']
        self.assertEqual(result('/pilot-status')[0], 503)

    def test_optional_pilot_allowlist(self):
        with tempfile.TemporaryDirectory() as tmp:
            status = Path(tmp) / 'status'
            values = dict.fromkeys(collect.CHECKS + collect.PILOT_CHECKS, True)
            values.update(pilot_unknown='private', pilot_ops='true')
            status.write_text(json.dumps({'checked': self.now, 'checks': values}))
            with patch.object(collect, 'STATUS', status):
                checks = collect.read_checks(self.now)
            self.assertEqual(set(checks), set(collect.CHECKS + collect.PILOT_CHECKS))
            self.assertEqual(checks['pilot_ops'], 0)
            self.assertEqual(checks['pilot_backup'], 1)

    def test_backup_age_uses_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'status'
            path.write_text('{"snapshot":"2026-01-01T00:00:00+00:00","ok":false}')
            self.assertTrue(watch.fresh(path, 1767225600 + 72*3600))
            self.assertFalse(watch.fresh(path, 1767225600 + 72*3600 + 1))

    def test_public_measurements_do_not_inherit_missing_test_results_or_stale_values(self):
        state = dict(checked=self.now, checks={'pilot_caddy': True},
                     public_probe={'tls_expiry_seconds': self.now + 600,
                                   'https_duration_seconds': 0.21, 'host': 'not a metric'})
        with tempfile.TemporaryDirectory() as tmp, patch.object(collect, 'STATUS', Path(tmp) / 'status'):
            def sample(delta=0):
                collect.STATUS.write_text(json.dumps(state))
                metrics = {}
                collect.read_checks(self.now + delta, metrics)
                return metrics
            self.assertEqual(sample(), {'pilot_tls_expiry_seconds': self.now + 600,
                                        'pilot_https_duration_seconds': 0.21})
            self.assertEqual(sample(900), {})
            state['checks']['pilot_caddy'] = False
            self.assertEqual(sample(), {})
            state['checks']['pilot_caddy'] = True
            state['public_probe'].update(tls_expiry_seconds=True, https_duration_seconds='bad')
            self.assertEqual(sample(), {})


HEALTHY = dict.fromkeys(panels.TARGETS, True)
SILENT = dict.fromkeys(panels.TARGETS)


class MacWatchTest(unittest.TestCase):
    def setUp(self):
        # Ignore the operator's installed pilot flag. These tests never use the network.
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base = patch.object(watch, 'BASE', Path(temp.name))
        base.start()
        self.addCleanup(base.stop)

    @patch.object(panels, 'run')
    def test_pilot_probe_uses_only_two_flags_and_no_listening_port(self, run):
        (watch.BASE / 'pilot-enabled').touch()
        run.return_value = b'HTTP/1.0 200 OK\r\n\r\n{"pilot":true,"pilot_backup":false}'
        with patch.object(panels, 'ensure', return_value=(HEALTHY, 'connected')), \
                patch.object(watch, 'local_https', return_value=None), \
                patch.object(watch, 'fresh', return_value=True):
            checks, _ = watch.collect_checks(123)
        self.assertEqual(checks['pilot_monitor'], True)
        self.assertEqual(checks['pilot'], True)
        self.assertIs(checks['pilot_backup'], False)
        self.assertEqual(run.call_args.args[-3:], ('-W', '172.31.58.4:9100', 'home-panels'))
        self.assertIn('StrictHostKeyChecking=yes', run.call_args.args)
        self.assertIn(b'GET /pilot-status ', run.call_args.kwargs['data'])
        first, _ = watch.advance({}, checks)
        second, msg = watch.advance(first, checks)
        self.assertEqual(second['active'], ['pilot_backup'])
        self.assertIn('Яндекс', msg)
        for bad in (None, b'HTTP/1.0 503 Service Unavailable\r\n\r\nmissing',
                    b'HTTP/1.0 200 OK\r\n\r\n{"pilot":1,"pilot_backup":false}',
                    b'HTTP/1.0 200 OK\r\n\r\n{"pilot":true,"pilot_backup":true,"more":1}'):
            run.return_value = bad
            self.assertEqual(watch.pilot_checks(True),
                             {'pilot_monitor': False, 'pilot': None, 'pilot_backup': None})
        run.reset_mock()
        self.assertEqual(set(watch.pilot_checks(False).values()), {None})
        run.assert_not_called()

    def test_remote_network_checks_services_and_backup_without_lan_request(self):
        with patch.object(watch, 'run', return_value=None) as local, \
                patch.object(panels, 'ensure', return_value=(HEALTHY, 'connected')), \
                patch.object(watch, 'fresh', return_value=False) as fresh:
            checks, action = watch.collect_checks(123)
        local.assert_called_once_with(str(watch.HOME_LAN))
        fresh.assert_called_once_with(watch.BACKUP, 123)
        self.assertEqual(action, 'connected')
        self.assertEqual(checks, {**HEALTHY, 'tunnel': True, 'pwa': None, 'backup': False})

    def test_home_network_requires_ca_and_positive_response(self):
        for reply, expected in [('{"status":"ok"}', True), ('{}', False), ('bad', False), (None, False)]:
            with self.subTest(reply=reply), patch.object(watch, 'run', side_effect=['', reply]) as runner:
                self.assertIs(watch.local_https(), expected)
                self.assertIn('--cacert', runner.call_args.args)
                self.assertIn(str(watch.BASE / 'stage-ca.pem'), runner.call_args.args)
                self.assertNotIn('-k', runner.call_args.args)

    def test_tunnel_outage_is_one_alert_and_not_three_down_services(self):
        with patch.object(watch, 'local_https', return_value=None), \
                patch.object(watch, 'fresh', return_value=True), \
                patch.object(panels, 'ensure', return_value=(SILENT, 'unreachable')):
            checks, _ = watch.collect_checks(100)
        self.assertEqual(checks, {**SILENT, 'tunnel': False, 'pwa': None, 'backup': True})
        first, msg = watch.advance({}, checks)
        self.assertFalse(msg)
        second, msg = watch.advance(first, checks)
        self.assertEqual(second['active'], ['tunnel'])
        self.assertIn('HomeServer', msg)
        self.assertNotIn('Grafana', msg)

    def test_skipped_lan_or_panel_check_does_not_clear_incident(self):
        for key in ['pwa', 'analytics']:
            first, _ = watch.advance({}, {key: False})
            alert, _ = watch.advance(first, {key: False})
            waiting, msg = watch.advance(alert, {key: None})
            self.assertEqual(waiting, alert)
            self.assertFalse(msg)
            _, msg = watch.advance(waiting, {key: True})
            self.assertIn('снова', msg)

    def test_partial_timeout_preserves_other_panels(self):
        statuses = dict(HEALTHY, grafana=None)
        with patch.object(watch, 'local_https', return_value=None), \
                patch.object(watch, 'fresh', return_value=True), \
                patch.object(panels, 'ensure', return_value=(statuses, 'connected')):
            checks, _ = watch.collect_checks(100)
        self.assertTrue(checks['tunnel'])
        self.assertIs(checks['grafana'], False)
        self.assertTrue(checks['kuma'] and checks['analytics'])

    def test_failed_recovery_does_not_skip_other_checks(self):
        with patch.object(panels, 'ensure', side_effect=PermissionError), \
                patch.object(watch, 'local_https', return_value=True), \
                patch.object(watch, 'fresh', return_value=False):
            checks, action = watch.collect_checks(100)
        self.assertEqual(action, 'check_failed')
        self.assertEqual(checks, {**SILENT, 'tunnel': False, 'pwa': True, 'backup': False})

    def test_status_and_rehearsal_remain_private_and_independent(self):
        old_mask = os.umask(0o077)
        self.addCleanup(os.umask, old_mask)
        with tempfile.TemporaryDirectory() as tmp, patch.object(watch, 'BASE', Path(tmp)), \
                patch.object(watch, 'collect_checks', return_value=(HEALTHY, 'connected')) as collect_checks, \
                patch('sys.stdout', new_callable=io.StringIO) as output:
            status = Path(tmp) / 'watch.json'
            status.write_text('[]')
            watch.main()
            before = status.read_bytes()
            self.assertEqual(json.loads(before)['tunnel_action'], 'connected')
            self.assertEqual(status.stat().st_mode & 0o777, 0o600)
            (Path(tmp) / 'test-notification.once').touch()
            watch.main()
            self.assertIn('смоделирован', output.getvalue())
            self.assertEqual(status.read_bytes(), before)
            collect_checks.assert_called_once()

    def test_blocked_notification_does_not_suspend_checks(self):
        old_mask = os.umask(0o077)
        self.addCleanup(os.umask, old_mask)
        with patch.object(watch, 'collect_checks', return_value=({'pilot_backup': False}, 'connected')) as run, \
                patch.object(watch, 'run', return_value=None) as notify, \
                patch('sys.stdout', new_callable=io.StringIO) as output:
            watch.main(background=True)
            notify.assert_not_called()
            watch.main(background=True)
            watch.main(background=True)
            self.assertEqual(notify.call_count, 2)
            self.assertNotIn('-gjW', notify.call_args.args)
            self.assertTrue((watch.BASE / 'notification.pending').exists())
            watch.main()
            self.assertEqual(run.call_count, 3)
            self.assertIn('Яндекс', output.getvalue())
            self.assertFalse((watch.BASE / 'notification.pending').exists())
            watch.main(background=True)
            self.assertEqual(notify.call_count, 2)
            run.return_value = ({'pilot_backup': True}, 'connected')
            watch.main(background=True)
            watch.main()
            self.assertIn('снова', output.getvalue())
            self.assertEqual(run.call_count, 5)

    def test_delayed_or_invalid_notice_is_suppressed(self):
        old_mask = os.umask(0o077)
        self.addCleanup(os.umask, old_mask)
        with patch.object(watch.time, 'time', return_value=1000), \
                patch('sys.stdout', new_callable=io.StringIO) as output:
            for checked, active in ((100, ['pilot']), (900, ['private']), (1100, [])):
                (watch.BASE / 'notification.pending').touch()
                (watch.BASE / 'watch.json').write_text(json.dumps({'checked': checked, 'active': active}))
                watch.main()
                self.assertEqual(output.getvalue(), '')


class TunnelTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        patcher = patch.object(panels, 'BASE', self.base)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_owned_ports_must_be_loopback_and_match_known_ssh(self):
        master = b'Master running (pid=1234)'
        ports = b'p1234\nn127.0.0.1:13000\nn127.0.0.1:13001\nn127.0.0.1:13002\n'
        for listeners, pid in [(ports, 1234), (None, None), (ports.replace(b'13002', b'13003'), None),
                               (ports.replace(b'127.0.0.1', b'*'), None)]:
            with patch.object(panels, 'run', side_effect=[master, listeners]) as runner:
                self.assertEqual(panels.owner(), pid)
                self.assertIn('1234', runner.call_args.args)
                self.assertIn('ssh', runner.call_args.args)
        with patch.object(panels, 'run', side_effect=[None, b'\tpid = 1234\n', ports]):
            self.assertEqual(panels.owner(), 1234)

    def test_disconnected_and_disabled_agent_are_distinct(self):
        for output, value in [(None, None), (b'state = waiting', 0), (b'\tpid = 17\n', 17)]:
            with patch.object(panels, 'run', return_value=output):
                self.assertEqual(panels.managed_pid(), value)

    def test_real_http_response_is_not_a_stall(self):
        for name, response, expected in [
                ('grafana', None, None), ('grafana', b'{"database": "ok"}\n200', True),
                ('grafana', b'{"other":"ok"}\n200', False), ('grafana', b'error\n503', False),
                ('grafana', b'invalid\n200', False), ('kuma', b'<title>Uptime Kuma</title>\n200', True),
                ('analytics', b'<title>TripPocket Analytics</title>\n200', True),
                ('analytics', b'something else\n200', False)]:
            with self.subTest(name=name, response=response), patch.object(panels, 'run', return_value=response):
                self.assertIs(panels.check(name), expected)

    def test_independent_probe_uses_pinned_restricted_ssh_and_no_ticket(self):
        with patch.object(panels, 'run', side_effect=[None, b'HTTP/1.1 200 OK\r\n\r\n<svg>']) as runner:
            self.assertTrue(panels.fresh_connection())
        for request in runner.call_args_list:
            self.assertEqual(request.args[-1], 'home-panels')
            self.assertEqual(request.args[request.args.index('-S')+1], 'none')
            self.assertIn('StrictHostKeyChecking=yes', request.args)
            self.assertIn('ClearAllForwardings=yes', request.args)
            self.assertIn('-W', request.args)
            self.assertNotIn(b'Authorization', request.kwargs['data'])
            self.assertNotIn(b'/api/report', request.kwargs['data'])
        with patch.object(panels, 'run', return_value=b'HTTP/1.1 500 Error\r\n\r\n<svg>'):
            self.assertFalse(panels.fresh_connection())

    def simulate(self, *, pid=42, managed=42, probes=(SILENT, SILENT), new=True):
        with patch.object(panels, 'owner', return_value=pid), \
                patch.object(panels, 'managed_pid', return_value=managed), \
                patch.object(panels, 'probe', side_effect=probes), \
                patch.object(panels, 'fresh_connection', return_value=new) as fresh, \
                patch.object(panels, 'wait_for_master', return_value=HEALTHY), \
                patch.object(panels, 'run', return_value=b'') as launch:
            result = panels.ensure()
        return result, launch, fresh

    def test_one_response_even_503_prevents_restarting_everything(self):
        for results in [HEALTHY, dict(SILENT, kuma=True), dict(SILENT, grafana=False)]:
            result, launch, fresh = self.simulate(probes=[results])
            self.assertEqual(result, (results, 'connected'))
            launch.assert_not_called()
            fresh.assert_not_called()

    def test_stalled_forwards_restart_only_the_registered_job_and_rate_limit(self):
        result, launch, _ = self.simulate()
        self.assertEqual(result, (HEALTHY, 'restarted'))
        launch.assert_called_once_with('/bin/launchctl', 'kickstart', '-k', panels.JOB, timeout=8)
        result, launch, _ = self.simulate()
        self.assertEqual(result, (SILENT, 'cooldown'))
        launch.assert_not_called()

    def test_agent_between_runs_starts_without_killing(self):
        result, launch, _ = self.simulate(pid=None, managed=0, probes=[])
        self.assertEqual(result, (HEALTHY, 'started'))
        launch.assert_called_once_with('/bin/launchctl', 'kickstart', panels.JOB, timeout=8)

    def test_no_blind_restart_when_unreachable_or_already_recovered(self):
        for kwargs, action in [({'new': False}, 'unreachable'), ({'managed': 7}, 'unmanaged'),
                               ({'managed': None}, 'unmanaged'), ({'pid': None}, 'starting'),
                               ({'new': False, 'probes': [SILENT, HEALTHY]}, 'transient'),
                               ({'probes': [SILENT, HEALTHY]}, 'transient')]:
            with self.subTest(action=action):
                result, launch, _ = self.simulate(**kwargs)
                self.assertEqual(result[1], action)
                launch.assert_not_called()

    def test_another_repair_in_progress_is_not_interrupted(self):
        with (self.base / 'panels.lock').open('a+') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            result, launch, new = self.simulate()
        self.assertEqual(result[1], 'busy')
        launch.assert_not_called()
        new.assert_not_called()

    def test_master_swapped_during_second_probe_is_not_killed(self):
        with patch.object(panels, 'owner', return_value=42), \
                patch.object(panels, 'managed_pid', side_effect=[42, 42, 71]), \
                patch.object(panels, 'probe', return_value=SILENT), \
                patch.object(panels, 'fresh_connection', return_value=True), \
                patch.object(panels, 'wait_for_master', return_value=HEALTHY), \
                patch.object(panels, 'run') as launch:
            self.assertEqual(panels.ensure(), (HEALTHY, 'changed'))
            launch.assert_not_called()

    def test_master_swapped_during_first_probe_uses_new_channel(self):
        with patch.object(panels, 'owner', side_effect=[42, 71]), \
                patch.object(panels, 'managed_pid', return_value=71), \
                patch.object(panels, 'probe', return_value=SILENT), \
                patch.object(panels, 'wait_for_master', return_value=HEALTHY) as wait, \
                patch.object(panels, 'run') as launch:
            self.assertEqual(panels.ensure(), (HEALTHY, 'changed'))
            wait.assert_called_once_with(42)
            launch.assert_not_called()


if __name__ == '__main__':
    unittest.main()
