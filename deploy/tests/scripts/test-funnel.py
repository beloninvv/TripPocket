#!/usr/bin/env python3
"""Funnel ownership, rollback and health checks without a real tailnet or DNS."""
import errno
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
import pilot

HOST = 'wallet.pilot.ts.net'
ROUTE = {'TCP': {'443': {'TCPForward': '127.0.0.1:944', 'TerminateTLS': HOST, 'ProxyProtocol': 2}},
         'AllowFunnel': {HOST + ':443': True}}


class FunnelTests(unittest.TestCase):
    def setUp(self):
        private = tempfile.TemporaryDirectory()
        self.addCleanup(private.cleanup)
        self.directory = Path(private.name)
        self.marker = self.directory / 'host'
        self.settings = {'PUBLIC_HOSTNAME': HOST, 'PILOT_EDGE': 'funnel'}
        self.route = {}
        self.node = {'BackendState': 'Running', 'Self': {
            'Online': True, 'CapMap': {'funnel': []}, 'DNSName': HOST + '.'}, 'CertDomains': [HOST]}
        self.calls = []
        self.docker = '29.1.0'
        self.port = '127.0.0.1'
        self.invite = 't'
        self.running = False
        self.start_error = False
        self.stub(pilot, 'FUNNEL_HOST', self.marker)
        self.stub(pilot, 'run', self.command)
        self.stub(pilot, 'dc', self.compose)
        self.stub(pilot.time, 'sleep', lambda *_: None)
        self.stub(pilot.socket, 'getaddrinfo', lambda *_a, **_kw: [(2, 1, 6, '', ('1.1.1.1', 443))])
        self.http = self.stub(pilot.http.client, 'HTTPSConnection')
        self.http.return_value.sock.getpeercert.return_value = {'notAfter': 'Jan  1 00:00:00 2030 GMT'}
        self.reply = self.http.return_value.getresponse.return_value
        self.reply.status = 200
        self.reply.getheader.return_value = 'max-age=300'
        self.reply.read.return_value = b'{"status":"ok"}'
        self.stub(pilot, 'UNPRIVILEGED_PORT_START', self.directory / 'ports')
        pilot.UNPRIVILEGED_PORT_START.write_text('1024')

    def stub(self, obj, key, *args):
        stub = patch.object(obj, key, *args)
        self.addCleanup(stub.stop)
        return stub.start()

    def command(self, *args, **kwargs):
        self.calls.append(args)
        if args == ('tailscale', 'status', '--json'):
            return json.dumps(self.node)
        if args == ('tailscale', 'funnel', 'status', '--json'):
            return json.dumps(self.route)
        if args == ('tailscale', 'funnel', '--bg', '--yes', '--proxy-protocol=2',
                    '--tls-terminated-tcp=443', 'tcp://127.0.0.1:944'):
            assert self.running and self.marker.read_text().strip() == HOST
            self.route = ROUTE
            if self.start_error:
                raise subprocess.TimeoutExpired('tailscale', 20)
            return ''
        if args == ('tailscale', 'funnel', 'reset'):
            self.route = {}
            return ''
        if args[:2] == ('docker', 'version'):
            return self.docker
        if args[:2] == ('docker', 'ps'):
            return 'test-id' if args[-1].endswith('=funnel') and self.running else ''
        if args == ('docker', 'stop', 'test-id'):
            self.running = False
            return ''
        if args[:2] == ('docker', 'inspect'):
            return json.dumps({'8944/tcp': [{'HostIp': self.port, 'HostPort': '944'}]})
        if args[:2] == ('systemctl', 'is-enabled'):
            return 'enabled'
        self.fail(f'unexpected call: {args}')

    def compose(self, *args, **kwargs):
        if args[0] == 'exec' and 'allowed_emails' in args[-1]:
            return self.invite
        self.assertIn('compose.funnel.yaml', args)
        self.assertEqual(args[-1], 'funnel')
        self.assertEqual(kwargs, {'PUBLIC_HOSTNAME': HOST})
        self.running = True

    def publish(self):
        pilot.publish_funnel(self.settings)

    def test_exact_persistent_route_and_idempotent_close(self):
        self.publish()
        self.assertEqual(self.route, ROUTE)
        self.http.assert_called_once_with(HOST, timeout=8)
        self.http.return_value.request.assert_called_once_with('GET', '/healthz')
        with self.assertRaises(SystemExit):
            self.publish()
        self.assertEqual(self.route, ROUTE)
        pilot.close_edges()
        pilot.close_edges()
        self.assertFalse(self.running or self.route or self.marker.exists())
        self.assertEqual(self.calls.count(('tailscale', 'funnel', 'reset')), 1)

    def test_close_owns_allow_only_remainder(self):
        self.publish()
        self.route = {'AllowFunnel': ROUTE['AllowFunnel']}
        pilot.close_edges()
        self.assertFalse(self.route or self.running)

    def test_never_take_over_an_existing_serve_configuration(self):
        self.route = {'TCP': {'8443': {'HTTPS': True}}}
        with self.assertRaises(SystemExit):
            self.publish()
        pilot.close_edges()
        self.assertTrue(self.route)
        self.assertFalse(self.running or self.marker.exists())

    def test_foreign_service_preserved_even_if_added_after_publish(self):
        self.publish()
        self.route = {**ROUTE, 'Web': {'other': {}}}
        with self.assertRaises(SystemExit):
            pilot.close_edges()
        self.assertTrue(self.marker.exists() and self.route.get('Web'))
        self.assertFalse(self.running)
        self.assertNotIn(('tailscale', 'funnel', 'reset'), self.calls)

    def test_fail_closed_after_interrupted_start(self):
        self.start_error = True
        with self.assertRaises(subprocess.TimeoutExpired):
            self.publish()
        self.assertFalse(self.running or self.route or self.marker.exists())

    def test_unsafe_binding_or_no_owner(self):
        self.port = '0.0.0.0'
        with self.assertRaises(SystemExit):
            self.publish()
        self.assertFalse(self.running or self.route or self.marker.exists())
        self.port = '127.0.0.1'
        self.invite = 'f'
        with self.assertRaises(SystemExit):
            self.publish()
        self.assertFalse(self.running or self.route or self.marker.exists())

    def test_preflight_safety(self):
        self.docker = '27.9.9'
        with self.assertRaises(SystemExit):
            self.publish()
        self.docker = '28.0.0'
        pilot.UNPRIVILEGED_PORT_START.write_text('944')
        with self.assertRaises(SystemExit):
            self.publish()
        pilot.UNPRIVILEGED_PORT_START.write_text('1024')
        for key, value in [('CertDomains', []), ('BackendState', 'Stopped')]:
            with patch.dict(self.node, {key: value}), self.assertRaises(SystemExit):
                self.publish()
        for key, value in [('DNSName', 'other.pilot.ts.net.'), ('Online', False), ('CapMap', {})]:
            with patch.dict(self.node['Self'], {key: value}), self.assertRaises(SystemExit):
                self.publish()
        self.assertFalse(self.running or self.route or self.marker.exists())

    def test_health_does_not_accept_private_dns_or_different_route(self):
        with patch.object(pilot.socket, 'getaddrinfo', return_value=[(2, 1, 6, '', ('100.64.1.2', 443))]), \
                self.assertRaises(SystemExit):
            self.publish()
        self.assertFalse(self.running or self.route or self.marker.exists())
        self.http.assert_not_called()
        self.publish()
        self.route = {'AllowFunnel': ROUTE['AllowFunnel']}
        with self.assertRaises(SystemExit):
            pilot.funnel_health(HOST)

    def test_wrong_response_closes_route(self):
        self.reply.read.return_value = b'{"status":"unavailable"}'
        with self.assertRaises(SystemExit):
            self.publish()
        self.assertFalse(self.running or self.route or self.marker.exists())

    def test_metrics_use_the_validated_public_connection(self):
        self.publish()
        with patch.object(pilot.time, 'monotonic', side_effect=[100.0, 100.234]):
            self.assertEqual(pilot.funnel_health(HOST),
                             {'tls_expiry_seconds': 1893456000, 'https_duration_seconds': 0.234})

    def test_route_check_uses_public_ips_and_original_tls_name(self):
        self.publish()
        self.http.reset_mock()
        with patch.object(pilot.socket, 'create_connection') as connect, \
                patch.object(pilot.time, 'monotonic', side_effect=[100.0, 100.234]):
            self.assertEqual(pilot.funnel_routes(HOST), {'1.1.1.1': 0.234})
            self.http.assert_called_once_with(HOST, timeout=8)
            self.http.return_value.request.assert_called_once_with('GET', '/healthz')
            self.http.return_value._create_connection((HOST, 443), 8, None)
            connect.assert_called_once_with(('1.1.1.1', 443), 8, None)
            self.http.return_value.close.assert_called_once()

    def test_route_deadline_preserves_other_results(self):
        slow = threading.Event()
        done = threading.Event()
        def delayed(host, address):
            if address == '1.1.1.1':
                slow.wait(2)
                done.set()
            return 0.1
        with patch.object(pilot, 'funnel_addresses', return_value=['1.1.1.1', '8.8.8.8']), \
                patch.object(pilot, 'probe_route', side_effect=delayed):
            try:
                report = pilot.funnel_routes(HOST, timeout=0.25)
                self.assertEqual(report, {'1.1.1.1': 'failed', '8.8.8.8': 0.1})
            finally:
                slow.set()
            self.assertTrue(done.wait(1))
            self.assertEqual(report['1.1.1.1'], 'failed')

    def test_routes_bound_and_validate_all_answers_before_connecting(self):
        self.publish()
        self.http.reset_mock()
        for extra in (['127.0.0.1'], ['100.64.1.1'], ['224.0.0.22'], ['fe80::1%lo'],
                      [f'8.8.8.{i}' for i in range(1, 14)]):
            answers = [(2, 1, 6, '', (addr, 443)) for addr in ['1.1.1.1'] + extra]
            with patch.object(pilot.socket, 'getaddrinfo', return_value=answers), self.assertRaises(SystemExit):
                pilot.funnel_routes(HOST)
        self.route = {}
        with self.assertRaises(SystemExit):
            pilot.funnel_routes(HOST)
        self.http.assert_not_called()

    def test_distinct_routes_are_independent_and_do_not_mask_failures(self):
        self.publish()
        answers = [(2, 1, 6, '', (addr, 443)) for addr in ['1.1.1.1', '8.8.8.8', '1.1.1.1']]
        answers.append((10, 1, 6, '', ('2606:4700:4700::1111', 443, 0, 0)))
        with patch.object(pilot.socket, 'getaddrinfo', return_value=answers), \
                patch.object(pilot, 'probe_route', side_effect=lambda host, addr: {
                    '1.1.1.1': 0.28, '8.8.8.8': 'failed', '2606:4700:4700::1111': 'unreachable'
                }[addr]) as probe:
            self.assertEqual(pilot.funnel_routes(HOST), {
                '1.1.1.1': 0.28, '8.8.8.8': 'failed', '2606:4700:4700::1111': 'unreachable'})
            self.assertEqual(probe.call_count, 3)
        self.http.return_value.request.side_effect = TimeoutError()
        self.assertEqual(pilot.funnel_routes(HOST), {'1.1.1.1': 'failed'})
        self.http.return_value.request.side_effect = OSError(errno.ENETUNREACH, 'no path')
        self.assertEqual(pilot.funnel_routes(HOST), {'1.1.1.1': 'unreachable'})
        self.http.return_value.request.side_effect = None
        self.reply.getheader.return_value = None
        self.assertEqual(pilot.funnel_routes(HOST), {'1.1.1.1': 'failed'})
        self.reply.getheader.return_value = 'max-age=300'
        self.reply.read.return_value = b'{"status":"down"}'
        self.assertEqual(pilot.funnel_routes(HOST), {'1.1.1.1': 'failed'})

    def test_transient_connect_failure_then_success(self):
        self.http.side_effect = [OSError('connect'), self.http.return_value]
        self.publish()
        self.assertTrue(self.running)
        self.assertEqual(self.http.call_count, 2)


if __name__ == '__main__':
    unittest.main()
