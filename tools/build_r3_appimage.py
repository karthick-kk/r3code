"""Assemble a flat Linux AppDir from staged parts (icns→png decode + staging)."""
from __future__ import annotations

import json
import shutil
import struct
from pathlib import Path

from tools import build_identity

ROOT = Path(__file__).resolve().parent.parent

PNG_FRAME_TYPES = (b"ic07", b"ic08", b"ic09", b"ic10", b"ic11", b"ic12", b"ic13", b"ic14")


def _iter_icns_frames(data: bytes) -> list[bytes]:
    """Yield (type, payload) pairs from an icns container.

    Container: 8-byte header ('icns' + big-endian u32 total length), then
    repeating blocks of (OSType type + u32 big-endian length including the
    8-byte header + payload). The total-length field is sometimes fudged, so we
    parse until EOF rather than trusting the header value.
    """
    if data[:4] != b"icns":
        raise ValueError("not an icns file: bad magic")
    frames = []
    offset = 8
    end = len(data)
    while offset + 8 <= end:
        chunk_type = data[offset:offset + 4]
        (length,) = struct.unpack(">I", data[offset + 4:offset + 8])
        payload_start = offset + 8
        payload_end = payload_start + length - 8
        if length < 8 or payload_end > end:
            break  # malformed/fudged tail; stop parsing
        payload = data[payload_start:payload_end]
        frames.append((chunk_type, payload))
        offset = payload_end
    return frames


def decode_icns_to_pngs(icns_path: Path) -> list[bytes]:
    """Return the PNG frames from an icns file, in order found."""
    data = icns_path.read_bytes()
    frames = _iter_icns_frames(data)
    return [payload for ctype, payload in frames if ctype in PNG_FRAME_TYPES]


def _largest_frame(frames: list[bytes]) -> bytes:
    """Pick the largest frame (by PNG IHDR width) — fallback to last frame."""
    best = frames[0] if frames else b""
    best_size = -1
    for frame in frames:
        if frame[:8] == b"\x89PNG\r\n\x1a\n":
            w = struct.unpack(">I", frame[16:20])[0]
            h = struct.unpack(">I", frame[20:24])[0]
            size = w * h
            if size > best_size:
                best_size = size
                best = frame
    return best


def stage_appdir(
    ui: Path, host: Path, launcher: Path, rust_server: Path | None,
    python_runtime: Path | None, theme_meta: Path, identity: dict | None,
    icon: Path, dst: Path, version: str, platform: str
) -> Path:
    """Stage the flat Linux AppDir at dst."""
    dst = dst.absolute()
    if dst.exists():
        raise SystemExit(f"{dst} already exists; choose another destination")
    dst.mkdir(parents=True)

    # Licenses / notices (legal compliance).
    shutil.copy2(ROOT / "LICENSE", dst / "LICENSE.txt")
    shutil.copy2(ROOT / "LICENSING.md", dst / "LICENSING.md")
    shutil.copytree(ROOT / "LICENSES", dst / "LICENSES")

    # Host + launcher + UI bundle.
    shutil.copy2(host, dst / "nsh-gpui-host")
    shutil.copy2(launcher, dst / "R3Code")
    # appimagetool requires an AppRun at the AppDir root to produce a bootable
    # AppImage. It execs the sibling R3Code launcher, which is the real entry.
    apprun = dst / "AppRun"
    apprun.write_text(
        "#!/bin/sh\n"
        'HERE="$(dirname "$(readlink -f "$0")")"\n'
        'exec "$HERE/R3Code" "$@"\n'
    )
    apprun.chmod(0o755)
    # appimagetool requires a .desktop file at the AppDir root; it derives
    # the AppImage's app id and icon from it. Name it after the bundle id.
    (dst / "com.example.t3ui.desktop").write_text(
        "[Desktop Entry]\n"
        "Type=Application\n"
        "Name=R3 Code\n"
        "Comment=Native client for agent-assisted development\n"
        'Exec=R3Code\n'
        "Icon=r3-icon\n"
        "Categories=Development;IDE;\n"
        "Terminal=false\n"
    )
    nsh = dst / "nsh"; nsh.mkdir()
    shutil.copy2(ui / "bundle.nshc", nsh / "bundle.nshc")
    shutil.copy2(ui / "app.json", nsh / "app.json")
    shutil.copy2(ui / "capabilities.json", nsh / "capabilities.json")
    shutil.copytree(ui / "assets", nsh / "assets")
    shutil.copy2(theme_meta, nsh / "theme-built.json")

    if rust_server is not None:
        rust_dir = dst / "r3-server"; rust_dir.mkdir()
        rust_dest = rust_dir / "t3code"
        shutil.copy2(rust_server, rust_dest)
        rust_dest.chmod(0o755)

    if python_runtime is not None:
        shutil.copytree(python_runtime, dst / "python", symlinks=True)

    theme_resources = dst / "theme"; theme_resources.mkdir()
    for name in ("r3_theme_supervisor.py", "build_theme.py", "gen_nsh_theme.py", "gen_theme.py"):
        shutil.copy2(ROOT / "tools" / name, theme_resources / name)
    shutil.copy2(ROOT / "tools" / "r3_server_supervisor.py", dst / "r3_server_supervisor.py")

    if identity is not None:
        # Inject version and platform into the identity dict for build_identity
        identity_dict = dict(identity)
        identity_dict["version"] = version
        identity_dict["platform"] = platform
        build_identity.write_identity(dst / "buildIdentity.ts", identity_dict)
        (dst / "build-identity.json").write_text(json.dumps(identity_dict))

    frames = decode_icns_to_pngs(icon)
    png = _largest_frame(frames)
    (dst / ".DirIcon").write_bytes(png)
    (dst / "r3-icon.png").write_bytes(png)

    return dst


__all__ = ["decode_icns_to_pngs", "stage_appdir"]
