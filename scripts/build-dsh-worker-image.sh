#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE="${SHE_DSH_WORKER_IMAGE:-she-dsh-worker:0.1.0}"
DSH_VERSION="${DSH_VERSION:-0.2.2-rc.5}"
BASE_IMAGE="${SHE_DSH_BASE_IMAGE:-node:24-bookworm}"
NPM_REGISTRY="${SHE_DSH_NPM_REGISTRY:-https://registry.npmmirror.com}"
CONTEXT="$(mktemp -d -t she-dsh-worker.XXXXXX)"
trap 'rm -rf "$CONTEXT"' EXIT

cd "$ROOT"
pnpm --filter @she/agent-runtime build >/dev/null
pnpm --filter @she/agent-dsh build >/dev/null
mkdir -p "$CONTEXT/sidecar"
./node_modules/.bin/esbuild packages/adapters/agent-dsh/src/bin.ts \
  --bundle \
  --platform=node \
  --format=esm \
  --target=node22 \
  --outfile="$CONTEXT/sidecar/dsh-sidecar.mjs" >/dev/null

cat > "$CONTEXT/sidecar/she-dsh-start" <<'SCRIPT'
#!/bin/sh
set -eu
export HOME="${HOME:-/home/agent}"
export PATH="/home/agent/.local/bin:/usr/local/bin:/usr/bin:/bin"
exec node /opt/she/dsh/dsh-sidecar.mjs
SCRIPT
chmod 0755 "$CONTEXT/sidecar/she-dsh-start"

cat > "$CONTEXT/Dockerfile" <<DOCKERFILE
FROM ${BASE_IMAGE}

RUN npm install -g --registry ${NPM_REGISTRY} --no-fund --no-audit \\
      --allow-scripts=@deepseek-ai/dsh-subprocess-local,koffi,node-pty,protobufjs \\
      @deepseek-ai/dsh@${DSH_VERSION} \\
 && npm cache clean --force

COPY sidecar/dsh-sidecar.mjs /opt/she/dsh/dsh-sidecar.mjs
COPY sidecar/she-dsh-start /usr/local/bin/she-dsh-start
RUN chmod 0755 /usr/local/bin/she-dsh-start \\
 && (userdel -r node 2>/dev/null || true) \\
 && useradd --create-home --uid 1000 agent

ENV HOME=/home/agent
ENV SHE_DSH_SIDECAR_HOST=0.0.0.0
ENV SHE_DSH_SIDECAR_PORT=4103
ENV SHE_DSH_VERSION=${DSH_VERSION}
ENV SHE_DSH_WORKSPACE=/workspace
USER agent
WORKDIR /workspace
CMD ["sleep", "infinity"]
DOCKERFILE

docker build --pull=false -t "$IMAGE" "$CONTEXT"
echo "Built $IMAGE"
