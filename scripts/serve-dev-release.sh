#!/usr/bin/env bash
# Serve artifacts/dev over loopback for a test machine.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${1:-${SHE_DEV_RELEASE_PORT:-9099}}"
DIR="${SHE_DEV_RELEASE_DIR:-$ROOT/artifacts/dev}"
if [[ ! -d "$DIR" ]]; then
  echo "dev release directory not found: $DIR" >&2
  exit 1
fi
echo "serving $DIR at http://127.0.0.1:$PORT/"
echo "App Shell manifest: http://127.0.0.1:$PORT/companion/companion-release-manifest.json"
echo "Core manifest:      http://127.0.0.1:$PORT/core/core-release-manifest.json"
exec python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$DIR"
