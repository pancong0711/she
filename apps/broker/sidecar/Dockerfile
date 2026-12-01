# Build with scripts/build-model-proxy-sidecar.sh.
# The base image only needs a Node.js runtime; it must already be available
# locally in restricted-network environments.
ARG SHE_MODEL_PROXY_BASE_IMAGE=she-sandbox-node:24.04
FROM ${SHE_MODEL_PROXY_BASE_IMAGE}

COPY apps/broker/sidecar/model-proxy-bridge.mjs /opt/she/model-proxy-bridge.mjs
RUN mkdir -p /run/she && chmod 0755 /run/she /opt/she/model-proxy-bridge.mjs

CMD ["node", "/opt/she/model-proxy-bridge.mjs"]
