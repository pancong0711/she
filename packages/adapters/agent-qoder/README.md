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

`qoderclicn` does not ship an HTTP server. This package adds a thin bridge over
the official Agent SDK. It does not modify or reverse-engineer the Qoder CLI.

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

## Bridge endpoints

```text
GET    /health
GET    /v1/models
GET    /v1/sessions
POST   /v1/sessions
GET    /v1/sessions/:id
GET    /v1/sessions/:id/messages?after=<sequence>
POST   /v1/sessions/:id/prompt             # application/x-ndjson stream
POST   /v1/sessions/:id/cancel
POST   /v1/sessions/:id/interactions/:id   # allow/deny permission callback
POST   /v1/sessions/:id/tool-requests/:id  # host reply for host-mediated MCP tools
DELETE /v1/sessions/:id?deleteTranscript=true
```

The prompt stream emits raw SDK messages, permission requests, host-mediated
tool requests and a terminal marker:

```json
{"type":"sdk","message":{...}}
{"type":"permission-request","interactionId":"...","toolName":"Bash","input":{...}}
{"type":"tool-request","requestId":"...","toolName":"team_send_message","input":{},"expiresAt":123}
{"type":"bridge-end"}
```

## SHE Team MCP tools

When a session is created with `teamTools: true`, the bridge registers an
in-process MCP server named `she_team` using the Qoder SDK's
`createSdkMcpServer` / `tool` APIs. The tools are:

```text
mcp__she_team__team_context
mcp__she_team__team_list_members
mcp__she_team__team_send_message
mcp__she_team__team_reply_message
mcp__she_team__team_list_messages
mcp__she_team__team_get_message
mcp__she_team__team_delegate_task
mcp__she_team__team_get_task
mcp__she_team__team_read_result
mcp__she_team__team_cancel_child_task
mcp__she_team__team_send_federated_message
```

The bridge does not execute these tools. It emits a `tool-request` event on the
active prompt stream, waits for the host to POST a result to
`/v1/sessions/:id/tool-requests/:requestId`, then returns the MCP tool result to
Qoder. This keeps control-plane/broker authority and message policy on the
host.

SDK `canUseTool` callbacks can be bridged to SHE `interaction-request` events,
but this is **disabled by default**. An in-sandbox bridge is reachable by the
agent through loopback, so it cannot safely serve as the final approval
authority. Enable `QODER_BRIDGE_ENABLE_INTERACTIVE_PERMISSIONS=true` only for
trusted tests or when the bridge is moved behind a sidecar/peer-credential
boundary. The host reply shape is `{"decision":"allow"}` or
`{"decision":"deny","message":"..."}`.

Session messages are retained in bridge memory (bounded) for diagnostics and
reconnect; Qoder's own transcript remains in the sandbox home.

The SHE adapter maps those messages into `AgentEvent` envelopes.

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
- `zod` for in-process MCP tool schemas
- the SHE bridge bundle
- `she-qoder-bridge` entrypoint

The official installer is preferred over npm for the CLI. npm remains useful
for development/CI compatibility, but the official docs describe it as the
legacy/performance-reduced path.

Override versions with `QODERCLI_VERSION` / `QODER_SDK_VERSION`.

The image does not bake in credentials. Configure auth at sandbox runtime.
