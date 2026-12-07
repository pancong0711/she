# @she/agent-qoder

SHE adapter and in-sandbox bridge for Qoder CN.

## Boundary

```text
SHE control plane
  -> broker agent HTTP tunnel (TCP 127.0.0.1 or host Unix socket)
  -> sandbox: she-qoder-bridge
       -> @qodercn-ai/qodercn-agent-sdk
       -> qoderclicn
       -> /workspace
```

`qoderclicn` does not ship an HTTP server. This package adds a sidecar bridge over
the official Agent SDK and exposes the shared **SHE Agent Runtime Protocol v1**.
It does not modify or reverse-engineer the Qoder CLI.

The production entrypoint is `QoderRuntimeSidecar`:

```text
QoderSdkBackend
  + @she/agent-runtime RuntimeSidecarServer
  -> she-agent-runtime.v1 over HTTP/NDJSON
```

The legacy `QoderBridgeServer`/`QoderAgentAdapter` exports remain temporarily for
compatibility and migration tests, but new host integrations should use
`RuntimeHttpAdapter` from `@she/agent-runtime`.

## Classification

The control-plane driver classifies Qoder as:

```text
runtimeClass: custom
authMode: sandbox-native-account
credentialBoundary: long-lived-secret-in-sandbox
requiresUserLogin: true
```

This is intentionally weaker than the host-side model proxy boundary. Use a
dedicated Service Account, short TTL, egress allowlist and one sandbox per
worker. Treat all Qoder output as untrusted input.

## Host-mediated Team MCP tools

When the host enables team tools for a Qoder session, the bridge creates an
in-process SDK MCP server named `she_team`. Tool calls are not executed in the
sandbox with broker/control-plane credentials. They are emitted as `tool-request`
NDJSON events on the active prompt stream, answered by the SHE host through
`POST /v1/sessions/:id/tool-requests/:requestId`, and returned to the SDK tool.

Available tools:

```text
team_context
team_list_members
team_send_message
team_list_messages
team_ack_messages
team_delegate_task
team_get_task
team_read_result
team_cancel_child_task
```

This is a Qoder-specific bridge capability. OpenCode and dsh currently do not
receive these MCP tools.

## Runtime endpoints (she-agent-runtime.v1)

```text
GET    /v1/health
GET    /v1/capabilities
GET    /v1/models
POST   /v1/sessions
GET    /v1/sessions/:id
POST   /v1/sessions/:id/resume
DELETE /v1/sessions/:id
POST   /v1/sessions/:id/prompt             # application/x-ndjson stream
POST   /v1/sessions/:id/cancel
POST   /v1/sessions/:id/interactions/:id
POST   /v1/sessions/:id/tool-requests/:id
```

The prompt stream uses the shared protocol:

```json
{"type":"event","event":{"kind":"text-delta","text":"..."}}
{"type":"event","event":{"kind":"interaction-request","interactionId":"...","title":"...","fields":[]}}
{"type":"tool-request","request":{"requestId":"...","toolName":"team_context","input":{},"expiresAt":0}}
{"type":"event","event":{"kind":"turn-end","reason":"completed"}}
{"type":"end"}
```

SDK `canUseTool` callbacks are bridged as `interaction-request` events. This is
still **disabled by default**. Enable
`QODER_BRIDGE_ENABLE_INTERACTIVE_PERMISSIONS=true` only for trusted tests or
when the sidecar is behind a trusted peer-credential boundary.

Session state is held by `QoderSdkBackend`; Qoder's own transcript remains in
the sandbox home. The shared host client maps protocol events into
`AgentEvent` envelopes.

## Auth env

```text
QODER_BRIDGE_AUTH=qodercli
QODER_BRIDGE_AUTH=pat-env
QODER_BRIDGE_AUTH=service-account-env
QODER_BRIDGE_AUTH=host-service-account
```

For `host-service-account`, the bridge calls:

```text
QODER_BRIDGE_TOKEN_URL=http://host-side-token-broker/...
QODER_BRIDGE_TOKEN_BEARER=<optional local bearer>
```

The host endpoint must return a short-lived SAT:

```json
{"access_token":"...", "expires_in":3600}
```

The SA Key never enters the sandbox in this mode. The SAT still enters the
sandbox process memory and must be treated as a short-lived credential.

## Build the worker image

```sh
pnpm qoder:worker-image
```

The script builds an image containing:

- Qoder CLI CN installed with the official native installer
  (`HOME=/opt/she/qoder-runtime`, pinned `--version v1.1.96`, exposed at
  `/usr/local/bin/qodercn` and `/usr/local/bin/qoderclicn`)
- `@qodercn-ai/qodercn-agent-sdk@1.0.61` (the SDK still requires Node.js)
- the SHE bridge bundle
- `she-qoder-bridge` entrypoint

The official installer is preferred over npm for the CLI. npm remains useful
for development/CI compatibility, but the official docs describe it as the
legacy/performance-reduced path.

Override versions with `QODERCLI_VERSION` / `QODER_SDK_VERSION`.

The image does not bake in credentials. Configure auth at sandbox runtime.
