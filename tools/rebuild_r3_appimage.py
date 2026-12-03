"""Rebuild orchestrator for R3 Code Linux AppImage — the Linux sibling of tools/rebuild_r3_app.py.

The output is staged for review; this command never stops or opens an app.  In
particular, the theme metadata and the compiled UI come from the same staged
source, rather than copying metadata from an older bundle.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from tools import build_identity, build_theme, prepare_nsh_host, stage_python_runtime, stage_r3_source  # noqa: E402
from tools.build_r3_appimage import stage_appdir  # noqa: E402

# Pinned appimagetool version and checksum (verified 2026-12-02).
APPIMAGE_TOOL_VERSION = "1.9.1"
APPIMAGE_TOOL_SHA256 = "ed4ce84f0d9caff66f50bcca6ff6f35aae54ce8135408b3fa33abfc3cb384eb0"
APPIMAGE_TOOL_URL = (
    f"https://github.com/AppImage/appimagetool/releases/download/"
    f"{APPIMAGE_TOOL_VERSION}/appimagetool-x86_64.AppImage"
)

DEFAULT_OUTPUT = Path("build") / "R3Code-x86_64.AppImage"
RUST_SERVER_WORKSPACE = ROOT / "server-rs"
RELEASE_RUST_SERVER = RUST_SERVER_WORKSPACE / "target/release/t3code"


def _download_appimagetool() -> Path:
    """Download appimagetool if not present or hash mismatched."""
    appimage_path = Path("build/appimage-tooling/appimagetool-x86_64.AppImage")
    if appimage_path.is_file():
        sha256 = hashlib.sha256(appimage_path.read_bytes()).hexdigest()
        if sha256 == APPIMAGE_TOOL_SHA256:
            return appimage_path
        raise RuntimeError(
            f"appimagetool {APPIMAGE_TOOL_VERSION} at {appimage_path} has checksum "
            f"{sha256}; expected {APPIMAGE_TOOL_SHA256}. "
            f"Download from {APPIMAGE_TOOL_URL}"
        )

    import urllib.request

    os.makedirs(appimage_path.parent, exist_ok=True)
    try:
        with urllib.request.urlopen(APPIMAGE_TOOL_URL) as response:
            data = response.read()
    except Exception as exc:
        raise RuntimeError(
            f"appimagetool {APPIMAGE_TOOL_VERSION} download failed from {APPIMAGE_TOOL_URL}: {exc}"
        ) from exc
    sha256 = hashlib.sha256(data).hexdigest()
    if sha256 != APPIMAGE_TOOL_SHA256:
        raise RuntimeError(
            f"appimagetool {APPIMAGE_TOOL_VERSION} checksum mismatch: "
            f"expected {APPIMAGE_TOOL_SHA256}, got {sha256}. "
            f"Download from {APPIMAGE_TOOL_URL}"
        )
    appimage_path.write_bytes(data)
    appimage_path.chmod(0o755)
    return appimage_path


def read_saved_theme(path: Path) -> dict:
    """Use the saved request if present; invalid saved data is an error, not a reset."""
    return build_theme.read_request_file(path) or build_theme.default_request()


def select_build_theme(path: Path, *, default_theme: bool) -> dict:
    """Release builds can opt out of embedding the packager's personal theme."""
    return build_theme.default_request() if default_theme else read_saved_theme(path)


def pack_appdir(appdir: Path, output: Path, appimagetool: Path) -> Path:
    """Run appimagetool to produce the final AppImage.

    Passes --appimage-extract-and-run: a container or build host without FUSE
    (and no way to grant it) still packs; the output is identical.
    """
    subprocess.run([str(appimagetool), "--appimage-extract-and-run", str(appdir), str(output)], check=True)
    return output


