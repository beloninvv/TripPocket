import unittest
from unittest.mock import patch
import subprocess
import os
from pathlib import Path
import tempfile
import monitor as m


class MonitorTests(unittest.TestCase):
    def setUp(self):
        self.sent = []
        self.state = {}

    def tick(self, ok, success=True):
        def send(message):
            self.sent.append(message)
            return success
        m.advance(self.state, {'api': ok}, 10000, send)

    def test_suppress_transient(self):
        self.tick(False)
        self.tick(True)
        self.assertEqual(self.sent, [])

    def test_incident_and_recovery(self):
        for ok in [True, False, False, False, True, True]:
            self.tick(ok)
        self.assertEqual(len(self.sent), 2)
        self.assertIn('API', self.sent[0])
        self.assertIn('Восстановлено', self.sent[1])

    def test_retry(self):
        self.tick(False)
        self.tick(False, False)
        self.assertEqual(self.state['delivery'], 'failed')
        self.tick(False)
        self.assertEqual(self.sent[0], self.sent[1])
        self.assertEqual(self.state['delivery'], 'ok')

    def test_private_errors(self):
        def fail(_):
            raise OSError('secret')
        for _ in range(2):
            m.advance(self.state, {'disk': False}, 0, fail)
        self.assertNotIn('secret', str(self.state))
        self.assertEqual(self.state['delivery'], 'failed')

    def test_local_then_connected(self):
        for _ in range(2):
            m.advance(self.state, {'api': False}, 0, None)
        self.assertEqual(self.state['alerts'], ['api'])
        self.tick(False)
        self.assertEqual(len(self.sent), 1)

    @patch.object(m, 'run', side_effect=subprocess.TimeoutExpired('private', 1))
    def test_timeout_and_cache(self, run):
        self.state.update(checks={'backup':True}, backup_checked=3000)
        result = m.checks(self.state, 6599)
        self.assertTrue(result['backup'])
        self.assertFalse(result['api'])
        self.assertFalse(m.checks(self.state, 6600)['backup'])
        self.assertFalse(m.checks(self.state, 2999)['backup'])

    @patch.object(m, 'run')
    def test_readiness_distinct_from_health(self, run):
        run.side_effect = ['healthy', subprocess.CalledProcessError(1,'readyz')]
        with self.assertRaises(subprocess.CalledProcessError):
            m.healthy('api')
        self.assertIn('readyz', run.call_args.args[-1])

    @patch.object(m, 'run')
    def test_filter(self, run):
        route = 'default via 172.28.160.1 dev eth0'
        nft = '{"nftables":[{"set":{"name":"gateway","elem":["172.28.160.1"]}},{"chain":{"hook":"input","policy":"drop"}},{"chain":{"hook":"forward"}}]}'
        run.side_effect = [route,nft,route,nft.replace('160.1','160.2')]
        self.assertTrue(m.firewall())
        self.assertFalse(m.firewall())


    @patch.object(m, 'TRACKER')
    @patch.object(m, 'heartbeat', return_value=True)
    def test_heartbeat(self, beat, path):
        path.exists.return_value = True
        self.assertEqual(m.signal({'alerts':['tls']}), 'ok')
        self.assertEqual(m.signal({'alerts':['api','tls']}), 'paused')
        beat.assert_called_once()
        beat.side_effect = TimeoutError()
        self.assertEqual(m.signal({'alerts':[]}), 'failed')
        path.exists.return_value = False
        self.assertEqual(m.signal({'alerts':[]}), 'off')

    @patch.object(m, 'TRACKER')
    @patch.object(m.http.client, 'HTTPSConnection')
    def test_fixed_destination(self, connect, path):
        path.read_text.return_value = 'https://other.invalid/ping/' + 'a'*32
        self.assertFalse(m.heartbeat())
        connect.assert_not_called()
        path.read_text.return_value = 'https://hb.tracker.ru/ping/' + 'a'*32
        response = connect.return_value.getresponse.return_value
        response.status = 200
        response.read.return_value = b'{"ok":true}'
        self.assertTrue(m.heartbeat())
        connect.assert_called_once_with('hb.tracker.ru', timeout=10)
        connect.return_value.request.assert_called_once_with('GET', '/ping/'+'a'*32)


