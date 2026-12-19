"""One-way pull of HomeServer's encrypted stage backups. Python 3.11+."""
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tarfile
import tempfile

BASE = Path.home() / "Library/Application Support/TripPocketBackup"
KEYS = BASE / "keys"
REPO = BASE / "repo"
LIMIT = 512 * 1024 * 1024
MATCH = ["--host", "trippocket", "--path", "/trippocket.dump", "--tag", "trippocket-db-v1"]
ENTRY = re.compile(r"config|(?:keys|snapshots|index|data/[a-f0-9]{2})/[a-f0-9]{64}")


def unpack(archive, target):
    total = 0
    with tarfile.open(archive, "r:") as tar:
        for entry in tar:
            if entry.isdir():
                continue
            total += entry.size
            if (not entry.isfile() or not ENTRY.fullmatch(entry.name)
                    or total > LIMIT or entry.size < 0):
                raise ValueError("Invalid encrypted archive")
            path = target / entry.name
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("xb") as out, tar.extractfile(entry) as src:
                shutil.copyfileobj(src, out)


def restic(*args, source=None):
    repo, password = (source, "source") if source else (REPO, "mac")
    cmd = ["restic", "--no-cache", "-r", repo, "--password-file", KEYS / password]
    return subprocess.check_output([*cmd, *args], timeout=900)


def snapshots(source=None):
    return json.loads(restic("snapshots", *MATCH, "--json", source=source))


def pull(tmp, init=False):
    archive = tmp / "encrypted.tar"
    src = tmp / "source"
    if shutil.disk_usage(BASE).free < 3 * LIMIT:
        raise OSError("Insufficient free space")
    with archive.open("xb") as out:
        # Limit the download independently of the archive's declared contents.
        with subprocess.Popen(["ssh", "-nT", "-F", BASE / "ssh_config", "source"],
                              stdout=subprocess.PIPE) as ssh:
            try:
                while data := ssh.stdout.read(1024 * 1024):
                    if out.tell() + len(data) > LIMIT:
                        raise ValueError("Export too large")
                    out.write(data)
                if ssh.wait(timeout=30):
                    raise OSError("SSH unavailable")
            finally:
                if ssh.poll() is None:
                    ssh.kill()
    unpack(archive, src)
    incoming = snapshots(src)
    if not incoming:
        raise ValueError("Missing TripPocket snapshots")
    origin = ["--from-repo", src, "--from-password-file", KEYS / "source"]
    if init:
        restic("init", "--copy-chunker-params", *origin)
    restic("copy", *origin, *MATCH)
    restic("check", "--read-data")
    local = snapshots()
    if {s["id"] for s in incoming} - {s.get("original", s["id"]) for s in local}:
        raise ValueError("Incomplete copy")
    newest = max(datetime.fromisoformat(s["time"]) for s in local)
    age = (datetime.now(timezone.utc) - newest).total_seconds() / 3600
    print(f"{len(local)} snapshots, latest {newest.isoformat()}, {age:.1f}h old")
    if age < -1 or age > 72:
        raise ValueError("Check clock or backup age")
    return newest.isoformat()


def main():
    import sys
    os.umask(0o077)
    for path in [BASE, KEYS, KEYS / "mac", KEYS / "source", KEYS / "export"]:
        info = path.lstat()
        if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) & 0o077:
            raise PermissionError("Check private permissions")
    with (BASE / "pull.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        status = {"attempt": datetime.now(timezone.utc).isoformat(), "ok": False}
        current = BASE / "status.json"
        if current.exists():
            try:
                status["snapshot"] = json.loads(current.read_text())["snapshot"]
            except (KeyError, TypeError, ValueError):
                pass
        try:
            with tempfile.TemporaryDirectory(dir=BASE) as tmp:
                status["snapshot"] = pull(Path(tmp), sys.argv[1:] == ["--init"])
            status["ok"] = True
        finally:
            path = BASE / "status.tmp"
            path.write_text(json.dumps(status) + "\n")
            path.replace(current)


if __name__ == "__main__":
    main()