def prepare_appimage(
    output: Path,
    theme_request: Path,
    host: Path | None,
    *,
    build_host: bool = True,
    host_source: Path | None = None,
    host_source_sha256: str | None = None,
    rust_server: Path | None = None,
    build_rust_server: bool = False,
    python_archive: Path | None = None,
    default_theme: bool = False,
    capture_source: bool = False,
) -> None:
    """Prepare the R3 Code AppImage (Linux).

    Mirrors `tools.rebuild_r3_app.prepare_app` for Linux: prepare host source →
    build host → nsh build → build identity → stage runtime → compile launcher →
    stage_appdir → pack_appdir.
    """
    output = output.absolute()
    if output.exists():
        raise FileExistsError(f"{output} already exists; choose another output")
    if default_theme and capture_source and python_archive is None:
        raise ValueError("A source-captured release candidate requires the pinned Python archive")
    if build_host and host is not None:
        raise ValueError("--host selects an existing executable and requires --skip-host-build")

    # Theme handling
    request = select_build_theme(theme_request, default_theme=default_theme)
    request = build_theme.normalize_request(request)

    # Host source resolution
    explicit_source = host_source is not None
    # Absolute in both branches: the host build runs with cwd=host_source/crates/gpui,
    # and a relative --target-dir would resolve against that cwd, burying the binary.
    # The explicit source stays strict (fail fast on a bad path); the default tree
    # is non-strict because prepare_host may create it just below.
    if explicit_source:
        host_source = host_source.resolve(strict=True)
    else:
        host_source = (Path("build/nsh-host-sources") / prepare_nsh_host.PATCHED_TREE).resolve()
    if build_host and not explicit_source and not host_source.exists():
        prepare_nsh_host.prepare_host(host_source)
    if build_host and not explicit_source:
        prepare_nsh_host.verify_prepared_host(host_source)
    if build_host and not (host_source / "crates/gpui/Cargo.toml").is_file():
        raise FileNotFoundError(
            f"Patched NSH host workspace missing at {host_source}; "
            "supply --host-source with a pinned checkout"
        )

    host_source_digest = None
    if capture_source or host_source_sha256 is not None:
        host_source_digest = stage_r3_source.source_tree_digest(host_source)
        if host_source_sha256 is not None and host_source_digest != host_source_sha256:
            raise ValueError("Patched NSH host checkout does not match the supplied source fingerprint")
    # Record the R3 source-tree fingerprint alongside the host's when capturing
    # sources, matching the mac orchestrator's --capture-source behavior.
    source_digests = None
    if capture_source:
        source_digests = {
            "r3SourceTreeSha256": stage_r3_source.source_tree_digest(ROOT),
            "hostSourceTreeSha256": host_source_digest,
            "hostBuiltFromSource": build_host,
        }

    # Build host
    if build_host:
        subprocess.run(
            [
                "cargo", "build", "--locked", "--release", "-p", "nsh-gpui-host",
                "--target-dir", str(host_source / "target"),
            ],
            cwd=host_source / "crates/gpui",
            check=True,
        )

    if host is None:
        host = host_source / "target/release/nsh-gpui-host"
    host = host.resolve(strict=True)
    validate_host(host)

    if build_rust_server:
        if not (RUST_SERVER_WORKSPACE / "Cargo.toml").is_file():
            raise FileNotFoundError(f"Rust server workspace not found at {RUST_SERVER_WORKSPACE}")
        subprocess.run(["cargo", "build", "--release", "--bin", "t3code"], cwd=RUST_SERVER_WORKSPACE, check=True)
        rust_server = RELEASE_RUST_SERVER
    if rust_server is not None:
        rust_server = rust_server.resolve(strict=True)

    nsh = shutil.which("nsh")
    if not nsh:
        raise RuntimeError("nsh is not available on PATH")

    # Build UI bundle
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".r3-rebuild-", dir=output.parent) as temporary:
        temporary = Path(temporary)
        stage, ui = temporary / "theme-stage", temporary / "ui"
        stage.mkdir(parents=True)
        ui.mkdir(parents=True)
        python_runtime = None
        python_metadata = None
        if python_archive is not None:
            python_metadata = json.loads((ROOT / "python-runtime.json").read_text())
            # This is the Linux build; validate against the nested linux.x86_64
            # digest, not the flat darwin archiveSha256 the mac orchestrator uses.
            python_metadata["platform"] = "linux"
            python_metadata["target"] = "x86_64"
            python_runtime = stage_python_runtime.stage_runtime(
                python_archive.resolve(strict=True), temporary / "python-stage", python_metadata
            )

        # Theme handling
        request = select_build_theme(theme_request, default_theme=default_theme)
        request = build_theme.normalize_request(request)

        try:
            sources = build_theme.Sources()
        except Exception as e:
            raise RuntimeError(
                f"T3code reference checkout not found at ROOT.parent/T3code; "
                f"pass --default-theme or supply the checkout"
            ) from e
        meta = build_theme.stage_theme_build(ROOT / "t3ui" / "App.tsx", stage, request, sources)
        try:
            identity = build_identity.build_identity(host=host, host_source=host_source)
        except (FileNotFoundError, subprocess.CalledProcessError) as e:
            raise RuntimeError(
                f"T3code reference checkout not found at {ROOT.parent / 'T3code'}; "
                f"clone the reference checkout or pass --default-theme"
            ) from e
        if host_source_digest is not None:
            identity.update({"hostSourceTreeSha256": host_source_digest, "hostBuiltFromSource": build_host})
        if source_digests:
            identity.update(source_digests)
        if python_metadata:
            # Record the same digest the archive was validated against (the nested
            # linux.x86_64 digest), not the flat darwin archiveSha256.
            identity.update({
                "pythonVersion": python_metadata["version"],
                "pythonArchiveSha256": stage_python_runtime._resolve_archive_sha256(python_metadata),
            })

        build_identity.write_identity(stage / "buildIdentity.ts", identity)
        (stage / "build-identity.json").write_text(json.dumps(identity))

        print(f"Building UI with light={meta['light']} dark={meta['dark']} contrast={meta['contrast']}", flush=True)
        subprocess.run(
            [nsh, "build", str(stage / "App.tsx"), "--release", "--out", str(ui)],
            cwd=ROOT,
            check=True,
        )

        # Compile the Linux launcher into the staging area (no -DR3_BUNDLE_ROOT).
        launcher_dir = temporary / "launcher-stage"
        launcher_dir.mkdir()
        subprocess.run(
            ["clang", "-O2", "-Wall", "-Wextra", "-Werror",
             str(ROOT / "tools/r3_linux_launcher.c"), "-o", str(launcher_dir / "R3Code")],
            check=True,
        )

        # Stage the flat AppDir for Linux.

        appdir = temporary / "AppDir"
        stage_appdir(
            ui=ui, host=host, launcher=launcher_dir / "R3Code", rust_server=rust_server,
            python_runtime=python_runtime, theme_meta=stage / "theme-built.json", identity=identity,
            icon=Path(ROOT) / "assets" / "r3-icon.icns", dst=appdir,
            version=(ROOT / "R3_VERSION").read_text().strip(), platform="linux",
        )

        # Re-check the checkout fingerprints before the destination is written.
        if source_digests:
            stage_r3_source.verify_candidate_sources(identity, ROOT, host_source)
        elif host_source_digest is not None and stage_r3_source.source_tree_digest(host_source) != host_source_digest:
            raise RuntimeError("Patched NSH host sources changed during the build")

        # The destination is created only after build and source checks pass.
        try:
            appimagetool = _download_appimagetool()
        except RuntimeError as e:
            raise RuntimeError(
                f"appimagetool {APPIMAGE_TOOL_VERSION} not available; "
                f"download from {APPIMAGE_TOOL_URL}"
            ) from e
        pack_appdir(appdir, output, appimagetool)
        print(f"Prepared {output}")


