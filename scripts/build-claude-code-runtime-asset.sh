#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${SHE_CLAUDE_CODE_SIDECAR_ASSET:-$ROOT/apps/companion/runtime-assets/claude-code-sidecar.mjs}"
mkdir -p "$(dirname "$OUT")"

cd "$ROOT"
./node_modules/.bin/esbuild packages/adapters/agent-claude-code/src/bin.ts \
  --bundle \
  --platform=node \
  --format=esm \
  --target=node22 \
  --outfile="$OUT" >/dev/null

printf '%s\n' "$OUT"
