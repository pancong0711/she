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
QWEN_DAEMON_URL=http://127.0.0.1:4170
QWEN_DAEMON_TOKEN=<optional bearer token>
```

The Qwen daemon itself is started separately:

```sh
qwen serve --no-web --hostname 127.0.0.1 --port 4170
```

## Notes

- `qwen serve` is experimental in Qwen Code 0.29.x.
- Team MCP tools are not yet exposed on this path; the backend currently
  focuses on long-session/prompt/event/cancel/permission parity.
- The existing command adapter remains available for existing sandbox recipes.
