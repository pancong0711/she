#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE="${SHE_QODER_WORKER_IMAGE:-she-qoder-worker:0.1.0}"
QODERCLI_VERSION="${QODERCLI_VERSION:-1.1.96}"
QODER_SDK_VERSION="${QODER_SDK_VERSION:-1.0.61}"
NPM_REGISTRY="${SHE_QODER_NPM_REGISTRY:-https://registry.npmmirror.com}"
CONTEXT="$(mktemp -d -t she-qoder-worker.XXXXXX)"
trap 'rm -rf "$CONTEXT"' EXIT

cd "$ROOT"
pnpm --filter @she/agent-qoder build >/dev/null
mkdir -p "$CONTEXT/bridge"
./node_modules/.bin/esbuild packages/adapters/agent-qoder/src/bin.ts \
  --bundle \
  --platform=node \
  --format=esm \
  --target=node22 \
  --external:@qodercn-ai/qodercn-agent-sdk \
  --outfile="$CONTEXT/bridge/qoder-bridge.mjs" >/dev/null

cat > "$CONTEXT/Dockerfile" <<DOCKERFILE
FROM node:24-bookworm

RUN apt-get update \\
 && apt-get install -y --no-install-recommends git curl ca-certificates \\
 && rm -rf /var/lib/apt/lists/* \\
 && mkdir -p /opt/she/qoder-runtime \\
 && HOME=/opt/she/qoder-runtime curl -fsSL https://static.qoder.com.cn/qoder-cli-cn/install.sh \\
      | HOME=/opt/she/qoder-runtime bash -s -- --version v${QODERCLI_VERSION} --skip-path \\
 && ln -sfn /opt/she/qoder-runtime/.local/bin/qoderclicn /usr/local/bin/qodercn \\
 && ln -sfn /opt/she/qoder-runtime/.local/bin/qoderclicn /usr/local/bin/qoderclicn \\
 && mkdir -p /opt/she/qoder-bridge \\
 && cd /opt/she/qoder-bridge \\
 && npm init -y >/dev/null \\
 && npm install --registry ${NPM_REGISTRY} --no-audit --no-fund @qodercn-ai/qodercn-agent-sdk@${QODER_SDK_VERSION} \\
 && npm cache clean --force

COPY bridge/qoder-bridge.mjs /opt/she/qoder-bridge/qoder-bridge.mjs
RUN printf '#!/bin/sh\nexec node /opt/she/qoder-bridge/qoder-bridge.mjs \$@\n' > /usr/local/bin/she-qoder-bridge \\
 && chmod 0755 /usr/local/bin/she-qoder-bridge \\
 && (userdel -r node 2>/dev/null || true) \\
 && useradd --create-home --uid 1000 agent

ENV QODER_BRIDGE_HOST=0.0.0.0
ENV QODER_BRIDGE_PORT=4100
ENV QODER_SDK_VERSION=${QODER_SDK_VERSION}
ENV QODERCLI_VERSION=${QODERCLI_VERSION}
USER agent
WORKDIR /workspace
CMD ["sleep", "infinity"]
DOCKERFILE

docker build --pull=false -t "$IMAGE" "$CONTEXT"
echo "Built $IMAGE"
