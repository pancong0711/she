#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE="${SHE_MCODE_NO_SUBAGENT_WORKER_IMAGE:-she-mcode-acp-no-subagent-worker:0.1.0}"
MCODE_VERSION="${MCODE_VERSION:-0.8.8}"
BASE_IMAGE="${SHE_MCODE_BASE_IMAGE:-node:24-bookworm}"
NPM_REGISTRY="${SHE_MCODE_NPM_REGISTRY:-https://registry.npmmirror.com}"

cd "$ROOT"
node scripts/build-runtime-worker-image.mjs \
  --agent-id mcode-acp-no-subagent \
  --version "$MCODE_VERSION" \
  --base-image "$BASE_IMAGE" \
  --tag "$IMAGE" \
  --npm-registry "$NPM_REGISTRY" \
  "$@"
