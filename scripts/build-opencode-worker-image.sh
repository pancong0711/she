#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE="${SHE_OPENCODE_WORKER_IMAGE:-she-opencode-worker:0.1.0}"
OPENCODE_VERSION="${OPENCODE_VERSION:-2.4.2}"
BASE_IMAGE="${SHE_OPENCODE_BASE_IMAGE:-node:24-bookworm}"
NPM_REGISTRY="${SHE_OPENCODE_NPM_REGISTRY:-https://registry.npmmirror.com}"
CONTEXT="$(mktemp -d -t she-opencode-worker.XXXXXX)"
trap 'rm -rf "$CONTEXT"' EXIT

cd "$ROOT"
pnpm --filter @she/agent-runtime build >/dev/null
pnpm --filter @she/agent-opencode build >/dev/null
mkdir -p "$CONTEXT/sidecar"
./node_modules/.bin/esbuild packages/adapters/agent-opencode/src/bin.ts \
  --bundle \
  --platform=node \
  --format=esm \
  --target=node22 \
  --outfile="$CONTEXT/sidecar/opencode-sidecar.mjs" >/dev/null

cat > "$CONTEXT/sidecar/she-opencode-start" <<'SCRIPT'
#!/bin/sh
set -eu
export HOME="${HOME:-/home/agent}"
export PATH="/home/agent/.local/bin:/usr/local/bin:/usr/bin:/bin"
service_dir="/home/agent/.local/state/opencode"
service_file="$service_dir/service.json"
mkdir -p "$service_dir"
opencode serve --service --hostname 127.0.0.1 --port 4096 >/tmp/she-opencode-daemon.log 2>&1 &
daemon_pid=$!
i=0
while [ "$i" -lt 120 ]; do
  if ! kill -0 "$daemon_pid" 2>/dev/null; then
    printf 'OpenCode daemon exited before becoming ready\n' >&2
    tail -n 100 /tmp/she-opencode-daemon.log >&2 || true
    exit 1
  fi
  if [ -s "$service_file" ]; then
    exec node /opt/she/opencode/opencode-sidecar.mjs
  fi
  i=$((i + 1))
  sleep 0.5
done
printf 'OpenCode daemon did not publish a service credential\n' >&2
tail -n 100 /tmp/she-opencode-daemon.log >&2 || true
exit 1
SCRIPT
chmod 0755 "$CONTEXT/sidecar/she-opencode-start"

cat > "$CONTEXT/Dockerfile" <<DOCKERFILE
FROM ${BASE_IMAGE}

RUN ALLOW_SCRIPTS_ARG="" \\
 && if npm install --help 2>/dev/null | grep -q -- "--allow-scripts"; then ALLOW_SCRIPTS_ARG="--allow-scripts=@opencode/cli"; fi \\
 && npm install -g --registry ${NPM_REGISTRY} --no-fund --no-audit \$ALLOW_SCRIPTS_ARG @opencode/cli@${OPENCODE_VERSION} \\
 && npm cache clean --force

COPY sidecar/opencode-sidecar.mjs /opt/she/opencode/opencode-sidecar.mjs
COPY sidecar/she-opencode-start /usr/local/bin/she-opencode-start
RUN chmod 0755 /usr/local/bin/she-opencode-start \\
 && (userdel -r node 2>/dev/null || true) \\
 && useradd --create-home --uid 1000 agent

ENV HOME=/home/agent
ENV SHE_OPENCODE_SIDECAR_HOST=0.0.0.0
ENV SHE_OPENCODE_SIDECAR_PORT=4101
ENV SHE_OPENCODE_VERSION=${OPENCODE_VERSION}
ENV OPENCODE_SERVER_URL=http://127.0.0.1:4096
ENV OPENCODE_SERVICE_FILE=/home/agent/.local/state/opencode/service.json
USER agent
WORKDIR /workspace
CMD ["sleep", "infinity"]
DOCKERFILE

docker build --pull=false -t "$IMAGE" "$CONTEXT"
echo "Built $IMAGE"
