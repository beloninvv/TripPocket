import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import collect
import serve
import watch


class PanelsTest(unittest.TestCase):
    def test_dashboard_distinguishes_no_data_from_failure(self):
        board = json.loads((Path(__file__).parent / 'dashboards/home.json').read_text())
        tiles = [p for p in board['panels'] if p['title'] in {
            'Сбор данных', 'Ubuntu', 'API', 'PostgreSQL', 'PWA · HTTPS', 'Копирование'
        }]
        self.assertEqual(len(tiles), 6)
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

    def test_backup_age_uses_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'status'
            path.write_text('{"snapshot":"2026-01-01T00:00:00+00:00","ok":false}')
            self.assertTrue(watch.fresh(path, 1767225600 + 72*3600))
            self.assertFalse(watch.fresh(path, 1767225600 + 72*3600 + 1))


if __name__ == '__main__':
    unittest.main()
