#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE="${SHE_QWEN_CODE0_WORKER_IMAGE:-she-qwen-code0-worker:0.1.0}"
QWEN_VERSION="${QWEN_CODE_VERSION:-0.29.5}"
BASE_IMAGE="${SHE_QWEN_CODE0_BASE_IMAGE:-node:24-bookworm}"
NPM_REGISTRY="${SHE_QWEN_NPM_REGISTRY:-https://registry.npmmirror.com}"

cd "$ROOT"
node scripts/build-runtime-worker-image.mjs \
  --agent-id qwen-code-0 \
  --version "$QWEN_VERSION" \
  --base-image "$BASE_IMAGE" \
  --tag "$IMAGE" \
  --npm-registry "$NPM_REGISTRY" \
  "$@"
