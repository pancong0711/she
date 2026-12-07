# @she/agent-opencode

OpenCode runtime adapter and optional sandbox-side sidecar.

## Paths

```text
@she/agent-opencode
  OpenCodeAgentAdapter
    - legacy direct adapter for existing sandboxes
    - OpenCode HttpApi
    - host-mediated Team MCP over /api/experimental/client-mcp
    - TCP or Unix-socket HTTP/WebSocket transport

  OpenCodeHttpBackend
    - shared RuntimeBackend implementation
    - sessions/prompt/forms/cancel/report validation

  OpenCodeRuntimeSidecar
    - OpenCodeHttpBackend + @she/agent-runtime RuntimeSidecarServer
    - she-agent-runtime.v1 contract for the production sandbox image
```

## Team MCP tools

The current adapter connects to OpenCode's client-MCP endpoint:

```text
/api/experimental/client-mcp
```

and exposes the SHE Flat Team tools:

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

The OpenCode server remains the MCP client. Tool calls are routed back to the
SHE host through `AgentHostToolHandler`; the sandbox never receives broker or
control-plane credentials.

For model-proxy sandboxes the agent HTTP tunnel is a Unix socket. The adapter
uses a `ws` WebSocket implementation with a custom Unix-socket connection so the
same client-MCP path works as well.

## Sidecar binary

```text
she-opencode-sidecar
```

Environment:

```text
SHE_OPENCODE_SIDECAR_HOST=127.0.0.1
SHE_OPENCODE_SIDECAR_PORT=4101
SHE_OPENCODE_SIDECAR_TOKEN=<optional>
SHE_OPENCODE_SESSION_STATE=/home/agent/.local/state/she/opencode-sessions.json
OPENCODE_SERVER_URL=http://127.0.0.1:4096
OPENCODE_SERVER_USERNAME=opencode
OPENCODE_SERVER_PASSWORD=<runtime secret>
# or OPENCODE_SERVICE_FILE=/home/agent/.local/state/opencode/service.json
```

Production sandbox image:

```text
pnpm opencode:worker-image
# she-opencode-worker:0.1.0
# she-opencode-start -> opencode serve + she-opencode-sidecar :4101
```

New recipe sandboxes use the sidecar. Control-plane keeps the legacy direct
adapter only for sandboxes created before the Phase 5 image/recipe cutover.
