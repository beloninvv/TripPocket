import unittest
from unittest.mock import patch
import subprocess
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


if __name__ == '__main__':
    unittest.main()
