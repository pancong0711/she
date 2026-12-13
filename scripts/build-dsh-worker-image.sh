#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE="${SHE_DSH_WORKER_IMAGE:-she-dsh-acp-worker:0.1.0}"
DSH_VERSION="${DSH_VERSION:-0.2.2-rc.5}"
BASE_IMAGE="${SHE_DSH_BASE_IMAGE:-node:24-bookworm}"
NPM_REGISTRY="${SHE_DSH_NPM_REGISTRY:-https://registry.npmmirror.com}"

cd "$ROOT"
node scripts/build-runtime-worker-image.mjs \
  --agent-id dsh-acp \
  --version "$DSH_VERSION" \
  --base-image "$BASE_IMAGE" \
  --tag "$IMAGE" \
  --npm-registry "$NPM_REGISTRY" \
  "$@"