def validate_host(host: Path) -> None:
    """Check the host recognizes R3's startup options by running it.

    Byte-searching the binary is unreliable: the optimizer splits flag
    literals into 8-byte immediate compares, so a fully capable host can
    lack the contiguous `--window-title` string. Instead run it with the
    flags and a bogus bundle: a capable host parses the flags (no
    "unknown argument" warning) and fails fast on the missing bundle.
    """
    result = subprocess.run(
        [str(host), "--window-title", "R3 Code", "--wait-for-ui", "--bundle", "/nonexistent.nshc"],
        capture_output=True,
        text=True,
        timeout=30,
    )
    warned = "unknown argument" in result.stderr
    if result.returncode == 0 or warned:
        raise RuntimeError(
            "The selected host lacks R3's startup options; rebuild the release host before packaging"
        )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--theme-request", type=Path, default=Path.home() / ".t3codegpui/bootstrap/theme-last.json")
    parser.add_argument("--host", type=Path, help="Path to the GPUI host executable")
    parser.add_argument("--host-source", type=Path, help="Use a separate Git checkout of the already-patched NSH source")
    parser.add_argument("--host-source-sha256", help="Require this NSH source-tree fingerprint before building")
    parser.add_argument("--skip-host-build", action="store_true", help="Reuse the specified release host")
    parser.add_argument("--default-theme", action="store_true", help="Use product defaults instead of the current user's saved theme")
    parser.add_argument("--capture-source", action="store_true", help="Record and verify checkout fingerprints across the build")
    parser.add_argument("--python-archive", type=Path, help="Pinned standalone Python archive for the theme helper")
    rust = parser.add_mutually_exclusive_group()
    rust.add_argument("--rust-server", type=Path, help="Compiled R3 Rust server binary (t3code) to bundle")
    rust.add_argument("--no-rust-server", action="store_true", help="Omit the bundled R3 Rust server")
    args = parser.parse_args()
    prepare_appimage(
        output=args.output,
        theme_request=args.theme_request,
        host=args.host,
        build_host=not args.skip_host_build,
        host_source=args.host_source,
        host_source_sha256=args.host_source_sha256,
        rust_server=args.rust_server,
        build_rust_server=not args.no_rust_server,
        python_archive=args.python_archive,
        default_theme=args.default_theme,
        capture_source=args.capture_source,
    )


if __name__ == "__main__":
    main()
