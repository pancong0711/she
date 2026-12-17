#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${SHE_MCODE_ACP_SIDECAR_ASSET:-$ROOT/apps/companion/runtime-assets/mcode-acp-sidecar.mjs}"
mkdir -p "$(dirname "$OUT")"

cd "$ROOT"
./node_modules/.bin/esbuild packages/adapters/agent-mcode/src/bin.ts \
  --bundle \
  --platform=node \
  --format=esm \
  --target=node22 \
  --banner:js='import { createRequire as __sheCreateRequire } from "node:module"; const require = __sheCreateRequire(import.meta.url);' \
  --outfile="$OUT" >/dev/null

printf '%s\n' "$OUT"
