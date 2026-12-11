#!/usr/bin/env bash
# Build dev-channel companion and core bundles with release metadata.
#
# Output (default artifacts/dev):
#   core/core-release-manifest.json
#   core/she-core-<version>.tar.gz
#   companion/companion-release-manifest.json
#   companion/she-companion-<version>.tar.gz
#   companion/she-launcher.mjs
#
# The generated manifests carry channel=dev, a monotonically supplied build id
# and the current Git commit. They are intended for test machines only.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${1:-${OUT_DIR:-$ROOT/artifacts/dev}}"
CHANNEL="${SHE_DEV_CHANNEL:-dev}"
BUILD_ID="${SHE_BUILD_ID:-$(date +%Y%m%d%H%M%S)}"
COMMIT="${SHE_COMMIT:-$(git -C "$ROOT" rev-parse HEAD)}"
RELEASE_TAG="${SHE_DEV_RELEASE_TAG:-dev}"
RELEASE_BASE="${SHE_DEV_RELEASE_BASE:-https://github.com/pancong0711/she/releases/download/${RELEASE_TAG}}"
CHANNEL_BASE="${SHE_DEV_CHANNEL_BASE:-https://pancong0711.github.io/she/dev}"

if [[ "$CHANNEL" != "dev" && "$CHANNEL" != "preview" ]]; then
  echo "SHE_DEV_CHANNEL must be dev or preview" >&2
  exit 1
fi
if ! [[ "$BUILD_ID" =~ ^[0-9]+$ ]]; then
  echo "SHE_BUILD_ID must be an integer" >&2
  exit 1
fi

node "$ROOT/scripts/check-version-consistency.mjs"
COMPANION_VERSION="$(node -e "process.stdout.write(require('$ROOT/apps/companion/package.json').version)")"
CORE_VERSION="$(node -e "process.stdout.write(require('$ROOT/apps/control-plane/package.json').version)")"
mkdir -p "$OUT_DIR/core" "$OUT_DIR/companion"

echo "building core $CORE_VERSION (channel=$CHANNEL buildId=$BUILD_ID commit=$COMMIT)"
bash "$ROOT/scripts/build-core-bundle.sh" "$OUT_DIR/core"
CORE_BUNDLE="$OUT_DIR/core/she-core-$CORE_VERSION.tar.gz"
node "$ROOT/scripts/release-manifest.mjs" \
  --root "$ROOT" \
  --bundle "$CORE_BUNDLE" \
  --out "$OUT_DIR/core/core-release-manifest.json" \
  --channel "$CHANNEL" \
  --build-id "$BUILD_ID" \
  --commit "$COMMIT" \
  --release-tag "$RELEASE_TAG" \
  --release-base "$RELEASE_BASE" \
  --channel-base "$CHANNEL_BASE"

# build-companion-bundle.sh intentionally writes the stable Pages pointer. Keep
# that tracked pointer untouched while producing the dev-only artifacts.
STABLE_MANIFEST_BACKUP="$(mktemp)"
cp "$ROOT/apps/pwa/public/companion-release-manifest.json" "$STABLE_MANIFEST_BACKUP"
restore_stable_manifest() {
  if [[ -f "$STABLE_MANIFEST_BACKUP" ]]; then
    cp "$STABLE_MANIFEST_BACKUP" "$ROOT/apps/pwa/public/companion-release-manifest.json"
    rm -f "$STABLE_MANIFEST_BACKUP"
  fi
}
trap restore_stable_manifest EXIT

echo "building companion $COMPANION_VERSION (channel=$CHANNEL buildId=$BUILD_ID commit=$COMMIT)"
bash "$ROOT/scripts/build-companion-bundle.sh" "$OUT_DIR/companion"
COMPANION_BUNDLE="$OUT_DIR/companion/she-companion-$COMPANION_VERSION.tar.gz"
COMPANION_LAUNCHER="$OUT_DIR/companion/she-launcher.mjs"
node "$ROOT/scripts/companion-release-manifest.mjs" \
  --root "$ROOT" \
  --bundle "$COMPANION_BUNDLE" \
  --launcher "$COMPANION_LAUNCHER" \
  --out "$OUT_DIR/companion/companion-release-manifest.json" \
  --channel "$CHANNEL" \
  --build-id "$BUILD_ID" \
  --commit "$COMMIT" \
  --release-tag "$RELEASE_TAG" \
  --release-base "$RELEASE_BASE" \
  --channel-base "$CHANNEL_BASE"

# Stage the dev channel for Pages/local distribution. Bundles are intentionally
# kept in the dev directory so test machines never depend on stable assets.
DEV_PUBLIC="$ROOT/apps/pwa/public/dev"
mkdir -p "$DEV_PUBLIC"
cp "$OUT_DIR/core/core-release-manifest.json" "$DEV_PUBLIC/core-release-manifest.json"
cp "$OUT_DIR/companion/companion-release-manifest.json" "$DEV_PUBLIC/companion-release-manifest.json"
# Do not copy bundles into apps/pwa/public/dev: Vite would embed them into the
# PWA dist and every later companion bundle, causing recursive bundle growth.
# Pages workflow downloads immutable bundles from the fixed dev Release.
rm -f "$DEV_PUBLIC"/she-companion-*.tar.gz "$DEV_PUBLIC"/she-core-*.tar.gz "$DEV_PUBLIC"/she-launcher.mjs
# Rebuild PWA once so the new dev channel manifests are included in dist for
# local companion hosting. This does not alter the stable manifest backup.
pnpm --filter @she/pwa build

# Fail closed on accidental real credentials or developer-local absolute paths in
# tracked release sources and generated bundle directories.
node "$ROOT/scripts/check-release-hygiene.mjs" --root "$ROOT" --tracked \
  "$OUT_DIR/core/she-core-$CORE_VERSION" \
  "$OUT_DIR/companion/she-companion-$COMPANION_VERSION" \
  "$DEV_PUBLIC"


echo
echo "Dev channel artifacts:"
ls -lh "$OUT_DIR/core" "$OUT_DIR/companion" "$DEV_PUBLIC" | sed -n '1,120p'
echo
echo "Manifests:"
printf '  core:      %s\n' "$OUT_DIR/core/core-release-manifest.json"
printf '  companion: %s\n' "$OUT_DIR/companion/companion-release-manifest.json"
echo
echo "Publish these files under: $CHANNEL_BASE"
