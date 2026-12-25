"""Single-use browser pairing through a Unix socket owned by the SSH operator."""
import hashlib
import hmac
import json
import os
import re
import secrets
import socket
import tempfile
import threading
import time
from pathlib import Path

TOKEN = re.compile(r'[A-Za-z0-9_-]{43}')
PAIR_LIFETIME = 90
MAX_BROWSERS = 4
LIFETIME = 90 * 86400


def digest(token):
    return hashlib.sha256(token.encode('ascii')).hexdigest()


class Access:
    def __init__(self, path, clock=time.time, monotonic=time.monotonic):
        self.path = Path(path)
        self.clock = clock
        self.monotonic = monotonic
        self.lock = threading.Lock()
        self.ticket = None
        self.sessions = {}
        if self.path.exists():
            sessions = json.loads(self.path.read_text())
            if (not isinstance(sessions, dict) or len(sessions) > MAX_BROWSERS or
                    not all(re.fullmatch('[a-f0-9]{64}', key) and type(value) is int
                            for key, value in sessions.items())):
                raise ValueError('Invalid browser registry')
            self.sessions = sessions

    def _save(self, sessions):
        with tempfile.NamedTemporaryFile('w', dir=self.path.parent, delete=False) as out:
            tmp = Path(out.name)
            try:
                json.dump(sessions, out)
                out.flush()
                os.fsync(out.fileno())
                os.replace(tmp, self.path)
                self.sessions = sessions
            finally:
                tmp.unlink(missing_ok=True)

    def issue(self):
        token = secrets.token_urlsafe(32)
        with self.lock:
            self.ticket = (digest(token), self.monotonic() + PAIR_LIFETIME)
        return token

    def connect(self, token):
        if not TOKEN.fullmatch(token):
            return None
        with self.lock:
            if (not self.ticket or self.ticket[1] <= self.monotonic()
                    or not hmac.compare_digest(self.ticket[0], digest(token))):
                return None
            self.ticket = None
            now = int(self.clock())
            sessions = {k: v for k, v in self.sessions.items() if now < v <= now + LIFETIME}
            if len(sessions) >= MAX_BROWSERS:
                del sessions[min(sessions, key=sessions.get)]
            key = secrets.token_urlsafe(32)
            sessions[digest(key)] = now + LIFETIME
            self._save(sessions)
            return key

    def valid(self, key):
        if not TOKEN.fullmatch(key):
            return False
        with self.lock:
            now = int(self.clock())
            return now < self.sessions.get(digest(key), 0) <= now + LIFETIME

    def disconnect(self, key):
        with self.lock:
            self._save({k: v for k, v in self.sessions.items() if k != digest(key)})


def pair_loop(access, listener):
    while True:
        conn, _ = listener.accept()
        with conn:
            conn.settimeout(2)
            try:
                conn.sendall(access.issue().encode('ascii') + b'\n')
            except OSError:
                continue


def pair_socket():
    # systemd creates the socket with mode 0600 for serveradmin. It is not
    # an HTTP route and cannot be reached through the panels SSH forwards.
    if (os.getenv('LISTEN_PID') != str(os.getpid()) or os.getenv('LISTEN_FDS') != '1'
            or os.getenv('LISTEN_FDNAMES') != 'pair'):
        raise RuntimeError('Missing operator socket')
    listener = socket.socket(fileno=3)
    if (listener.family != socket.AF_UNIX or listener.getsockname() != '/run/trippocket-analytics-pair.sock'
            or not listener.getsockopt(socket.SOL_SOCKET, socket.SO_ACCEPTCONN)):
        raise RuntimeError('Unexpected operator socket')
    return listener
