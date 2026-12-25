"""Verify the manual Mac launcher without an SSH connection or real reports."""
from pathlib import Path
from unittest.mock import patch
import runpy
import subprocess
import tempfile
import unittest


launcher = Path(__file__).resolve().parents[2] / 'stage/TripPocket-Report.command'
app = runpy.run_path(str(launcher))
folder = '/dev/shm/tp-report.012345abcdef'
sample = """<!doctype html><html><head><meta http-equiv="Content-Security-Policy"
content="default-src 'none'"></head><body>Закрытый отчёт · DAU · Первые 7 суток</body></html>""".encode()


class PrivateReport(unittest.TestCase):
    def setUp(self):
        private = tempfile.TemporaryDirectory()
        self.addCleanup(private.cleanup)
        self.directory = Path(private.name) / 'reports'
        self.directory.mkdir(mode=0o700)
        self.previous = self.directory / app['REPORT']
        self.previous.write_bytes(b'old')

    def run_with(self, content=sample, path=folder):
        commands = []

        def fake_ssh(args, **opts):
            self.assertEqual(args[0], '/usr/bin/ssh')
            self.assertIn('StrictHostKeyChecking=yes', args)
            self.assertEqual(args[-2], 'home-server')
            commands.append(args[-1])
            if 'mktemp' in args[-1]:
                result = path.encode()
            elif 'sudo' in args[-1]:
                self.assertIn('-t', args)
                self.assertIn('dist/cli/admin.js metrics report > ', args[-1])
                self.assertIsNone(opts['stdin'])
                if content is None:
                    raise subprocess.CalledProcessError(1, args)
                result = None
            elif 'cat --' in args[-1]:
                self.assertIn('-T', args)
                self.assertEqual(opts['stdin'], subprocess.DEVNULL)
                result = content
            else:
                self.assertTrue(args[-1].startswith('rm -f -- ' + folder + '/report.html'))
                result = b''
            return subprocess.CompletedProcess(args, 0, stdout=result)

        self.commands = commands
        with patch.object(subprocess, 'run', side_effect=fake_ssh):
            return app['refresh'](self.directory)

    def test_replace_private_copy_and_remove_transfer_file(self):
        self.assertEqual(self.run_with(), self.previous)
        self.assertEqual(self.previous.read_bytes(), sample)
        self.assertEqual(self.previous.stat().st_mode & 0o777, 0o600)
        self.assertEqual(len(self.commands), 4)
        self.assertIn('rmdir', self.commands[-1])

    def test_cancel_before_download(self):
        with self.assertRaises(subprocess.CalledProcessError):
            self.run_with(None)
        self.assertIn('rmdir', self.commands[-1])
        self.assertEqual(self.previous.read_bytes(), b'old')

    def test_reject_unsafe_paths(self):
        with self.assertRaises(ValueError):
            self.run_with(path=folder + '; command')
        self.assertEqual(len(self.commands), 1)
        self.directory.chmod(0o755)
        with self.assertRaises(PermissionError):
            self.run_with()
        self.assertEqual(self.commands, [])

    def test_keep_previous_on_truncation_or_unexpected_output(self):
        for extra in [b'<script>', b'https://example.test', b'user@example.test']:
            with self.assertRaises(ValueError):
                self.run_with(sample.replace(b'<body>', b'<body>' + extra))
        with self.assertRaises(ValueError):
            self.run_with(sample[:-10])
        self.assertEqual(self.previous.read_bytes(), b'old')


if __name__ == '__main__':
    unittest.main()
