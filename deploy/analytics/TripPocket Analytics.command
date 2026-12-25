#!/usr/bin/python3 -I
"""Pair the default Mac browser with the private panel using operator SSH once."""
from pathlib import Path
import re
import shlex
import subprocess
import sys

BASE = Path.home() / 'Library/Application Support/HomeServer'
REGISTRY = BASE / 'analytics-ssh'
ORIGIN = 'http://127.0.0.1:13002/'
CONNECT = """import socket, sys
with socket.socket(socket.AF_UNIX) as s:
    s.settimeout(5)
    s.connect('/run/trippocket-analytics-pair.sock')
    with s.makefile('rb') as f:
        sys.stdout.buffer.write(f.readline(64))"""


def check_tunnel():
    # A browser must never send a ticket to an unrelated local listener.
    status = subprocess.check_output(
        ['/usr/bin/ssh', '-F', BASE / 'ssh_config', '-S', BASE / 'control', '-O', 'check', 'home-panels'],
        stderr=subprocess.STDOUT, timeout=8)
    match = re.search(rb'Master running \(pid=(\d+)\)', status)
    if not match:
        raise RuntimeError('No tunnel')
    listeners = subprocess.check_output(
        ['/usr/sbin/lsof', '-nP', '-a', '-p', match[1].decode(), '-iTCP:13002', '-sTCP:LISTEN', '-Fpn'],
        timeout=8).splitlines()
    if b'n127.0.0.1:13002' not in listeners:
        raise RuntimeError('No analytics forward')


def pair():
    check_tunnel()
    ticket = subprocess.check_output(
        ['/usr/bin/ssh', '-nT', '-F', REGISTRY, '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
         '-o', 'ForwardAgent=no', 'home-server', '/usr/bin/python3 -I -c ' + shlex.quote(CONNECT)],
        timeout=25).strip()
    if not re.fullmatch(rb'[A-Za-z0-9_-]{43}', ticket):
        raise RuntimeError('No ticket')
    check_tunnel()
    return ticket.decode('ascii')


def open_panel(ticket):
    # Feed the transient link on stdin. The ticket stays out of argv and the HTTP request line.
    source = ('ObjC.import("AppKit");\n'
              'if (!$.NSWorkspace.sharedWorkspace.openURL($.NSURL.URLWithString("'
              + ORIGIN + '#' + ticket + '"))) throw Error("Open");\n')
    subprocess.run(['/usr/bin/osascript', '-l', 'JavaScript', '-'], input=source.encode(),
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=10)


def launch():
    # Verify actual HTTP reachability before asking the operator key for a ticket.
    # Keep both ownership checks in pair() on either side of ticket issuance.
    subprocess.run(['/usr/bin/python3', '-I', '-B', BASE / 'panels.py', '--analytics'],
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, check=True, timeout=60)
    open_panel(pair())


if __name__ == '__main__':
    try:
        launch()
    except (OSError, RuntimeError, subprocess.SubprocessError, KeyboardInterrupt):
        sys.exit('Не удалось подключить браузер. Проверьте связь с HomeServer и откройте команду ещё раз.')
    print('Панель открыта. Сохраните закладку', ORIGIN)
