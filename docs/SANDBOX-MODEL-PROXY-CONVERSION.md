# Egress Sandbox → Model-Proxy Conversion

> Status: implemented in broker/companion/PWA; real-Docker smoke covered by `scripts/e2e-model-proxy.mjs`.
> Security boundary: the replacement sandbox is attached only to a per-sandbox internal Docker network.

## 1. Why this exists

The usual model-proxy path is:

```text
prebuilt Agent image
  -> create model-proxy sandbox
  -> sidecar issues capability
  -> sandbox has no direct provider egress
```

Some users first need an egress sandbox to install or repair an Agent, then want to keep the
installed Agent and its `home` while removing direct egress. This conversion flow supports that
without copying or deleting persistent data.

It is a **container/network replacement**, not an in-place network flag change. Docker cannot
safely change a container's environment and network boundary at runtime.

## 2. Preconditions

- Source sandbox must have `networkMode: "egress"`.
- Source sandbox must be stopped. The broker rejects a running source with `conflict`.
- Model-proxy socket, sidecar image and capability provisioner must be available.
- The host credential referenced by the request must already exist in the credential store.

## 3. API

```http
POST /v1/sandboxes/:name/model-proxy/convert
content-type: application/json

{
  "modelProxy": {
    "provider": "openai",
    "credentialId": "openai-main",
    "upstreamBaseUrl": "https://api.openai.com/v1",
    "allowedModels": ["gpt-5.1"],
    "maxTotalTokens": 100000,
    "maxEstimatedCostUsd": 5
  },
  "expectedBinary": "opencode"
}
```

- `modelProxy` has the same non-secret shape as normal sandbox creation.
- `image` is optional; it defaults to the source sandbox image.
- `expectedBinary` is optional. When present, the broker starts the replacement container and
  runs `command -v <binary>` in the preserved `/home/agent` + PATH before committing. This catches
  conversions where the Agent exists only in a lost/incorrect home.

## 4. What is preserved

- `/home/agent` (Agent installs, configs, sessions)
- `/cache`
- `/inbox` and `/outbox`
- the external `/workspace` mount and its authorization metadata
- the stable sandbox name and persistent data root

## 5. What is replaced

- the old egress container and its Docker network attachment
- the container environment (`SHE_MODEL_PROXY_BASE_URL`, credential metadata, etc.)
- the sidecar container and capability token file
- the non-secret OpenCode/Qwen provider config, when `autoConfigureAgent` is enabled

The conversion is fail-closed:

1. broker verifies socket, sidecar image and request before touching the source container;
2. issues a new capability;
3. removes the source container, creates the internal network, replacement container, sidecar,
   token and provider binding;
4. checks `expectedBinary` when supplied;
5. persists the new registry record and writes a metadata-only
   `sandbox.model_proxy_converted` audit event;
6. leaves the converted sandbox stopped; activation is explicit.

On failure, the broker revokes the new capability, removes the partial replacement, restores the
original descriptor and best-effort recreates the old egress container. Persistent data is never
deleted by conversion.

## 6. PWA flow

1. open **Sandboxes**;
2. stop the egress sandbox;
3. click **转换为 model-proxy**;
4. select a host credential, Base URL preset, budgets and optional allowed models;
5. keep the prefilled expected Agent binary;
6. confirm conversion;
7. review the result, then click **Start**;
8. use **检查 Proxy 健康** and **查看变更记录** to verify the new boundary.

## 7. Non-goals

- No container can switch between egress and internal network without replacement.
- Conversion does not migrate data from one sandbox name to another.
- Conversion does not copy the external workspace.
- Conversion does not provide a rollback button after a successful commit; use a new egress
  sandbox if direct egress is required again.
