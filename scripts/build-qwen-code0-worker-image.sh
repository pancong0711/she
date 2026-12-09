#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE="${SHE_QWEN_CODE0_WORKER_IMAGE:-she-qwen-code0-worker:0.1.0}"
QWEN_VERSION="${QWEN_CODE_VERSION:-0.29.5}"
BASE_IMAGE="${SHE_QWEN_CODE0_BASE_IMAGE:-node:24-bookworm}"
NPM_REGISTRY="${SHE_QWEN_NPM_REGISTRY:-https://registry.npmmirror.com}"
CONTEXT="$(mktemp -d -t she-qwen-code0-worker.XXXXXX)"
trap 'rm -rf "$CONTEXT"' EXIT

cd "$ROOT"
pnpm --filter @she/agent-qwen-code build >/dev/null
mkdir -p "$CONTEXT/sidecar"
SHE_QWEN_CODE0_SIDECAR_ASSET="$CONTEXT/sidecar/qwen-code0-sidecar.mjs" \
  bash scripts/build-qwen-code0-runtime-asset.sh >/dev/null

cat > "$CONTEXT/sidecar/she-qwen-code0-start" <<'SCRIPT'
#!/bin/sh
set -eu
qwen serve --no-web --hostname 127.0.0.1 --port 4170 --workspace /workspace >/tmp/she-qwen-daemon.log 2>&1 &
daemon_pid=$!
cleanup() {
  kill "$daemon_pid" 2>/dev/null || true
}
trap cleanup TERM INT EXIT
i=0
while [ "$i" -lt 120 ]; do
  if curl -fsS http://127.0.0.1:4170/health >/dev/null 2>&1; then
    exec node /opt/she/qwen-code0/qwen-code0-sidecar.mjs
  fi
  i=$((i + 1))
  sleep 0.5
done
printf 'Qwen daemon failed to become healthy\n' >&2
exit 1
SCRIPT
chmod 0755 "$CONTEXT/sidecar/she-qwen-code0-start"

cat > "$CONTEXT/Dockerfile" <<DOCKERFILE
FROM ${BASE_IMAGE}

RUN npm install -g --registry ${NPM_REGISTRY} --no-fund --no-audit @qwen-code/qwen-code@${QWEN_VERSION} \\
 && npm cache clean --force

COPY sidecar/qwen-code0-sidecar.mjs /opt/she/qwen-code0/qwen-code0-sidecar.mjs
COPY sidecar/she-qwen-code0-start /usr/local/bin/she-qwen-code0-start
RUN chmod 0755 /opt/she/qwen-code0/qwen-code0-sidecar.mjs /usr/local/bin/she-qwen-code0-start \\
 && (userdel -r node 2>/dev/null || true) \\
 && useradd --create-home --uid 1000 agent

LABEL she.agent.id="qwen-code-0"
LABEL she.agent.version="${QWEN_VERSION}"
LABEL she.agent.binary="qwen"
LABEL she.agent.package="@qwen-code/qwen-code"
LABEL she.agent.runtime="qwen-code-0"
LABEL she.agent.model-proxy="managed-config"
LABEL she.agent.model-proxy-compatible="true"
LABEL she.agent.build-schema="1"
LABEL she.agent.base-image="${BASE_IMAGE}"
LABEL she.agent.command="she-qwen-code0-start"

ENV HOME=/home/agent
ENV QWEN_DAEMON_URL=http://127.0.0.1:4170
ENV SHE_QWEN_CODE0_SIDECAR_HOST=0.0.0.0
ENV SHE_QWEN_CODE0_SIDECAR_PORT=4102
USER agent
WORKDIR /workspace
CMD ["sleep", "infinity"]
DOCKERFILE

docker build --pull=false -t "$IMAGE" "$CONTEXT"
echo "Built $IMAGE"
