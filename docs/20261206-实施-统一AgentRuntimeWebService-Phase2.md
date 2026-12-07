# 实施：统一 Agent Runtime WebService — Phase 2（OpenCode）

> 日期：2026-12-06
> 状态：OpenCode backend / sidecar / host-mediated MCP 已实现
> 关联：`docs/20261206-设计-统一AgentRuntimeWebService.md`

## 1. 目标

让 OpenCode 具备：

- 长会话 session/prompt/poll/cancel；
- 统一 RuntimeBackend 实现；
- Flat Team host-mediated MCP tools；
- TCP 和 Unix-socket agent tunnel 两种 transport；
- 可被 control-plane 作为团队 lead 或 member 使用。

## 2. 新增实现

### 2.1 OpenCodeHttpBackend

`packages/adapters/agent-opencode/src/backend.ts`

实现：

- capabilities / health / models；
- session create/get/resume/dispose；
- prompt stream；
- forms / permission interaction；
- cancel；
- report path 校验；
- client-MCP host tool bridge。

### 2.2 OpenCode Runtime Sidecar

新增：

```text
packages/adapters/agent-opencode/src/runtime-sidecar.ts
packages/adapters/agent-opencode/src/bin.ts
```

二进制：

```text
she-opencode-sidecar
```

组合：

```text
OpenCodeHttpBackend
  + @she/agent-runtime RuntimeSidecarServer
  -> she-agent-runtime.v1
```

该 sidecar 已通过协议测试；Phase 5 已新增 `she-opencode-worker:0.1.0`、`she-opencode-start` 和 production recipe，当前新 sandbox 默认走统一 sidecar。

### 2.3 OpenCode Client MCP

新增：

```text
packages/adapters/agent-opencode/src/client-mcp.ts
packages/adapters/agent-opencode/src/team-tools.ts
```

使用 OpenCode 的：

```text
/api/experimental/client-mcp
```

暴露：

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

工具调用以 `_meta["ai.opencode/sessionID"]` 绑定 OpenCode session，再由
`AgentHostToolHandler` 回到 SHE host 执行。

### 2.4 Unix-socket WebSocket transport

新增：

```text
packages/adapters/agent-opencode/src/ws-uds.ts
```

model-proxy sandbox 使用 Unix socket agent tunnel。该 transport 用 `ws` +
`node:net.createConnection({path})` 支持 client-MCP WebSocket，避免 OpenCode 在
model-proxy 模式下失去 Team MCP 能力。

### 2.5 当前生产 adapter

`OpenCodeAgentAdapter` 已增加：

- `agentId`；
- `hostTools`；
- client-MCP 连接管理；
- per-session host tool context；
- UDS/TCP WebSocket 选择。

`OpenCodeSandboxDriver` 已注入 `agentId` / `hostTools` 和 UDS WebSocket
transport。因此当前 OpenCode 生产路径已经可以使用 Team MCP tools，不需要等
sidecar 镜像打包完成。

## 3. 双路径说明

当前存在两条 OpenCode 路径：

```text
生产路径（当前）:
  OpenCodeSandboxDriver
    -> OpenCodeAgentAdapter
    -> OpenCode HttpApi + client MCP
    -> SHE host tools

统一 sidecar 路径（已实现，待镜像集成）:
  she-opencode-sidecar
    -> OpenCodeHttpBackend
    -> she-agent-runtime.v1
```

这样既立即获得 OpenCode Team MCP 能力，又保留后续 sidecar 迁移路径。

## 4. 测试

新增：

```text
packages/adapters/agent-opencode/tests/client-mcp.spec.ts
packages/adapters/agent-opencode/tests/runtime-sidecar.spec.ts
```

覆盖：

- client-MCP JSON-RPC initialize/tools/list/tools/call；
- OpenCode 异步 prompt polling / forms；
- runtime sidecar 的 health/capabilities/session/prompt；
- host-mediated team MCP round-trip；
- 直接 `OpenCodeAgentAdapter` 的 Team MCP 路径；
- shared conformance runner。

## 5. 限制

- OpenCode session delete 仍沿用“逻辑 dispose + interrupt”；OpenCode 自身 session
  持久化不删除。
- client-MCP 的连接为 workspace/directory 级，不做跨 workspace 复用。
- Phase 5 已完成 sidecar 镜像打包与 recipe 切换；driver 仍保留 legacy direct adapter 以兼容旧 sandbox。
- Team message 在 Phase 6.1 后支持 idle recipient wake task；busy recipient 仍保持 mailbox-only。

## 6. 下一阶段

Phase 3：Qwen

```text
QwenDaemonBackend
  + qwen serve HTTP/SSE
  + embedded / host-mediated MCP
  + conformance tests
```

Qwen runtime identity：

```text
qwen-code-0 = 0.29.x
qwen-code-1 = 1.0 preview
```
