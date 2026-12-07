# 实施：统一 Agent Runtime WebService — Phase 3（Qwen Code 0）

> 日期：2026-12-07
> 状态：Qwen Code 0 backend / sidecar / Team MCP tools 已实现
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

## 4. Phase 3.1：Team MCP 集成

新增：

```text
packages/adapters/agent-qwen-code/src/mcp-server.ts
```

实现本地 HTTP MCP server，暴露：

```text
team_context
team_list_members
team_send_message
team_list_messages
team_delegate_task
team_get_task
team_read_result
team_cancel_child_task
```

Qwen Code 0 daemon 通过：

```text
POST /workspace/mcp/servers
{ name: "she_team", config: { httpUrl: <local MCP URL> } }
```

注册该 MCP server。工具调用流程：

```text
Qwen daemon MCP client
  -> local she_team MCP HTTP server
  -> active Qwen prompt context.requestTool
  -> RuntimeSidecarServer tool-request
  -> SHE RuntimeHttpAdapter hostTools
  -> TeamToolService
```

新增测试覆盖 MCP 注册、`tools/call`、host tool request/reply 和 turn completion。

## 5. Sandbox / image 集成

新增 driver：

```text
apps/control-plane/src/agent-runtime/qwen-code0-driver.ts
kind = qwen-code-0
```

新增 recipe：

```text
qwen0
image: she-qwen-code0-worker:0.1.0
runtime.kind: qwen-code-0
containerPort: 4102
healthPath: /v1/health
command: she-qwen-code0-start
```

新增镜像构建脚本：

```sh
pnpm qwen0:worker-image
```

镜像内包含：

- Qwen Code `0.29.5`；
- `she-qwen-code0-sidecar` bundle；
- `she-qwen-code0-start` wrapper：
  - 启动 `qwen serve`；
  - 等待 `/health`；
  - 启动 sidecar。

构建与烟测已执行通过：

```text
image: she-qwen-code0-worker:0.1.0
qwen --version: 0.29.5
sidecar /v1/health: ok
protocolVersion: she-agent-runtime.v1
```

## 6. 当前限制

- 现有 `QwenCodeAgentAdapter`（headless command runtime）保留为兼容 fallback；
- `qwen serve` 在 0.29.x 中是 experimental，需要固定版本并做真机验收；
- Qwen sidecar recipe 依赖本地构建的 `she-qwen-code0-worker:0.1.0` 镜像；
- 1.0 Preview 不进入当前生产线。

## 7. 下一阶段

### Phase 4：dsh（已完成）

- 选择官方 ACP v1 over stdio；
- 增加 `DshAcpBackend` / `DshRuntimeSidecar` / `she-dsh-start`；
- 统一 host-mediated Team MCP tool channel；
- 新增 sandbox recipe、镜像和 long-session 单元/真机 smoke。

详见 `docs/20261208-实施-统一AgentRuntimeWebService-Phase4.md`。
