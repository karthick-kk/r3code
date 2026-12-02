import hashlib
import io
from pathlib import Path
import tarfile
import tempfile
import unittest

from tools.stage_python_runtime import stage_runtime


class StagePythonRuntimeTest(unittest.TestCase):
    def make_archive(self, path, extra=None):
        with tarfile.open(path, "w:gz") as tar:
            for name in ("python/bin/python3.11", "python/lib/python3.11/LICENSE.txt"):
                item = tarfile.TarInfo(name)
                item.size = 1
                tar.addfile(item, io.BytesIO(b"x"))
            if extra:
                tar.addfile(extra)
        return {"archiveSha256": hashlib.sha256(path.read_bytes()).hexdigest()}

    def test_extracts_verified_runtime_and_rejects_wrong_hash(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            archive = root / "runtime.tar.gz"
            metadata = self.make_archive(archive)
            self.assertTrue((stage_runtime(archive, root / "ok", metadata) / "bin/python3.11").is_file())
            with self.assertRaisesRegex(ValueError, "checksum"):
                stage_runtime(archive, root / "wrong", {"archiveSha256": "wrong"})

    def test_rejects_symlink_escape(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            link = tarfile.TarInfo("python/bin/escape")
            link.type = tarfile.SYMTYPE
            link.linkname = "../../outside"
            archive = root / "runtime.tar.gz"
            metadata = self.make_archive(archive, link)
            with self.assertRaisesRegex(ValueError, "unsafe link"):
                stage_runtime(archive, root / "out", metadata)

    def test_accepts_relative_symlink_within_root(self):
        """The real standalone-CPython archive uses many relative `..` symlinks
        that stay inside python/ (python3 -> python3.11, terminfo ../x/y).
        These must extract without being flagged as unsafe."""
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            link = tarfile.TarInfo("python/bin/python3")
            link.type = tarfile.SYMTYPE
            link.linkname = "python3.11"
            nested = tarfile.TarInfo("python/share/terminfo/1/1178")
            nested.type = tarfile.SYMTYPE
            nested.linkname = "../a/adm1178"
            archive = root / "runtime.tar.gz"
            metadata = self.make_archive(archive, link)
            # Rebuild with both links (make_archive computes the hash, so
            # add both in one archive).
            with tarfile.open(archive, "w:gz") as tar:
                for name in ("python/bin/python3.11", "python/lib/python3.11/LICENSE.txt",
                             "python/share/terminfo/a/adm1178"):
                    item = tarfile.TarInfo(name)
                    item.size = 1
                    tar.addfile(item, io.BytesIO(b"x"))
                tar.addfile(link)
                tar.addfile(nested)
            metadata = {"archiveSha256": hashlib.sha256(archive.read_bytes()).hexdigest()}
            runtime = stage_runtime(archive, root / "out", metadata)
            self.assertTrue((runtime / "bin/python3").is_symlink())
            self.assertTrue((runtime / "share/terminfo/1/1178").is_symlink())

    def test_rejects_linux_archive_digest_mismatch(self):
        meta = {"version": "3.11.18", "release": "20261110",
                "archiveSha256": "0" * 64, "platform": "linux", "target": "x86_64"}
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            ar = root / "cpython.tar.gz"
            ar.write_bytes(b"x")
            with self.assertRaises(ValueError):
                stage_runtime(ar, root / "dst", meta)

    def test_missing_platform_key_is_an_error(self):
        # a sha256 that matches the 1-byte archive below, but no "platform"/"target"
        # key to select a runtime, so the lookup must not guess.
        digest = hashlib.sha256(b"x").hexdigest()
        meta = {"version": "3.11.18", "release": "20261110",
                "archiveSha256": digest}
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            ar = root / "cpython.tar.gz"
            ar.write_bytes(b"x")
            with self.assertRaises(ValueError):
                stage_runtime(ar, root / "dst", meta)


if __name__ == "__main__":
    unittest.main()
