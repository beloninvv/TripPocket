import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import pull


class PullTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.archive = self.root / "example.tar"

    def extract(self, path, kind=tarfile.REGTYPE):
        with tarfile.open(self.archive, "w") as tf:
            entry = tarfile.TarInfo(path)
            entry.type = kind
            entry.size = 3
            tf.addfile(entry, io.BytesIO(b"abc"))
        pull.unpack(self.archive, self.root / "out")

    def test_only_restic_paths(self):
        name = "data/aa/" + "a" * 64
        self.extract(name)
        self.assertEqual((self.root / "out" / name).read_bytes(), b"abc")
        for path in ["../outside", "/tmp/outside", "keys/mac", "locks/" + "a"*64]:
            with self.assertRaises(ValueError):
                self.extract(path)
        for kind in (tarfile.SYMTYPE, tarfile.LNKTYPE, tarfile.FIFOTYPE):
            with self.assertRaises(ValueError):
                self.extract("config", kind)

    def test_duplicate_and_oversize(self):
        with patch.object(pull, "LIMIT", 2), self.assertRaises(ValueError):
            self.extract("config")
        self.extract("config")
        with self.assertRaises(FileExistsError):
            self.extract("config")

    def test_last_snapshot_survives_failed_attempt(self):
        keys = self.root / "keys"
        keys.mkdir(mode=0o700)
        for name in ["mac", "source", "export"]:
            (keys / name).touch(mode=0o600)
        status = self.root / "status.json"
        status.write_text('{"ok":true,"snapshot":"previous"}')
        with patch.object(pull, "BASE", self.root), patch.object(pull, "KEYS", keys), \
                patch.object(pull, "pull", side_effect=OSError), self.assertRaises(OSError):
            pull.main()
        result = json.loads(status.read_text())
        self.assertFalse(result["ok"])
        self.assertEqual(result["snapshot"], "previous")


if __name__ == "__main__":
    unittest.main()
