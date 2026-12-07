# @she/agent-qwen-code

Qwen Code runtime adapters for SHE.

## Version lines

```text
qwen-code-0 = 0.29.x npm/CLI line
qwen-code-1 = 1.0 preview native binary line (research/PoC only)
```

This package currently implements the `qwen-code-0` adapter/backend. The 1.0
preview line has a separate runtime identity and is documented in
`docs/20261207-调研-Qwen-Code-1.0-Preview.md`.

## Components

```text
QwenCodeAgentAdapter
  - existing headless command adapter
  - qwen -p --output-format stream-json
  - session id/resume

QwenCode0DaemonBackend
  - qwen serve HTTP + SSE
  - session create/load/status/delete
  - prompt admission + SSE event mapping
  - cancel
  - permission request/reply
  - provider/model discovery

QwenCode0RuntimeSidecar
  - QwenCode0DaemonBackend
  - @she/agent-runtime RuntimeSidecarServer
  - she-agent-runtime.v1
```

## Sidecar binary

```text
she-qwen-code0-sidecar
```

Environment:

```text
SHE_QWEN_CODE0_SIDECAR_HOST=127.0.0.1
SHE_QWEN_CODE0_SIDECAR_PORT=4102
SHE_QWEN_CODE0_SIDECAR_TOKEN=<optional>
SHE_QWEN_CODE0_SESSION_STATE=/home/agent/.local/state/she/qwen-code0-sessions.json
QWEN_DAEMON_URL=http://127.0.0.1:4170
QWEN_DAEMON_TOKEN=<optional bearer token>
```

The Qwen daemon itself is started separately:

```sh
qwen serve --no-web --hostname 127.0.0.1 --port 4170
```

## Team MCP tools

The sidecar starts a local HTTP MCP endpoint and registers it with `qwen serve`:

```text
POST /workspace/mcp/servers
{"name":"she_team","config":{"httpUrl":"http://127.0.0.1:<port>/mcp"}}
```

Tools:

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

The MCP handler routes each call back into the active Qwen prompt context,
which emits a `tool-request` on the SHE runtime sidecar stream and waits for the
host through `TeamToolService`.

## Sandbox image

```sh
pnpm qwen0:worker-image
```

The image contains Qwen Code 0.29.5, the sidecar bundle and a launcher that starts
`qwen serve`, waits for health, then starts `she-qwen-code0-sidecar` on port 4102.
The `qwen0` sandbox recipe uses runtime kind `qwen-code-0` and `/v1/health`.

The built image `she-qwen-code0-worker:0.1.0` has been smoke-tested:
`qwen --version` reports `0.29.5` and the sidecar health endpoint returns
`ok: true` with `she-agent-runtime.v1`.

## Notes

- `qwen serve` is experimental in Qwen Code 0.29.x.
- Team MCP registration is best-effort; if the daemon lacks
  `mcp_server_runtime_mutation`, the session still runs without team tools.
- The existing command adapter remains available for existing sandbox recipes.
