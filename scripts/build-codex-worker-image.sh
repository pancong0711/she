#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE="${SHE_CODEX_WORKER_IMAGE:-she-codex-acp-worker:0.1.0}"
CODEX_ACP_VERSION="${CODEX_ACP_VERSION:-2.16.1}"
BASE_IMAGE="${SHE_CODEX_BASE_IMAGE:-node:24-bookworm}"
NPM_REGISTRY="${SHE_CODEX_NPM_REGISTRY:-https://registry.npmmirror.com}"

cd "$ROOT"
node scripts/build-runtime-worker-image.mjs \
  --agent-id codex-acp \
  --version "$CODEX_ACP_VERSION" \
  --base-image "$BASE_IMAGE" \
  --tag "$IMAGE" \
  --npm-registry "$NPM_REGISTRY" \
  "$@"