class PilotTests(unittest.TestCase):
    def setUp(self):
        private = tempfile.TemporaryDirectory()
        self.addCleanup(private.cleanup)
        root = Path(private.name)
        self.now = 1800000000
        self.state = root
        self.marker, self.verified = root / 'enabled', root / 'verified'
        for key, path in [('PILOT_STATE', root), ('PILOT', self.marker), ('PILOT_FUNNEL', root / 'funnel'),
                          ('PILOT_VERIFIED', self.verified)]:
            p = patch.object(m, key, path)
            p.start()
            self.addCleanup(p.stop)
        self.stamp(self.marker)
        self.stamp(self.verified)
        (root / 'last-success-epoch').write_text(str(self.now))

    def stamp(self, path, age=0):
        path.touch()
        os.utime(path, (self.now - age, self.now - age))

    @staticmethod
    def systemctl(*cmd, **kwargs):
        return {'is-active': 'active', 'is-enabled': 'enabled',
                'show': 'Result=success\nLoadState=loaded'}[cmd[1]]

    def test_components_and_errors(self):
        with patch.object(m, 'run', side_effect=['healthy', '', 'healthy', '{"status":"ok"}']) as run:
            self.assertTrue(m.healthy('api', pilot=True))
            self.assertTrue(m.healthy('caddy', pilot=True))
            self.assertIn('trippocket-pilot-api-1', run.call_args_list[1].args)
            self.assertIn('/readyz', run.call_args_list[1].args[-1])
            self.assertEqual(run.call_args.args[-1], 'http://127.0.0.1:8080/healthz')
        with patch.object(m, 'run', side_effect=['healthy', '{"status":"failed"}']):
            self.assertFalse(m.healthy('caddy', pilot=True))

    def test_independent_backup_and_verification(self):
        with patch.object(m, 'run', side_effect=self.systemctl):
            self.assertTrue(m.pilot_backup(self.now + 36 * 3600))
            self.assertFalse(m.pilot_backup(self.now + 36 * 3600 + 1))
            self.assertFalse(m.pilot_backup(self.now - 1))
            self.assertTrue(m.pilot_ops(self.now + 7200))
            self.assertFalse(m.pilot_ops(self.now + 7201))
            self.assertFalse(m.pilot_ops(self.now - 1))
            (self.state / 'last-failure').touch()
            self.assertFalse(m.pilot_backup(self.now))
            self.assertTrue(m.pilot_ops(self.now))
        for result in ('Result=exit-code\nLoadState=loaded', 'Result=success\nLoadState=not-found'):
            with patch.object(m, 'run', return_value=result):
                self.assertFalse(m.pilot_ops(self.now))

    def test_public_funnel_failure_is_visible_even_when_local_api_is_healthy(self):
        self.stamp(m.PILOT_FUNNEL)
        with patch.object(m, 'run', side_effect=['healthy', '{"status":"ok"}', '']) as run:
            self.assertTrue(m.healthy('caddy', pilot=True))
            self.assertEqual(run.call_args.args[-1], 'funnel-health')
        def commands(*cmd, **kwargs):
            if cmd[-1] == 'funnel-health':
                raise subprocess.TimeoutExpired(cmd, 32)
            return '{"status":"ok"}' if cmd[0] == 'curl' else 'healthy'
        with patch.object(m, 'run', side_effect=commands):
            state = {'public_probe': {'https_duration_seconds': 0.2}}
            results = m.checks(state, self.now)
            self.assertNotIn('public_probe', state)
            self.assertFalse(results['pilot_caddy'])
            self.assertTrue(results['pilot_api'] and results['caddy'])

    def test_public_probe_has_only_verified_measurements(self):
        self.stamp(m.PILOT_FUNNEL)
        output = '{"tls_expiry_seconds":1893456000,"https_duration_seconds":0.23,"other":"ignore"}'
        with patch.object(m, 'run', side_effect=['healthy', '{"status":"ok"}', output]):
            metrics = {}
            self.assertTrue(m.healthy('caddy', pilot=True, measurements=metrics))
            self.assertEqual(metrics, {'tls_expiry_seconds': 1893456000, 'https_duration_seconds': 0.23})

    def test_per_address_report_cannot_override_public_check_or_stay_stale(self):
        self.stamp(m.PILOT_FUNNEL)
        def commands(*cmd, **kwargs):
            if cmd[-1] == 'funnel-health':
                raise subprocess.TimeoutExpired(cmd, 32)
            if cmd[-1] == 'funnel-routes':
                return '{"1.1.1.1":0.2,"8.8.8.8":"failed"}'
            return '{"status":"ok"}' if cmd[0] == 'curl' else 'healthy'
        with patch.object(m, 'run', side_effect=commands):
            state = {}
            results = m.checks(state, self.now)
            self.assertFalse(results['pilot_caddy'])
            self.assertEqual(state['funnel_routes'], {'1.1.1.1': 0.2, '8.8.8.8': 'failed'})
            self.assertNotIn('public_probe', state)
            m.PILOT_FUNNEL.unlink()
            self.assertTrue(m.checks(state, self.now)['pilot_caddy'])
            self.assertNotIn('funnel_routes', state)

    def test_weekly_run_and_each_timer_required(self):
        with patch.object(m, 'run', side_effect=self.systemctl):
            self.assertTrue(m.pilot_timers(self.now))
            self.stamp(self.marker, 9 * 86400)
            self.assertFalse(m.pilot_timers(self.now))
            self.stamp(self.state / 'last-prune', 7 * 86400)
            self.assertTrue(m.pilot_timers(self.now))
            self.stamp(self.state / 'last-prune', 9 * 86400)
            self.assertFalse(m.pilot_timers(self.now))
        self.stamp(self.state / 'last-prune')
        for job in ['ops-check', 'backup', 'prune-backups']:
            for action in ['is-active', 'is-enabled']:
                def missing(*cmd, **kwargs):
                    if cmd[1] == action and cmd[-1] == f'trippocket-{job}.timer':
                        return 'inactive'
                    return self.systemctl(*cmd)
                with patch.object(m, 'run', side_effect=missing):
                    self.assertFalse(m.pilot_timers(self.now))

    def test_partial_outage_and_missing_files(self):
        self.verified.unlink()
        (self.state / 'last-success-epoch').write_text('invalid')
        state = {'checks': {'backup': True}, 'backup_checked': self.now}
        with patch.object(m, 'run', side_effect=OSError('private')), \
                patch.object(m, 'healthy', return_value=True):
            results = m.checks(state, self.now)
            self.assertTrue(results['backup'] and results['pilot_api'])
            self.assertFalse(results['pilot_ops'] or results['pilot_backup'] or results['pilot_timers'])
            self.assertFalse(set(results) - set(m.LABELS))
            self.marker.unlink()
            self.assertFalse(any(k.startswith('pilot_') for k in m.checks(state, self.now)))


if __name__ == '__main__':
    unittest.main()
