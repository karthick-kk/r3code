"""Tests for tools/rebuild_r3_appimage.py — AppImage rebuild orchestrator.

The full pipeline is mocked (cargo/nsh/clang/appimagetool, build_identity,
stage_r3_source.Sources) so no 10-minute host build or T3code checkout is
required.

Two required tests per the brief:
  1. test_rebuild_rejects_missing_appimagetool  → bad appimagetool → clear
     error naming the pinned version+URL.
  2. test_rebuild_packs_to_appimage  → full mocked pipeline produces
     R3Code-x86_64.AppImage at --output.
"""
from __future__ import annotations

import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from tools.rebuild_r3_appimage import APPIMAGE_TOOL_VERSION, pack_appdir


def fake_host_run_side_effect(cmd, *args, **kwargs):
    """Stand-in for subprocess.run across the orchestrator tests.

    The host validation probe (`validate_host`) runs the host binary; a
    capable host parses R3's startup flags and exits nonzero on the bogus
    bundle without an "unknown argument" warning. Everything else (cargo,
    nsh build, clang) reports success; clang actually creates its -o file.
    """
    argv = [str(c) for c in cmd] if not isinstance(cmd, str) else [cmd]
    if "nsh-gpui-host" in argv[0] and "--window-title" in argv:
        return MagicMock(returncode=1, stderr="cannot read bundle /nonexistent.nshc", stdout="")
    if any("appimagetool" in a for a in argv):
        return MagicMock(returncode=1, stderr="appimagetool failure", stdout="")
    if any(Path(a).name == "clang" for a in argv):
        for i, arg in enumerate(argv):
            if arg == "-o" and i + 1 < len(argv):
                Path(argv[i + 1]).write_bytes(b"linux-launcher-binary")
                break
        return MagicMock(returncode=0)
    return MagicMock(returncode=0)


class TestPackAppDir(unittest.TestCase):
    """Verify pack_appdir invokes appimagetool with correct argv."""

    def test_pack_appdir_runs_appimagetool(self):
        with tempfile.TemporaryDirectory() as td_str:
            td = Path(td_str)
            appdir = td / "AppDir"
            appdir.mkdir(parents=True)
            output = td / "R3Code-x86_64.AppImage"

            with patch("tools.rebuild_r3_appimage.subprocess.run") as mock_run:
                pack_appdir(appdir, output, Path("/tmp/appimagetool"))

            argv = mock_run.call_args[0][0]
            self.assertEqual(argv, ["/tmp/appimagetool", "--appimage-extract-and-run", str(appdir), str(output)])


