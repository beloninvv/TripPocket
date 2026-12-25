#!/usr/bin/python3 -I
"""Refresh the operator's private report on this Mac, on demand only."""
from pathlib import Path
import os
import re
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[2]
CONFIG = ROOT / '.local/ssh/config'
DEST = Path.home() / 'Library/Application Support/TripPocketReports'
REPORT = 'TripPocket.html'
GENERATE = ('sudo /bin/bash /opt/trippocket-stage/deploy/stage/protected.sh '
            'run --rm --no-deps -T migrate dist/cli/admin.js metrics report')


def ssh(command, interactive=False):
    # Only sudo may ask for a password, directly on its remote terminal.
    # Never pipe a password or mix the prompt with the returned HTML.
    args = ['/usr/bin/ssh', '-F', str(CONFIG), '-o', 'BatchMode=yes',
            '-o', 'StrictHostKeyChecking=yes', '-o', 'ForwardAgent=no',
            '-o', 'ConnectTimeout=10', '-t' if interactive else '-T',
            'home-server', command]
    return subprocess.run(args, cwd=ROOT, check=True,
                          stdin=None if interactive else subprocess.DEVNULL,
                          stdout=None if interactive else subprocess.PIPE).stdout


def fetch():
    # Use a private RAM directory, never the served website or the backup area.
    folder = ssh('umask 077; mktemp -d /dev/shm/tp-report.XXXXXXXXXXXX').decode('ascii').strip()
    if not re.fullmatch(r'/dev/shm/tp-report\.[A-Za-z0-9]{12}', folder):
        raise ValueError('Unexpected temporary path')
    remote = folder + '/report.html'
    try:
        ssh(f'umask 077; {GENERATE} > {remote}', interactive=True)
        return ssh(f'cat -- {remote}')
    finally:
        ssh(f'rm -f -- {remote} && rmdir -- {folder}')


def refresh(directory):
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if (directory.is_symlink() or directory.stat().st_uid != os.getuid()
            or directory.stat().st_mode & 0o077):
        raise PermissionError('Private report directory required')
    data = fetch()
    html = data.decode('utf-8')
    if (not html.startswith('<!doctype html>') or not html.rstrip().endswith('</html>')
            or not all(key in html for key in ('Content-Security-Policy', "default-src 'none'",
                                                'Закрытый отчёт', 'Первые 7 суток', 'DAU'))
            or re.search(r'<script|<iframe|<object|https?://|@import|[\w.+-]+@[\w.-]+\.[a-z]+', html, re.I)):
        raise ValueError('Invalid report')
    # Replace the last good copy only after successful download and validation.
    dest = directory / REPORT
    with tempfile.NamedTemporaryFile(dir=directory, delete=False) as out:
        tmp = Path(out.name)
        try:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
            os.replace(tmp, dest)
        finally:
            tmp.unlink(missing_ok=True)
    return dest


if __name__ == '__main__':
    os.umask(0o077)
    if not CONFIG.is_file() or not sys.stdin.isatty():
        sys.exit('Откройте команду в Терминале на Mac с настроенным доступом к HomeServer.')
    print('Запрашиваю закрытый отчёт TripPocket. Сервер может запросить пароль serveradmin.', flush=True)
    try:
        report = refresh(DEST)
    except (OSError, ValueError, subprocess.CalledProcessError, KeyboardInterrupt):
        sys.exit('Отчёт не обновился. Проверьте подключение к HomeServer и права доступа.')
    print('Отчёт сохранён', report)
    subprocess.run(['/usr/bin/open', str(report)], check=True)
