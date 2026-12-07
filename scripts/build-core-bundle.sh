#!/usr/bin/env bash
# Build a self-contained SHE core bundle for she-companion.
#
# Usage:
#   bash scripts/build-core-bundle.sh [output-dir]
#
# Output:
#   <out>/she-core-<version>/          # unpacked bundle
#   <out>/she-core-<version>.tar.gz    # release bundle
#   <out>/release-manifest.json        # manifest with SHA-256
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${1:-${OUT_DIR:-$ROOT/artifacts/core}}"
VERSION="$(node -e "process.stdout.write(require('$ROOT/apps/control-plane/package.json').version)")"
RELEASE_TAG="${SHE_CORE_RELEASE_TAG:-v${VERSION}-core.1}"
RELEASE_CHANNEL="${SHE_RELEASE_CHANNEL:-stable}"
CHANNEL_BASE="${SHE_CHANNEL_BASE:-https://pancong0711.github.io/she}"
STAGE="$OUT_DIR/she-core-$VERSION"
ARCHIVE="$OUT_DIR/she-core-$VERSION.tar.gz"

cd "$ROOT"
pnpm build
rm -rf "$STAGE" "$ARCHIVE"
mkdir -p "$STAGE"

# esbuild's ESM output needs a real CommonJS require shim for bundled CJS
# dependencies (notably `yaml` used by the dsh profile merger).
ESBUILD_ESM_BANNER='import { createRequire as __sheCreateRequire } from "node:module"; const require = __sheCreateRequire(import.meta.url);'

pnpm exec esbuild apps/control-plane/src/main.ts \
  --bundle --platform=node --format=esm --target=node22 \
  --banner:js="$ESBUILD_ESM_BANNER" \
  --outfile="$STAGE/control-plane.mjs"

pnpm exec esbuild apps/broker/src/main.ts \
  --bundle --platform=node --format=esm --target=node22 \
  --banner:js="$ESBUILD_ESM_BANNER" \
  --outfile="$STAGE/broker.mjs"

cp run-core.mjs run-core.sh run-core.cmd LICENSE "$STAGE/"
mkdir -p "$STAGE/sidecar"
cp apps/broker/sidecar/Dockerfile apps/broker/sidecar/model-proxy-bridge.mjs "$STAGE/sidecar/"
cat > "$STAGE/build-model-proxy-sidecar.sh" <<'SCRIPT'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASE_IMAGE="${SHE_MODEL_PROXY_BASE_IMAGE:-she-sandbox-node:24.04}"
OUTPUT_IMAGE="${SHE_MODEL_PROXY_SIDECAR_IMAGE:-she-model-proxy-sidecar:0.2.0}"
CONTEXT="$(mktemp -d "${TMPDIR:-/tmp}/she-model-proxy-sidecar.XXXXXX")"
trap 'rm -rf "$CONTEXT"' EXIT
mkdir -p "$CONTEXT/apps/broker/sidecar"
cp "$ROOT/sidecar/model-proxy-bridge.mjs" "$CONTEXT/apps/broker/sidecar/model-proxy-bridge.mjs"
docker build --build-arg "SHE_MODEL_PROXY_BASE_IMAGE=$BASE_IMAGE"   -f "$ROOT/sidecar/Dockerfile" -t "$OUTPUT_IMAGE" "$CONTEXT"
printf 'Built %s\n' "$OUTPUT_IMAGE"
SCRIPT
chmod 0755 "$STAGE/build-model-proxy-sidecar.sh"
printf '%s\n' "$VERSION" > "$STAGE/VERSION"
node -e "const fs=require('fs'); const p=process.argv[1]; fs.writeFileSync(process.argv[2], JSON.stringify({schema:1,name:'she-core',version:process.argv[3],entrypoint:{posix:'run-core.sh',windows:'run-core.cmd'}},null,2)+'\n')" "$ROOT/apps/control-plane/package.json" "$STAGE/bundle.json" "$VERSION"
chmod 0755 "$STAGE/run-core.sh" "$STAGE/run-core.mjs"

tar -czf "$ARCHIVE" -C "$OUT_DIR" "she-core-$VERSION"
node scripts/release-manifest.mjs --root "$ROOT" --bundle "$ARCHIVE" --release-tag "$RELEASE_TAG" --channel-base "$CHANNEL_BASE" --out "$OUT_DIR/release-manifest.json"
if [ "$RELEASE_CHANNEL" = "dev" ]; then
  mkdir -p "$ROOT/apps/pwa/public/dev"
  cp "$OUT_DIR/release-manifest.json" "$ROOT/apps/pwa/public/dev/core-release-manifest.json"
  cp "$ARCHIVE" "$ROOT/apps/pwa/public/dev/$(basename "$ARCHIVE")"
fi
node scripts/smoke-core-bundle.mjs "$STAGE"

echo
echo "Built core bundle:"
ls -lh "$ARCHIVE" "$STAGE" | sed -n '1,80p'
echo
echo "SHA-256:"
sha256sum "$ARCHIVE"
