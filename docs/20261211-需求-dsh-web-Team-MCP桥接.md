# 需求：dsh-web Team MCP 工具桥接

> **已废弃/历史文档（2026-12-15）**：`dsh-web` / `dsh-web-service` recipe 已从 SHE 下线，相关 adapter、HTTP runtime 分支和文档入口已移除。后续 dsh runtime 统一以 `dsh-acp` sidecar 为主，`dsh` headless 仅保留为 legacy command runtime。本文仅保留历史记录。


> 日期：2026-12-11
> 状态：需求/方案草案
> 关联：`docs/20261211-说明-AgentGroup命令与聊天会话语义.md`

## 1. 背景

dsh-web-service 是 sandbox 内的 DSH Host 插件，SHE 通过其 REST + SSE API 驱动 Agent session。当前 SHE 的 TeamGroup 能力依赖 host-mediated MCP 工具（`team_context`、`team_list_members`、`team_send_message`、`team_delegate_task` 等）。

但 dsh-web-service 的 HTTP API 面没有 MCP/tool callback 注入能力：

- SHE 无法像 OpenCode/Qwen/dsh-sidecar 那样把 host tool handler 挂到 dsh-web session；
- sandbox 内的 dsh-web 进程也无法直接访问 host 上的 SHE control-plane；
- 因此绑定到 dsh-web 的 Secretary/Worker 目前不能调用 `team_*` 工具。

已完成的临时兜底：

- TaskRunner 在 agent prompt 前注入只读 TeamGroup 成员摘要；
- 每个命令的 `/agent`、`/model agent` 可直接列出成员；
- Agent 诊断中标记 `team-tools` 为 warn，并显示 `teamTools: prompt-context-only`。

这只解决“看到其他 Agent”，不能解决：

- 向同组 Agent 发 coordination 消息；
- 回复 TeamGroup 消息；
- 查看 TeamGroup 消息；
- 委派 child task；
- 查看 delegated task 结果。

## 2. 目标

在不修改 dsh-web-service 第三方包的前提下，为 dsh-web runtime 提供与其它 runtime 等价的 Team MCP 工具能力。

优先级：

1. `team_context`
2. `team_list_members`
3. `team_send_message`
4. `team_reply_message`
5. `team_list_messages`
6. `team_get_message`
7. `team_delegate_task`
8. `team_get_task`
9. `team_read_result`
10. `team_cancel_child_task`
11. `team_list_pending_approvals`
12. `team_decide_permission`

非目标：

- 不把 SHE control-plane token 直接注入 sandbox；
- 不开放任意 host 工具执行；
- 不让 sandbox 直接访问 host 文件系统或任意 Unix socket；
- 不在 dsh-web 内复制 TeamGroup 状态。

## 3. 推荐方案：Host Tool Bridge + SHE 自有 dsh 插件

```text
dsh-web agent
  -> DSH tool: she_team.team_list_members
  -> SHE dsh plugin（sandbox 内）
  -> model-proxy sidecar 的 /__she/team-tools/...（内网可达）
  -> sidecar 的 host Unix socket
  -> SHE control-plane host-tool endpoint
  -> TeamToolService.execute(actor, toolName, input)
  -> 返回 JSON 给 DSH tool result
```

### 3.1 组件

#### A. SHE 自有 DSH 插件 `dsh-plugin-she-team-tools`

- 不 fork/patch `dsh-web-service`。
- 使用 DSH 的 `ctx.tools.register(defineTool(...))` 注册工具。
- 工具名建议：
  - `she_team_context`
  - `she_team_list_members`
  - ...
  或使用 MCP server 名 `she_team`，模型侧工具名为
  `mcp__she_team__team_context` 等；最终名称需与 DSH tool registry 能力对齐。
- 插件从环境变量读取：
  - `SHE_TEAM_TOOL_URL`：sidecar 内部地址；
  - `SHE_TEAM_TOOL_TOKEN_FILE`：只读 capability token 文件。
- 插件将当前 turn 可用的 DSH session/prompt 信息（若 DSH tool context 提供）带给 bridge；不提供时由 host 根据 agentId + 当前 active task 推断。

#### B. Sidecar Team Tool Bridge

复用现有 model-proxy sidecar 的容器内网入口，但使用独立路由和独立 capability：

```text
POST /__she/team-tools/invoke
Authorization: Bearer <sandbox-team-tool-token>
Body: { "toolName": "...", "input": {...}, "sessionId"?: "...", "requestId"?: "..." }
```

Sidecar 行为：

- 只允许白名单 `team_*` 工具；
- 校验 body 大小和 toolName；
- 转发到 host 侧专用 Unix socket；
- 不读取 provider key；
- 不转发到模型 provider；
- 记录最小审计（agentId/toolName/result ok/error code），不记录消息正文。

