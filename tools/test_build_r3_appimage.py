"""Tests for tools/build_r3_appimage.py — icns→png decode + AppDir staging."""
import json
import struct
import tempfile
import unittest
from pathlib import Path

from tools.build_r3_appimage import decode_icns_to_pngs, stage_appdir

# A valid minimal 1x1 PNG in raw bytes (used as icns frame payload)
PNG_1x1_BYTES = (
    b'\x89PNG\r\n\x1a\n'
    b'\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x00\x00\x00\xb1'
    b'\xfdx'
)


def build_icns(*frames, types=None) -> bytes:
    """Build a minimal icns container matching the brief's layout: header + ist + frames.

    Header: 'icns' + u32 total length (8 bytes).
    ist block: 4-byte 'ist ' + u32 length=8 (no payload beyond header, 8 bytes total).
    Each frame: 4-byte type + u32 length (includes 8-byte header) + payload.

    Args:
        frames: sequence of frame payload bytes
        types: optional sequence of 4-byte frame types (defaults to ic07 for all)
    """
    if types is None:
        types = [b"ic07"] * len(frames)
    elif len(types) != len(frames):
        raise ValueError("types must match number of frames")
    body = b"icns" + struct.pack(">I", 8)  # total length placeholder
    body += b"ist " + struct.pack(">I", 8)  # ist block, length 8, no payload beyond header
    total = 8 + 8
    for frame_type, frame in zip(types, frames):
        body += frame_type + struct.pack(">I", 8 + len(frame)) + frame
        total += 8 + len(frame)
    body = b"icns" + struct.pack(">I", total) + body[8:]
    return body


class TestDecodeICNS(unittest.TestCase):
    def test_decode_icns_returns_png_frames(self):
        # a minimal icns: "icns" header + ist SIZE 8 + an "ic07" (PNG) chunk
        body = build_icns(PNG_1x1_BYTES)
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "r3-icon.icns"; p.write_bytes(body)
            frames = decode_icns_to_pngs(p)
            self.assertTrue(frames and frames[0] == PNG_1x1_BYTES)

    def test_decode_icns_skips_non_png_chunks(self):
        # icns with ic07 PNG and is32 (non-PNG) chunk to be skipped
        jpeg_bytes = b"\xff\xd8\xff\xe0"  # JPEG SOI marker
        body = build_icns(PNG_1x1_BYTES, jpeg_bytes, types=[b"ic07", b"is32"])
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "r3-icon.icns"; p.write_bytes(body)
            frames = decode_icns_to_pngs(p)
            # Only the PNG frame should be returned; the non-PNG is32 chunk is skipped
            self.assertEqual(len(frames), 1)
            self.assertEqual(frames[0], PNG_1x1_BYTES)

    def test_decode_icns_returns_frames_in_order(self):
        body = build_icns(PNG_1x1_BYTES, PNG_1x1_BYTES, PNG_1x1_BYTES)
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "r3-icon.icns"; p.write_bytes(body)
            frames = decode_icns_to_pngs(p)
            self.assertEqual(len(frames), 3)
            self.assertEqual(frames[0], PNG_1x1_BYTES)
            self.assertEqual(frames[1], PNG_1x1_BYTES)
            self.assertEqual(frames[2], PNG_1x1_BYTES)


