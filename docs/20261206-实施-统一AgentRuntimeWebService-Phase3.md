# 实施：统一 Agent Runtime WebService — Phase 3（Qwen Code 0）

> 日期：2026-12-07
> 状态：Qwen Code 0 backend / sidecar 已实现；Team MCP tools 待后续接入
> 关联：`docs/20261207-调研-Qwen-Code-1.0-Preview.md`、`docs/20261206-设计-统一AgentRuntimeWebService.md`

## 1. 版本决策

Qwen Code 拆分为两个独立 runtime identity：

| Runtime | 版本线 | 状态 |
|---|---|---|
| `qwen-code-0` | 0.29.x npm/CLI | 进入 backend/sidecar 开发 |
| `qwen-code-1` | 1.0 preview native binary | 保持 PoC；不替换生产 0.x |

1.0 Preview 调研已整合：

```text
docs/20261207-调研-Qwen-Code-1.0-Preview.md
```

关键结论：

- 1.0 Preview 的 headless stream-json 与现有事件解析大概率兼容；
- 但权限参数、模型配置、model-proxy env 引用、安装方式存在兼容断点；
- 当前不替换 0.29.x 生产线；
- 1.0 必须使用独立 `qwen-code-1` identity / config dir / runtime adapter。

## 2. Qwen Code 0 新增实现

### 2.1 QwenCode0DaemonBackend

`packages/adapters/agent-qwen-code/src/backend.ts`

基于：

```text
qwen serve HTTP + SSE
```

实现：

- health；
- workspace provider / model discovery；
- session create / status / load / delete；
- prompt admission；
- SSE session_update / turn_complete / turn_error 映射；
- permission_request -> interaction-request；permission vote 回传；
- cancel；
- protocol error 映射。

事件映射：

| Qwen daemon event | SHE AgentEvent |
|---|---|
| `session_update.agent_message_chunk` | `text-delta` |
| `session_update.agent_thought_chunk` | `reasoning-delta` |
| `session_update.tool_call` / `tool_call_update` | `tool-call` |
| `session_update.usage_update` | `usage` |
| `permission_request` | `interaction-request` |
| `turn_complete` | `turn-end` |
| `turn_error` | `error` + `turn-end` |
| `session_died` / `stream_error` / `client_evicted` | error + `turn-end` |

### 2.2 QwenCode0RuntimeSidecar

`packages/adapters/agent-qwen-code/src/runtime-sidecar.ts`

```text
QwenCode0DaemonBackend
  + @she/agent-runtime RuntimeSidecarServer
  -> she-agent-runtime.v1
```

新增二进制：

```text
she-qwen-code0-sidecar
```

环境变量：

```text
QWEN_DAEMON_URL=http://127.0.0.1:4170
QWEN_DAEMON_TOKEN=<optional>
SHE_QWEN_CODE0_SIDECAR_PORT=4102
SHE_QWEN_CODE0_SIDECAR_TOKEN=<optional>
```

Qwen daemon 由 sandbox 启动：

```sh
qwen serve --no-web --hostname 127.0.0.1 --port 4170
```

## 3. 测试

新增：

```text
packages/adapters/agent-qwen-code/tests/runtime-sidecar.spec.ts
```

覆盖：

- qwen serve health/session/model discovery；
- prompt SSE 事件映射；
- tool-call 与 turn-complete；
- permission_request/interaction 回传；
- cancel；
- shared conformance runner。

## 4. 当前限制

- 现有 `QwenCodeAgentAdapter`（headless command runtime）保留为生产 fallback；
- sidecar 的 sandbox 镜像/recipe 尚未切换；
- Qwen Code 0 的 Team MCP tools 尚未接入；
- `qwen serve` 在 0.29.x 中是 experimental，需要固定版本并做真机验收；
- 1.0 Preview 不进入当前生产线。

## 5. 下一阶段

### Phase 3.1：Qwen Code 0 Team MCP / sandbox 集成

- Qwen sidecar 与 `qwen serve` 的 sandbox 启动脚本；
- `POST /workspace/mcp/servers` 或 client-MCP/ACP 方案验证；
- Team MCP tools 接入；
- sandbox image/recipe 与 PWA/runtime 切换。

### Phase 4：dsh

- dsh-web-service 或 dsh ACP backend；
- 统一 tool channel；
- long-session 真机验收。
