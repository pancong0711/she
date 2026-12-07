#!/usr/bin/env bash
# Build the stable companion distribution bundle.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${1:-${OUT_DIR:-$ROOT/artifacts/companion}}"
VERSION="$(node -e "process.stdout.write(require('$ROOT/apps/companion/package.json').version)")"
RELEASE_TAG="${SHE_COMPANION_RELEASE_TAG:-v${VERSION}-companion.1}"
RELEASE_CHANNEL="${SHE_RELEASE_CHANNEL:-stable}"
CHANNEL_BASE="${SHE_CHANNEL_BASE:-https://pancong0711.github.io/she}"
STAGE="$OUT_DIR/she-companion-$VERSION"
ARCHIVE="$OUT_DIR/she-companion-$VERSION.tar.gz"

cd "$ROOT"
pnpm pwa:build
pnpm --filter @she/feishu-gateway build
rm -rf "$STAGE" "$ARCHIVE"
mkdir -p "$STAGE/apps/companion" "$STAGE/apps/pwa" "$STAGE/apps/feishu-gateway" "$STAGE/scripts" "$STAGE/bin"

# Copy every companion runtime module. The previous explicit allowlist silently
# omitted apps/companion/credentials.mjs, producing 0.7.47 bundles that crashed
# on startup and were rolled back by the stable supervisor.
cp apps/companion/*.mjs apps/companion/package.json "$STAGE/apps/companion/"
cp apps/feishu-gateway/dist/main.cjs "$STAGE/apps/feishu-gateway/main.cjs"
cp -a apps/pwa/dist "$STAGE/apps/pwa/dist"
# Never embed the dev channel's archives/manifests inside the companion
# bundle. Vite copies public/dev into dist/dev; including that directory would
# make each dev bundle recursively contain the previous release asset.
rm -rf "$STAGE/apps/pwa/dist/dev"
cp scripts/bootstrap-user.sh scripts/bootstrap-user.ps1 scripts/install-core-bundle.sh "$STAGE/scripts/"
cp scripts/install-companion.sh scripts/install-companion.ps1 "$STAGE/scripts/"
cp LICENSE README.md "$STAGE/"
bash scripts/build-launcher-asset.sh "$OUT_DIR/she-launcher.mjs"
cp "$OUT_DIR/she-launcher.mjs" "$STAGE/bin/she-launcher.mjs"
chmod 0755 "$STAGE/bin/she-launcher.mjs"
printf '%s\n' "$VERSION" > "$STAGE/VERSION"
node scripts/verify-companion-bundle.mjs "$STAGE" --expected-version "$VERSION"
cat > "$STAGE/bin/she-companion" <<'LAUNCHER'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec node "$ROOT/apps/companion/server.mjs" "$@"
LAUNCHER
chmod 0755 "$STAGE/bin/she-companion"

tar -czf "$ARCHIVE" -C "$OUT_DIR" "she-companion-$VERSION"
node scripts/companion-release-manifest.mjs --root "$ROOT" --bundle "$ARCHIVE" --launcher "$OUT_DIR/she-launcher.mjs" --release-tag "$RELEASE_TAG" --channel-base "$CHANNEL_BASE" --out "$OUT_DIR/companion-release-manifest.json"
# Stable channel pointer. Pages serves this manifest plus fallback copies of
# the bundle and launcher, so a blocked GitHub release host cannot break first
# install or updates. PWA was built before these files were generated, so copy
# them into both the public source tree and every already-built dist.
if [ "$RELEASE_CHANNEL" = "dev" ]; then
  mkdir -p "$ROOT/apps/pwa/public/dev" "$ROOT/apps/pwa/dist/dev"
  cp "$OUT_DIR/companion-release-manifest.json" "$ROOT/apps/pwa/public/dev/companion-release-manifest.json"
  cp "$ARCHIVE" "$ROOT/apps/pwa/public/dev/$(basename "$ARCHIVE")"
  cp "$OUT_DIR/she-launcher.mjs" "$ROOT/apps/pwa/public/dev/she-launcher.mjs"
  cp "$OUT_DIR/companion-release-manifest.json" "$ROOT/apps/pwa/dist/dev/companion-release-manifest.json"
  cp "$ARCHIVE" "$ROOT/apps/pwa/dist/dev/$(basename "$ARCHIVE")"
  cp "$OUT_DIR/she-launcher.mjs" "$ROOT/apps/pwa/dist/dev/she-launcher.mjs"
else
  cp "$OUT_DIR/companion-release-manifest.json" "$ROOT/apps/pwa/public/companion-release-manifest.json"
  cp "$ARCHIVE" "$ROOT/apps/pwa/public/$(basename "$ARCHIVE")"
  cp "$OUT_DIR/companion-release-manifest.json" "$ROOT/apps/pwa/dist/companion-release-manifest.json"
  cp "$ARCHIVE" "$ROOT/apps/pwa/dist/$(basename "$ARCHIVE")"
  cp "$OUT_DIR/companion-release-manifest.json" "$STAGE/apps/pwa/dist/companion-release-manifest.json"
  cp "$ARCHIVE" "$STAGE/apps/pwa/dist/$(basename "$ARCHIVE")"
fi
echo
echo "Built companion bundle:"
ls -lh "$ARCHIVE" "$OUT_DIR/she-launcher.mjs"
sha256sum "$ARCHIVE" "$OUT_DIR/she-launcher.mjs"
