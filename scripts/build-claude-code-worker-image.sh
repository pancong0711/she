#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE="${SHE_CLAUDE_CODE_WORKER_IMAGE:-she-claude-code-acp-worker:0.1.0}"
CLAUDE_CODE_ACP_VERSION="${CLAUDE_CODE_ACP_VERSION:-0.118.1}"
BASE_IMAGE="${SHE_CLAUDE_CODE_BASE_IMAGE:-node:24-bookworm}"
NPM_REGISTRY="${SHE_CLAUDE_CODE_NPM_REGISTRY:-https://registry.npmmirror.com}"

cd "$ROOT"
node scripts/build-runtime-worker-image.mjs \
  --agent-id claude-code-acp \
  --version "$CLAUDE_CODE_ACP_VERSION" \
  --base-image "$BASE_IMAGE" \
  --tag "$IMAGE" \
  --npm-registry "$NPM_REGISTRY" \
  "$@"