class TestRebuildR3AppImage(unittest.TestCase):
    """Test the rebuild orchestrator and pack_appdir."""

    @patch("tools.rebuild_r3_appimage.stage_appdir", return_value=Path("/tmp/FakeAppDir"))
    @patch("tools.rebuild_r3_appimage._download_appimagetool", side_effect=RuntimeError("appimagetool 1.9.1 not available"))
    @patch("tools.rebuild_r3_appimage.build_identity.build_identity", return_value={"r3Version": "0.1.10", "r3Sha": "abc123def", "hostSourceTreeSha256": "hostdigest0", "hostBuiltFromSource": True})
    @patch("tools.rebuild_r3_appimage.subprocess.run")
    @patch("tools.rebuild_r3_appimage.build_theme.stage_theme_build", return_value={"light": "ocean", "dark": "ocean", "contrast": 100})
    @patch("tools.rebuild_r3_appimage.build_theme.Sources", return_value=MagicMock())
    def test_rebuild_rejects_missing_appimagetool(
        self,
        mock_sources,
        mock_stage_theme_build,
        mock_subprocess,
        mock_build_identity,
        mock_download_appimagetool,
        mock_stage_appdir,
    ):
        """appimagetool failure → clear error naming the pinned version + URL."""
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            output = td / "R3Code-x86_64.AppImage"
            fake_host = td / "nsh-gpui-host"
            fake_host.write_bytes(b"--window-title--wait-for-ui")

            fake_host_source = td / "host-source"
            fake_host_source.mkdir(parents=True)
            (fake_host_source / "crates/gpui").mkdir(parents=True)
            (fake_host_source / "crates/gpui/Cargo.toml").write_text("[package]\nname = 'gpui'\n")
            (fake_host_source / ".git").mkdir()
            (fake_host_source / ".git/r3-prepared-host").write_text("e626a8dd8f8d8b277b9507cfd5ac74d0e67020f3\n")

            def run_side_effect(cmd, *args, **kwargs):
                result = fake_host_run_side_effect(cmd, *args, **kwargs)
                argv = [str(c) for c in cmd] if not isinstance(cmd, str) else [cmd]
                if any("appimagetool" in a for a in argv):
                    raise RuntimeError("appimagetool 1.9.1 not available")
                return result

            mock_subprocess.side_effect = run_side_effect

            from tools.rebuild_r3_appimage import prepare_appimage
            with self.assertRaisesRegex(
                RuntimeError,
                rf"appimagetool.*{APPIMAGE_TOOL_VERSION}.*"
                r"https://github\.com/AppImage/appimagetool/releases/download/"
                rf"{APPIMAGE_TOOL_VERSION}/appimagetool-x86_64\.AppImage",
            ):
                prepare_appimage(
                    output=output,
                    theme_request=td / "theme-last.json",
                    host=fake_host,
                    build_host=False,
                    host_source=fake_host_source,
                    rust_server=None,
                    build_rust_server=False,
                    python_archive=None,
                    default_theme=False,
                    capture_source=False,
                )

    @patch("tools.rebuild_r3_appimage.stage_appdir", return_value=Path("/tmp/FakeAppDir"))
    @patch("tools.rebuild_r3_appimage._download_appimagetool", return_value=Path("/tmp/fake-appimagetool"))
    @patch("tools.rebuild_r3_appimage.build_identity.build_identity", return_value={"r3Version": "0.1.10", "r3Sha": "abc123def", "hostSourceTreeSha256": "hostdigest0", "hostBuiltFromSource": True})
    @patch("tools.rebuild_r3_appimage.stage_r3_source.verify_candidate_sources", return_value=None)
    @patch("tools.rebuild_r3_appimage.stage_r3_source.source_tree_digest", return_value="hostdigest0")
    @patch("tools.rebuild_r3_appimage.shutil.which", return_value="/usr/bin/nsh")
    @patch("tools.rebuild_r3_appimage.build_theme.stage_theme_build", return_value={"light": "ocean", "dark": "ocean", "contrast": 100})
    @patch("tools.rebuild_r3_appimage.build_theme.Sources", return_value=MagicMock())
    @patch("tools.rebuild_r3_appimage.build_theme.normalize_request", return_value={"themeLight": "ocean", "themeDark": "ocean", "contrast": 100, "customThemes": [], "requestId": ""})
    @patch("tools.rebuild_r3_appimage.select_build_theme", return_value={"themeLight": "ocean", "themeDark": "ocean", "contrast": 100, "customThemes": [], "requestId": ""})
    @patch("tools.rebuild_r3_appimage.subprocess.run")
    def test_rebuild_packs_to_appimage(
        self,
        mock_subprocess,
        mock_select_theme,
        mock_normalize_request,
        mock_sources,
        mock_stage_theme_build,
        mock_which,
        mock_source_tree_digest,
        mock_verify_candidates,
        mock_build_identity,
        mock_download_appimagetool,
        mock_stage_appdir,
    ):
        """Full mocked pipeline → R3Code-x86_64.AppImage produced at --output."""
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            output = td / "R3Code-x86_64.AppImage"
            fake_host = td / "nsh-gpui-host"
            fake_host.write_bytes(b"--window-title--wait-for-ui")

            fake_host_source = td / "host-source"
            fake_host_source.mkdir(parents=True)
            (fake_host_source / "crates/gpui").mkdir(parents=True)
            (fake_host_source / "crates/gpui/Cargo.toml").write_text("[package]\nname = 'gpui'\n")
            (fake_host_source / ".git").mkdir()
            (fake_host_source / ".git/r3-prepared-host").write_text("e626a8dd8f8d8b277b9507cfd5ac74d0e67020f3\n")

            mock_select_theme.return_value = {
                "themeLight": "ocean", "themeDark": "ocean", "contrast": 100,
                "customThemes": [], "requestId": "",
            }
            mock_normalize_request.return_value = {
                "themeLight": "ocean", "themeDark": "ocean", "contrast": 100,
                "customThemes": [], "requestId": "",
            }
            mock_stage_theme_build.return_value = {"light": "ocean", "dark": "ocean", "contrast": 100}
            mock_sources.return_value = MagicMock()
            mock_source_tree_digest.return_value = "hostdigest0"
            mock_verify_candidates.return_value = None
            mock_which.return_value = "/usr/bin/nsh"
            mock_build_identity.return_value = {
                "r3Version": "0.1.10", "r3Sha": "abc123def",
                "hostSourceTreeSha256": "hostdigest0", "hostBuiltFromSource": True,
            }
            mock_download_appimagetool.return_value = Path("/tmp/fake-appimagetool")

            # Record what pack_appdir was called with
            pack_appdir_calls = []

            def fake_pack_appdir(appdir, output_path, appimagetool):
                pack_appdir_calls.append((appdir, output_path, appimagetool))
                Path(output_path).write_bytes(b"AppImage-magic")
                return output_path

            with patch("tools.rebuild_r3_appimage.pack_appdir", side_effect=fake_pack_appdir), \
                 patch("tools.rebuild_r3_appimage.subprocess.run", side_effect=fake_host_run_side_effect):

                from tools.rebuild_r3_appimage import prepare_appimage
                prepare_appimage(
                    output=output,
                    theme_request=td / "theme-last.json",
                    host=fake_host,
                    build_host=False,
                    host_source=fake_host_source,
                    rust_server=None,
                    build_rust_server=False,
                    python_archive=None,
                    default_theme=False,
                    capture_source=True,
                )

            # pack_appdir was invoked with correct args
            self.assertTrue(pack_appdir_calls, "pack_appdir must be called")
            self.assertEqual(str(output), str(pack_appdir_calls[0][1]), "pack_appdir output must match --output")

            # AppImage produced at --output with .AppImage suffix
            self.assertTrue(output.exists(), "AppImage must exist at --output")
            self.assertTrue(str(output).endswith(".AppImage"), "output path must end with .AppImage")
            self.assertEqual(output.read_bytes(), b"AppImage-magic")

    @patch("tools.rebuild_r3_appimage.stage_appdir", return_value=Path("/tmp/FakeAppDir"))
    @patch("tools.rebuild_r3_appimage._download_appimagetool", return_value=Path("/tmp/fake-appimagetool"))
    @patch("tools.rebuild_r3_appimage.build_identity.build_identity", return_value={"r3Version": "0.1.10", "r3Sha": "abc123def", "hostSourceTreeSha256": "hostdigest0", "hostBuiltFromSource": True})
    @patch("tools.rebuild_r3_appimage.stage_python_runtime.stage_runtime")
    @patch("tools.rebuild_r3_appimage.shutil.which", return_value="/usr/bin/nsh")
    @patch("tools.rebuild_r3_appimage.build_theme.stage_theme_build", return_value={"light": "ocean", "dark": "ocean", "contrast": 100})
    @patch("tools.rebuild_r3_appimage.build_theme.Sources", return_value=MagicMock())
    @patch("tools.rebuild_r3_appimage.build_theme.normalize_request", return_value={"themeLight": "ocean", "themeDark": "ocean", "contrast": 100, "customThemes": [], "requestId": ""})
    @patch("tools.rebuild_r3_appimage.select_build_theme", return_value={"themeLight": "ocean", "themeDark": "ocean", "contrast": 100, "customThemes": [], "requestId": ""})
    @patch("tools.rebuild_r3_appimage.subprocess.run")
    def test_python_metadata_is_linux_targeted(
        self,
        mock_subprocess,
        mock_select_theme,
        mock_normalize_request,
        mock_sources,
        mock_stage_theme_build,
        mock_which,
        mock_stage_runtime,
        mock_build_identity,
        mock_download_appimagetool,
        mock_stage_appdir,
    ):
        """The Linux orchestrator validates the Python archive against the
        nested linux.x86_64 digest by injecting platform/target onto the
        metadata dict it hands to stage_runtime (not the flat darwin sha)."""
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            output = td / "R3Code-x86_64.AppImage"
            fake_host = td / "nsh-gpui-host"
            fake_host.write_bytes(b"--window-title--wait-for-ui")

            fake_host_source = td / "host-source"
            fake_host_source.mkdir(parents=True)
            (fake_host_source / "crates/gpui").mkdir(parents=True)
            (fake_host_source / "crates/gpui/Cargo.toml").write_text("[package]\nname = 'gpui'\n")
            (fake_host_source / ".git").mkdir()
            (fake_host_source / ".git/r3-prepared-host").write_text("e626a8dd8f8d8b277b9507cfd5ac74d0e67020f3\n")

            python_archive = td / "cpython.tar.gz"
            python_archive.write_bytes(b"fake-gzip")

            mock_subprocess.side_effect = fake_host_run_side_effect

            captured = {}

            def capture_stage_runtime(archive, destination, metadata):
                captured["metadata"] = metadata
                return destination / "python"

            mock_stage_runtime.side_effect = capture_stage_runtime

            def fake_pack_appdir(appdir, output_path, appimagetool):
                Path(output_path).write_bytes(b"AppImage-magic")
                return output_path

            with patch("tools.rebuild_r3_appimage.pack_appdir", side_effect=fake_pack_appdir):
                from tools.rebuild_r3_appimage import prepare_appimage
                prepare_appimage(
                    output=output,
                    theme_request=td / "theme-last.json",
                    host=fake_host,
                    build_host=False,
                    host_source=fake_host_source,
                    rust_server=None,
                    build_rust_server=False,
                    python_archive=python_archive,
                    default_theme=False,
                    capture_source=False,
                )

            # stage_runtime was called with the linux-targeted metadata dict.
            self.assertIn("metadata", captured, "stage_runtime must receive the Python metadata")
            meta = captured["metadata"]
            self.assertEqual(meta["platform"], "linux")
            self.assertEqual(meta["target"], "x86_64")
            # The nested linux digest is present in the shipped metadata file,
            # so the lookup that stage_runtime performs will hit it.
            self.assertIn("linux", meta)
            self.assertEqual(meta["linux"]["x86_64"], "3288c54cea3db350052019b3f8b558dd8a3da8afa6fda573f5fd2bcb37635b4a")


if __name__ == "__main__":
    unittest.main()
