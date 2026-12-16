import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from tools.build_identity import build_identity, verify_release_inputs


class BuildIdentityTest(unittest.TestCase):
    def test_release_checks_the_reference_and_bundled_inputs(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / 'r3'
            upstream = Path(temporary) / 't3'
            hashes = {}
            for original, bundled in [('LICENSE', 'LICENSES/T3-Code-MIT.txt'),
                                      ('apps/server/src/provider/model-manifest.json', 'server-rs/data/model-manifest.json')]:
                for path in [upstream / original, root / bundled]:
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(original.encode())
                hashes[original] = hashlib.sha256(original.encode()).hexdigest()
            (root / 't3-release.json').write_text(json.dumps({
                'tag': 'v1.0.1', 'version': '1.0.1', 'commit': 'a' * 40,
                'sourceTree': 'b' * 40, 'sourceSha256': hashes,
            }))
            (root / 'R3_VERSION').write_text('0.2.0')
            (upstream / 'apps/desktop').mkdir(parents=True)
            (upstream / 'apps/desktop/package.json').write_text('{"version":"1.0.0"}')
            refs = {'HEAD': 'a' * 40, 'HEAD^{tree}': 'b' * 40, 'refs/tags/v1.0.1^{commit}': 'a' * 40}
            def git(repo, *args):
                if args[0] == 'status': return ''
                if '--short=9' in args: return refs['HEAD'][:9]
                return refs[args[-1]]
            with patch('tools.build_identity.git', side_effect=git):
                verify_release_inputs(root, upstream)
                result = build_identity(root, upstream)
                self.assertEqual((result['t3Version'], result['referenceT3Version']), ('1.0.1', '1.0.0'))
                refs['HEAD'] = 'c' * 40
                with self.assertRaisesRegex(ValueError, 'stable T3 tag'):
                    verify_release_inputs(root, upstream)
                refs['HEAD'] = 'a' * 40
                (root / 'server-rs/data/model-manifest.json').write_text('old manifest')
                with self.assertRaisesRegex(ValueError, 'Bundled file'):
                    verify_release_inputs(root, upstream)
                (upstream / 'LICENSE').write_text('changed license')
                with self.assertRaisesRegex(ValueError, 'source mismatch'):
                    verify_release_inputs(root, upstream)

    def test_build_identity_reads_release_and_host(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / "r3"
            upstream = Path(temporary) / "t3"
            root.mkdir()
            (upstream / "apps/desktop").mkdir(parents=True)
            (root / "R3_VERSION").write_text("0.2.0\n")
            host = root / "host"
            host.write_bytes(b"host executable")
            (root / "third_party/nsh-host-combined-src/.git").mkdir(parents=True)
            (root / "t3-release.json").write_text(json.dumps({"tag": "v0.1.9", "version": "0.1.9", "commit": "a" * 40}))
            (upstream / "apps/desktop/package.json").write_text('{"version":"0.1.8"}')

            def git(repo, *args):
                if args[0] == "status": return ""
                if "refs/tags/v0.1.9^{commit}" in args: return "a" * 40
                return "b" * 9 if repo == root else "c" * 9

            with patch("tools.build_identity.git", side_effect=git):
                result = build_identity(root, upstream, host)
                self.assertEqual((result["r3Version"], result["officialT3Version"], result["officialT3Sha"]), ("0.2.0", "0.1.9", "a" * 9))
                self.assertEqual((result["referenceT3Version"], result["referenceT3Sha"]), ("0.1.8", "c" * 9))
                self.assertEqual(result["hostSourceShaAtPackaging"], "c" * 9)
                self.assertEqual(result["hostExecutableSha256"], hashlib.sha256(host.read_bytes()).hexdigest())


if __name__ == "__main__":
    unittest.main()
