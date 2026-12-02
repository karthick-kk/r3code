#!/usr/bin/env bash
# Tag the current commit from R3_VERSION and publish a GitHub Release with the
# Linux AppImage. AppImage only for this initial release.
#
# Usage: scripts/create-release.sh [--repo owner/name]
set -euo pipefail

RELEASE_REPO="karthick-kk/r3code"
if [ "${1:-}" = "--repo" ] && [ -n "${2:-}" ]; then
  RELEASE_REPO="$2"
fi

if [ -n "$(git status --porcelain)" ]; then
  echo "Commit the release source first: the worktree is not clean." >&2
  exit 1
fi

VERSION=$(tr -d '[:space:]' < R3_VERSION)
if [ -z "$VERSION" ]; then
  echo "Could not read R3_VERSION." >&2
  exit 1
fi
TAG="v${VERSION}"
echo "Releasing ${TAG} to ${RELEASE_REPO}"

# Build the AppImage through act (same steps as the release workflow).
bash scripts/release-linux-act.sh
APPIMAGE="builds/R3Code-x86_64.AppImage"
if [ ! -f "$APPIMAGE" ]; then
  echo "AppImage not built at ${APPIMAGE}." >&2
  exit 1
fi

# Tag the release commit (the version the updater compares against) and push the
# branch and tag to the fork, not to whatever "origin" happens to point at.
git tag -a "$TAG" -m "R3 Code ${VERSION}"
git push "git@github.com:${RELEASE_REPO}.git" "HEAD" "$TAG"

gh release create "$TAG" \
  --repo "$RELEASE_REPO" \
  --title "R3 Code ${TAG}" \
  --notes "Linux AppImage for R3 Code ${VERSION}." \
  --generate-notes \
  "$APPIMAGE"

echo "Released ${TAG}: https://github.com/${RELEASE_REPO}/releases/tag/${TAG}"
