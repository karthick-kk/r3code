#!/usr/bin/env bash
# Build the Linux AppImage locally with act, the way the release workflow does.
# Copies the resulting AppImage into ./builds for the release script.
set -euo pipefail

WORKFLOW=".github/workflows/release.yml"
BUILDS_DIR="./builds"
mkdir -p "$BUILDS_DIR"

LOG_FILE="${BUILDS_DIR}/build-linux-$(date +%Y%m%d_%H%M%S).log"
echo "Saving build log to: ${LOG_FILE}"

# --reuse keeps the runner container between runs; --bind mounts the worktree
# so build outputs land back here. act has no built-in ubuntu-24.04 image, so
# map it explicitly (GitHub-hosted runners need no such flag). The workflow
# runs on workflow_dispatch when no tag is pushed, so the release step is
# skipped locally (as intended).
set +e
act workflow_dispatch \
  --reuse \
  -W "$WORKFLOW" \
  -P ubuntu-24.04=catthehacker/ubuntu:full-24.04 \
  --container-architecture linux/amd64 \
  --bind \
  -v 2>&1 | tee "$LOG_FILE"
EXIT_CODE=${PIPESTATUS[0]}
set -e

if [ -f "build/R3Code-x86_64.AppImage" ]; then
  cp "build/R3Code-x86_64.AppImage" "${BUILDS_DIR}/R3Code-x86_64.AppImage"
  chmod +x "${BUILDS_DIR}/R3Code-x86_64.AppImage"
  echo "AppImage copied to ${BUILDS_DIR}/R3Code-x86_64.AppImage"
  ls -lh "${BUILDS_DIR}/R3Code-x86_64.AppImage"
else
  echo "AppImage not found (act exit ${EXIT_CODE}); see ${LOG_FILE}" >&2
  grep -A5 -iE "error|failed" "$LOG_FILE" | head -40 || true
  exit 1
fi
