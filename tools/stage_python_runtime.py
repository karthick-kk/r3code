"""Verify and safely extract the pinned standalone Python runtime."""
from __future__ import annotations

import hashlib
from pathlib import Path, PurePosixPath
import tarfile


def _resolve_archive_sha256(metadata: dict) -> str:
    """Return the sha256 to use, resolving platform/target if given.

    - If metadata has 'platform'/'target' keys, look up the nested sha256.
    - Otherwise fall back to the flat 'archiveSha256' (darwin-compatible).
    - Raises ValueError if platform/target are specified but unresolvable.
    """
    platform = metadata.get("platform")
    target = metadata.get("target")
    if platform is not None or target is not None:
        # Platform-specific lookup was requested — must have a nested entry.
        if platform is None or target is None:
            raise ValueError(
                "Python runtime metadata has platform/target keys but they are incomplete"
            )
        # Nested: {"linux": {"x86_64": "..."}, ...}
        platform_entry = metadata.get(platform)
        if platform_entry is None:
            raise ValueError(
                f"Python runtime metadata has no entry for platform '{platform}'"
            )
        sha = platform_entry.get(target)
        if sha is None:
            raise ValueError(
                f"Python runtime metadata has no '{target}' archive for platform '{platform}'"
            )
        return sha
    # No platform/target: use the flat darwin-compatible field.
    sha = metadata.get("archiveSha256")
    if sha is None:
        raise ValueError("Python runtime metadata missing archiveSha256")
    return sha


def stage_runtime(archive: Path, destination: Path, metadata: dict) -> Path:
    sha256 = _resolve_archive_sha256(metadata)
    digest = hashlib.sha256()
    with archive.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    if digest.hexdigest() != sha256:
        raise ValueError("Python runtime archive does not match the pinned checksum")
    with archive.open("rb") as source:
        if source.read(2) != b"\x1f\x8b":
            raise ValueError("Python runtime archive is not a gzip file")
    destination.mkdir(parents=True, exist_ok=False)
    with tarfile.open(archive, "r:gz") as tar:
        members = tar.getmembers()
        seen = set()
        links = set()
        for member in members:
            path = PurePosixPath(member.name)
            if path.is_absolute() or not path.parts or path.parts[0] != "python" or ".." in path.parts or member.name in seen:
                raise ValueError("Python runtime archive contains an unsafe path")
            seen.add(member.name)
            if member.issym():
                target = PurePosixPath(member.linkname)
                if target.is_absolute() or not target.parts:
                    raise ValueError("Python runtime archive contains an unsafe link")
                # Resolve the relative link against its own directory and
                # reject only links that escape the python/ root. Relative ..
                # that stays inside the tree (the python3 -> python3.11 bin
                # links, and the ../x/y entries terminfo uses) is safe.
                stack = list(path.parent.parts)
                for part in target.parts:
                    if part == "..":
                        if len(stack) <= 1:
                            raise ValueError("Python runtime archive contains an unsafe link")
                        stack.pop()
                    else:
                        stack.append(part)
                if stack[0] != "python":
                    raise ValueError("Python runtime archive contains an unsafe link")
                links.add(path)
            elif not (member.isfile() or member.isdir()):
                raise ValueError("Python runtime archive contains an unsupported entry")
        if any(link in path.parents for member in members for path in [PurePosixPath(member.name)] for link in links):
            raise ValueError("Python runtime archive contains a symlink directory")
        tar.extractall(destination)
    runtime = destination / "python"
    if not (runtime / "bin/python3.11").is_file() or not (runtime / "lib/python3.11/LICENSE.txt").is_file():
        raise ValueError("Python runtime archive is missing its executable or license")
    return runtime
