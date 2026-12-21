#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${SHE_DSH_ACP_SIDECAR_ASSET:-$ROOT/apps/companion/runtime-assets/dsh-acp-sidecar.mjs}"
mkdir -p "$(dirname "$OUT")"

cd "$ROOT"
./node_modules/.bin/esbuild packages/adapters/agent-dsh/src/bin.ts \
  --bundle \
  --platform=node \
  --format=esm \
  --target=node22 \
  --outfile="$OUT" >/dev/null

# The reviewed acp-minimal overlay ships next to the sidecar in the worker
# image; the adapter package keeps the single canonical copy.
OVERLAY_OUT="$(dirname "$OUT")/acp-minimal.cordis.patch.yml"
cp "$ROOT/packages/adapters/agent-dsh/dsh-profile/acp-minimal.cordis.patch.yml" "$OVERLAY_OUT"

# The outbox writable-root overlay applies to standard and minimal ACP sessions
# alike, so every dsh worker image ships it next to the sidecar.
OUTBOX_OVERLAY_OUT="$(dirname "$OUT")/acp-outbox.cordis.patch.yml"
cp "$ROOT/packages/adapters/agent-dsh/dsh-profile/acp-outbox.cordis.patch.yml" "$OUTBOX_OVERLAY_OUT"

printf '%s\n' "$OUT"
