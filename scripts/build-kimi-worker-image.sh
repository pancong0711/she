#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE="${SHE_KIMI_WORKER_IMAGE:-she-kimi-acp-worker:0.1.0}"
KIMI_VERSION="${KIMI_CODE_VERSION:-2.10.1}"
BASE_IMAGE="${SHE_KIMI_BASE_IMAGE:-node:24-bookworm}"
NPM_REGISTRY="${SHE_KIMI_NPM_REGISTRY:-https://registry.npmmirror.com}"

cd "$ROOT"
node scripts/build-runtime-worker-image.mjs \
  --agent-id kimi-acp-no-subagent \
  --version "$KIMI_VERSION" \
  --base-image "$BASE_IMAGE" \
  --tag "$IMAGE" \
  --npm-registry "$NPM_REGISTRY" \
  "$@"
