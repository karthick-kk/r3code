"""Assemble a flat Linux AppDir from staged parts (icns→png decode + staging)."""
from __future__ import annotations

import json
import os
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
    icon: Path, dst: Path, version: str, platform: str,
    checkout: Path | None = None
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
    # The reference theme sources (index.css tokens + built-in palettes) the
    # theme supervisor reads at runtime: r3_theme_supervisor.py sets
    # T3_INDEX_CSS and T3_THEME_PALETTES to HERE/index.css and
    # HERE/themePalettes.ts. Without these, every live theme apply fails with
    # "Cannot read the reference theme sources". The macOS builder
    # (build_r3_app.py:108-109) stages them; this is the Linux equivalent.
    # T3_CHECKOUT resolves a worktree build (whose ROOT.parent has no checkout)
    # to the shared one; build_theme.py uses the same variable.
    checkout = checkout or Path(os.environ.get("T3_CHECKOUT") or ROOT.parent / "T3code")
    css_src = checkout / "apps" / "web" / "src" / "index.css"
    palettes_src = checkout / "packages" / "shared" / "src" / "themePalettes.ts"
    if not css_src.is_file() or not palettes_src.is_file():
        raise FileNotFoundError(
            f"Reference theme sources not found at {checkout}. "
            "Clone the T3code checkout (sibling of the repo) or set T3_CHECKOUT."
        )
    shutil.copy2(css_src, theme_resources / "index.css")
    shutil.copy2(palettes_src, theme_resources / "themePalettes.ts")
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
