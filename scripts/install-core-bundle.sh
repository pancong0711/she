#!/usr/bin/env bash
# Install a SHE core bundle into a user-level versioned directory.
# Does not start/stop processes; process switching belongs to companion updates.
#
# Usage:
#   bash scripts/install-core-bundle.sh <bundle.tar.gz> [--sha256 <hash>] [--core-root <dir>] [--force]
set -euo pipefail

ARCHIVE=""
EXPECTED_SHA=""
SHE_HOME="${SHE_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/she}"
CORE_ROOT="${SHE_CORE_ROOT:-$SHE_HOME/core}"
FORCE=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --sha256) EXPECTED_SHA="${2:-}"; shift 2 ;;
    --core-root) CORE_ROOT="${2:-}"; shift 2 ;;
    --force) FORCE=1; shift ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) ARCHIVE="$1"; shift ;;
  esac
done

if [ -z "$ARCHIVE" ]; then echo "usage: $0 <bundle.tar.gz> [--sha256 <hash>] [--core-root <dir>] [--force]" >&2; exit 2; fi
if [ ! -f "$ARCHIVE" ]; then echo "bundle not found: $ARCHIVE" >&2; exit 1; fi
if [ "$(id -u)" = "0" ]; then echo "✗ must not run as root" >&2; exit 1; fi
if [ -n "$EXPECTED_SHA" ]; then
  ACTUAL_SHA="$(sha256sum "$ARCHIVE" | awk '{print $1}')"
  if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then echo "✗ SHA-256 mismatch" >&2; exit 1; fi
fi

TMP="$(mktemp -d "${TMPDIR:-/tmp}/she-core-install.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
tar -xzf "$ARCHIVE" -C "$TMP"
BUNDLE_DIR="$(find "$TMP" -mindepth 1 -maxdepth 1 -type d -name 'she-core-*' | head -n1)"
if [ -z "$BUNDLE_DIR" ] || [ ! -f "$BUNDLE_DIR/VERSION" ]; then
  echo "✗ invalid core bundle: VERSION missing" >&2; exit 1
fi
VERSION="$(tr -d '[:space:]' < "$BUNDLE_DIR/VERSION")"
if ! [[ "$VERSION" =~ ^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$ ]]; then
  echo "✗ invalid core bundle version: $VERSION" >&2
  exit 1
fi
DEST="$CORE_ROOT/versions/$VERSION"
mkdir -p "$CORE_ROOT/versions" "$CORE_ROOT/staging"
if [ -e "$DEST" ] && [ "$FORCE" -ne 1 ]; then
  echo "✗ version already installed: $DEST (use --force to replace)" >&2; exit 1
fi

if [ -L "$CORE_ROOT/current" ]; then
  OLD_TARGET="$(readlink "$CORE_ROOT/current")"
  ln -sfn "$OLD_TARGET" "$CORE_ROOT/previous"
fi
rm -rf "$DEST"
mv "$BUNDLE_DIR" "$DEST"
ln -sfn "versions/$VERSION" "$CORE_ROOT/current"
NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
ARCHIVE_NAME="$(basename "$ARCHIVE")"
ARCHIVE_NAME="${ARCHIVE_NAME//\\/_}"
ARCHIVE_NAME="${ARCHIVE_NAME//\"/_}"
# Use printf arguments (not an unquoted heredoc) so metadata can never be
# interpreted as shell expansions or corrupt the JSON state file.
printf '{\n  "schema": 1,\n  "current": "%s",\n  "installedAt": "%s",\n  "sourceArchive": "%s"\n}\n' \
  "$VERSION" "$NOW" "$ARCHIVE_NAME" > "$CORE_ROOT/state.json"

# Keep the current and immediately previous versions only. Staging archives
# are cleaned by the caller after a successful/failed update.
PREVIOUS_TARGET="$(readlink "$CORE_ROOT/previous" 2>/dev/null || true)"
for version_dir in "$CORE_ROOT/versions"/*; do
  [ -d "$version_dir" ] || continue
  name="$(basename "$version_dir")"
  if [ "$name" = "$VERSION" ] || [ "versions/$name" = "$PREVIOUS_TARGET" ]; then
    continue
  fi
  rm -rf "$version_dir"
done

echo "✓ installed SHE core $VERSION"
echo "  current: $CORE_ROOT/current -> versions/$VERSION"
echo "  entrypoint: $CORE_ROOT/current/run-core.sh"