#### C. Control-plane Host Tool Endpoint

新增 host-only UDS 服务，例如：

```text
<runtime-root>/team-tools/team-tools.sock
POST /v1/team-tools/invoke
```

要求：

- 仅监听 Unix socket，不监听 TCP；
- sidecar 以只读 bind mount 挂入；
- 使用 per-sandbox capability token；
- host 端根据 token 解析 `agentId`，不信任 body 内的 agentId；
- 从当前 AgentRun/Task 取得 `taskId/topicId/sessionId/promptId`；
- 调用 `TeamToolService.execute()`；
- 复用现有授权、membership、rate limit、deferred delivery 和审计。

## 4. 为什么不直接给 sandbox 一个 control-plane URL

不推荐：

- sandbox 直连 host TCP/control plane 会扩大攻击面；
- 需要把通用 control-plane token 放进 sandbox；
- 难以限制为只读 Team 工具；
- 沙箱重启/网络模式和 rootless Docker 下地址不稳定。

也不推荐先 fork `dsh-web-service` 本身：

- 该包是第三方 BSD-3 社区包，升级频繁；
- DSH 宿主本身已有 `tools` registration API；
- 单独插件更容易版本化、审计和按 sandbox 开关。

## 5. Actor 上下文与并发

`TeamToolActorContext` 至少需要：

```ts
{
  requestId,
  agentId,
  sessionId,
  promptId?,
  taskId?,
  topicId?
}
```

推荐 path：

1. DSH tool context 若可提供 session ID/request ID，直接透传；
2. 若不能，host 端根据 capability token 绑定的 agentId，查当前 running task/active session；
3. 由于 `AgentTurnCoordinator` 对同一 Agent 的 turn 串行化，单个 agent 同时只有一个 active prompt，可用于兜底；
4. 后续若支持同一 Agent 多 session 并发，必须改为 per-session token 或显式 sessionId，不接受仅按 agentId 推断。

## 6. 安全要求

- capability token：
  - per-sandbox、per-agent；
  - 最小权限只允许 Team 工具；
  - 不可用于模型代理、artifact 下载、control-plane 管理 API；
  - 可轮换、可撤销；
- tool 白名单；
- 输入大小上限，复用 TeamToolService 的 16 KiB；
- 输出大小上限；
- 禁止 `team_*` 以外的工具；
- 所有调用写 `team_tool.invoked` / `team_tool.failed` 审计；
- 不记录消息正文或 approval 敏感内容；
- sidecar 不能把 host socket 暴露给非 sandbox 容器。

## 7. 实施切片

### Slice 1：只读工具

- host tool UDS endpoint；
- sidecar 路由；
- DSH plugin + `she_team_context`、`she_team_list_members`；
- 验收：dsh-web Agent 可回答当前 TeamGroup 成员，且不依赖 prompt 注入。

### Slice 2：消息工具

- `team_send_message`、`team_reply_message`、`team_list_messages`、`team_get_message`；
- 复用 Communication Log / deferred delivery；
- 验收：dsh-web Secretary 可以向同组 Worker 发消息，Worker 可回复。

### Slice 3：任务工具

- `team_delegate_task`、`team_get_task`、`team_read_result`、`team_cancel_child_task`；
- 验收：Secretary 通过 dsh-web 委派 child Task，并读取结果。

### Slice 4：审批工具

- `team_list_pending_approvals`、`team_decide_permission`；
- 验收：授权范围内审批、审计、拒绝越权。

## 8. 验收标准

- dsh-web Agent 调用 `she_team_context` 返回的 `memberCount/members` 与 PWA Teams 页面一致；
- 非 TeamGroup 成员调用返回明确 forbidden/conflict；
- sandbox 无 token 或 token 错误时 fail-closed；
- 不能通过 bridge 调用非 `team_*` 工具；
- 同一 Agent 并发 turn 不会串 actor/session；
- 跨 TeamGroup、Worker 互发等已有 TeamToolService 规则继续生效；
- restart/recreate sandbox 后 token 和 bridge 状态可恢复；
- 审计可在 PWA Teams 时间线看到 `team_tool.invoked` / `team_tool.failed`。

## 9. 与 feishu4dsh 的关系

无直接关系。

- feishu4dsh 仍只负责 RenderIntent 的平台渲染；
- Team 工具桥接是 SHE ↔ sandbox dsh-web 的内部通道；
- 不需要 feishu4dsh 新增接口。

## 10. 当前建议

短期：保留已完成 prompt context + `/agent`，先满足“查看成员”。

中期：按本需求实施 Slice 1/2，优先恢复 dsh-web 的 Team 通信能力；确认稳定后再接任务委派和审批工具。