class TestStageAppDirLayout(unittest.TestCase):
    def test_stage_appdir_layout(self):
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            dst = td / "AppDir"

            # fake ui dir
            ui = td / "ui"; ui.mkdir()
            (ui / "bundle.nshc").write_text("bundle spec")
            (ui / "app.json").write_text("{}")
            (ui / "capabilities.json").write_text("{}")
            assets = ui / "assets"; assets.mkdir()
            (assets / "r3-icon.svg").write_text("svg")

            host = td / "nsh-gpui-host"; host.write_text("host binary")
            launcher = td / "R3Code"; launcher.write_text("launcher binary")
            rust_server = td / "t3code"; rust_server.write_text("t3code binary")
            python_runtime = td / "python"; python_runtime.mkdir()
            (python_runtime / "bin").mkdir()
            (python_runtime / "bin" / "python3.11").write_text("python3.11")
            theme_meta = td / "theme-built.json"; theme_meta.write_text("{}")
            identity_file = td / "build-identity.json"; identity_file.write_text(
                json.dumps({"r3Version": "0.1.10", "r3Sha": "a" * 9})
            )
            # Read the identity dict from the file for build_identity.write_identity
            identity_dict = json.loads(identity_file.read_text())
            icon = td / "r3-icon.icns"; icon.write_bytes(build_icns(PNG_1x1_BYTES))

            # The theme supervisor reads index.css and themePalettes.ts from
            # the theme/ directory at runtime; stage_appdir copies them from a
            # T3code checkout. Create a minimal fake checkout so the test does
            # not depend on the real sibling checkout.
            checkout = td / "T3code"
            (checkout / "apps" / "web" / "src").mkdir(parents=True)
            (checkout / "packages" / "shared" / "src").mkdir(parents=True)
            (checkout / "apps" / "web" / "src" / "index.css").write_text("/* css */")
            (checkout / "packages" / "shared" / "src" / "themePalettes.ts").write_text("// palettes")

            version = "0.1.10"; platform = "linux"

            result = stage_appdir(
                ui, host, launcher, rust_server, python_runtime,
                theme_meta, identity_dict, icon, dst, version, platform,
                checkout=checkout
            )

            self.assertTrue((dst / "nsh-gpui-host").exists(), "nsh-gpui-host must exist")
            self.assertTrue((dst / "R3Code").exists(), "R3Code must exist")
            self.assertTrue((dst / "AppRun").exists(), "AppRun must exist")
            self.assertTrue((dst / "AppRun").stat().st_mode & 0o111, "AppRun must be executable")
            self.assertIn("R3Code", (dst / "AppRun").read_text(), "AppRun must exec the R3Code launcher")
            # appimagetool requires a .desktop file at the AppDir root.
            desktop = [p for p in dst.iterdir() if p.suffix == ".desktop"]
            self.assertTrue(desktop, "a .desktop file must exist at the AppDir root")
            self.assertIn("Exec=R3Code", desktop[0].read_text())
            self.assertTrue((dst / "nsh" / "bundle.nshc").exists(), "nsh/bundle.nshc must exist")
            self.assertTrue((dst / "nsh" / "app.json").exists(), "nsh/app.json must exist")
            self.assertTrue((dst / "nsh" / "capabilities.json").exists(), "nsh/capabilities.json must exist")
            self.assertTrue((dst / "nsh" / "assets").exists(), "nsh/assets/ must exist")
            self.assertTrue((dst / "r3-server" / "t3code").exists(), "r3-server/t3code must exist")
            self.assertTrue((dst / "python" / "bin" / "python3.11").exists(), "python/bin/python3.11 must exist")
            self.assertTrue((dst / "theme" / "r3_theme_supervisor.py").exists(), "theme/r3_theme_supervisor.py must exist")
            self.assertTrue((dst / "theme" / "index.css").exists(), "theme/index.css must exist (reference theme source)")
            self.assertTrue((dst / "theme" / "themePalettes.ts").exists(), "theme/themePalettes.ts must exist (reference theme source)")
            self.assertTrue((dst / "r3_server_supervisor.py").exists(), "r3_server_supervisor.py at root must exist")
            self.assertTrue((dst / ".DirIcon").exists(), ".DirIcon must exist")
            self.assertTrue((dst / "r3-icon.png").exists(), "r3-icon.png must exist")
            self.assertTrue((dst / "buildIdentity.ts").exists(), "buildIdentity.ts must exist")
            self.assertTrue((dst / "build-identity.json").exists(), "build-identity.json must exist")

            identity_content = (dst / "buildIdentity.ts").read_text()
            self.assertIn("0.1.10", identity_content)
            self.assertIn("linux", identity_content)

            diricon_content = (dst / ".DirIcon").read_bytes()
            self.assertEqual(diricon_content, PNG_1x1_BYTES)
            self.assertEqual((dst / "r3-icon.png").read_bytes(), PNG_1x1_BYTES)


if __name__ == "__main__":
    unittest.main()
