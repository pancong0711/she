#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

BASE_IMAGE="${SHE_MODEL_PROXY_BASE_IMAGE:-she-sandbox-node:24.04}"
OUTPUT_IMAGE="${SHE_MODEL_PROXY_SIDECAR_IMAGE:-she-model-proxy-sidecar:0.1.0}"

if ! command -v docker >/dev/null 2>&1; then
  echo "docker is required" >&2
  exit 1
fi

printf 'Building %s from %s\n' "$OUTPUT_IMAGE" "$BASE_IMAGE"
docker build \
  --build-arg "SHE_MODEL_PROXY_BASE_IMAGE=$BASE_IMAGE" \
  -f apps/broker/sidecar/Dockerfile \
  -t "$OUTPUT_IMAGE" \
  .
printf 'Built %s\n' "$OUTPUT_IMAGE"
