# Qoder bridge 边界与小型 A2A 团队 MVP

> 兼容说明（2026-12-09）：MCP host-mediated 边界不变；角色授权已从全局 Secretary 迁移到 Task coordinator/TeamLeadGrant。见 `docs/FLAT-TEAM-DYNAMIC-COORDINATOR.md`。

> 日期：2026-12-06 ｜ 状态：MVP-0 方案与首期实现记录
> 范围：1 个 Secretary + 2~3 个 Worker 的 TeamGroup 内部通信
> 关联：
> - `docs/20261204-设计-同组Secretary与Worker通信.md`
> - `docs/20261204-设计-Agent2Agent通信-AgentGroup与公共Worker池.md`
> - `docs/AGENT-HTTP-TUNNEL.md`

## 0. 结论先行

1. Qoder bridge 仍然只是 **Qoder Agent Runtime adapter**，不是 Team/A2A adapter。
2. Team 通信能力必须来自 SHE 的 TeamGroup、CoordinationService 和 Communication Log。
3. Qoder 第一版只通过 **受控 MCP tools** 使用这些能力。
4. MCP tool 的 schema 在 sandbox 内的 bridge 注册，但实际执行在 host/control-plane。
5. sandbox 不持有 control-plane/broker token，不直连 host socket。
6. MVP-0 只做小团队内部通信，不做任务委派、公共 Worker Pool、跨 Team 和 Worker mesh。

## 1. 已实现基线

当前 `feat/agent-a2a-groups` 分支已具备：

- AgentGroup / TeamGroup / 成员角色；
- TeamGroup 归档、恢复、审计；
- TeamGroup 与 Topic 关联；
- Secretary↔Worker 同组 coordination；
- direct target 与 fanout；
- 每个 recipient 独立 CommunicationMessage 和 delivery state；
- Worker→Worker 拒绝；
- 跨 TeamGroup 拒绝；
- Communication detail、状态筛选、失败重试；
- CommunicationDeliveryWorker 投递闭环；
- PWA Teams 管理页和时间线。

本 MVP 不重新实现这些能力，只在上面增加 Agent-native MCP 工具面。

## 2. MVP-0 拓扑与边界

```text
Team Alpha
  Secretary A
    ├─ Worker A1
    ├─ Worker A2
    └─ Worker A3
```

允许：

- Secretary → 指定 Worker；
- Secretary → 所有 Worker；
- Worker → Secretary；
- Worker 回复收到的消息；
- Agent 查询自己的 Team context、成员、消息和线程。

禁止：

- Worker → Worker；
- 跨 TeamGroup；
- Worker 广播；
- Team 自动 delegate Task；
- 公共 Worker Pool；
- tenant mailbox；
- sandbox/broker/credential/admin 操作。

## 3. 架构：MCP 工具面 + Host 执行

```text
Qoder Agent
  │
  │ 调用 MCP tool
  ▼
Qoder bridge（sandbox）
  │ createSdkMcpServer / tool
  │
  │ NDJSON: tool-request
  ▼
SHE Qoder adapter（host）
  │
  │ handleToolRequest
  ▼
TeamToolService（control-plane）
  │
  ├─ actor / team / role / recipient 校验
  ├─ CoordinationService
  └─ CommunicationMessage / CommunicationDeliveryWorker
```

### 为什么采用 host-mediated

- Agent 不持有 host admin token；
- bridge 不访问 broker/control socket；
- 所有工具参数都由 host 重新校验；
- 工具执行可以被审计；
- MCP tool schema 与执行权限分离。

## 4. MCP 工具清单

MCP server：

```text
she_team
```

模型侧工具名：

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

### 4.1 team_context

无参数。返回当前 Agent 可访问的 Team、角色和允许动作。

### 4.2 team_list_members

```json
{ "teamId": "team-alpha" }
```

返回成员 role、enabled、online、hasActiveSession。

### 4.3 team_send_message

```json
{
  "teamId": "team-alpha",
  "recipient": { "kind": "agent", "agentId": "worker-a1" },
  "kind": "coordination.request",
  "text": "请检查数据库迁移。",
  "replyToMessageId": "comm-optional"
}
```

recipient 仅支持：

```text
{ "kind": "agent", "agentId": "..." }
{ "kind": "workers" }
```

### 4.4 team_reply_message

```json
{
  "messageId": "comm-1",
  "text": "检查通过。",
  "kind": "coordination.response"
}
```

自动发给原 sender，继承 threadId，并设置 parentMessageId。

### 4.5 team_list_messages

```json
{
  "teamId": "team-alpha",
  "direction": "inbox",
  "state": "queued",
  "threadId": "coordination:req-1",
  "limit": 20
}
```

只返回当前 Agent 作为 sender 或 recipient 的消息。

### 4.6 team_get_message

```json
{ "messageId": "comm-1" }
```

只允许读取当前 Agent 参与且属于 TeamGroup 的消息。

### 4.7 team_delegate_task

```json
{
  "teamId": "team-alpha",
  "workerAgentId": "worker-a1",
  "request": "执行数据库迁移并提交报告",
  "title": "Migration"
}
```

规则：

- 仅 Secretary 可以调用；
- 目标必须是同一 Team 的 enabled Worker；
- TeamGroup 必须关联 active Topic；
- child Task 记录 `teamGroupId`、`parentTaskId`、`delegationDepth`；
- delegation depth MVP 限制为 1；
- child Task 的 `createdByAgentId` 固定为当前 Secretary；
- child Task 结果通过现有 TaskRunner → `task.report` 回到 Secretary mailbox；
- PWA 显示 TeamGroup 下的 child Task。

### 4.8 team_get_task / team_read_result

```json
{ "taskId": "task-1" }
```

- Secretary 可以读取本 Team 的 child Task；
- Worker 只能读取分配给自己的 child Task；
- `team_read_result` 返回 task 状态、artifacts 和 `task.report` 列表；
- 不属于本 Team 的 Task 拒绝。

### 4.9 team_cancel_child_task

```json
{ "taskId": "task-1", "reason": "需求取消" }
```

仅允许委派该 child Task 的 Secretary 取消，Worker 不能取消。

## 5. 线程与回复

新增 coordination 语义：

- `replyToMessageId`；
- `threadId`；
- `correlation.parentMessageId`。

规则：

- 新消息默认 `threadId = coordination:<requestId>`；
- reply 继承 parent thread；
- 只有原 recipient 可以回复；
- reply 必须发给原 sender；
- reply 不能使用 group target；
- reply 的 threadId 必须与 parent 一致；
- 跨 Team 回复拒绝。

## 6. Qoder bridge 协议扩展

新增 stream event：

```json
{
  "type": "tool-request",
  "requestId": "uuid",
  "toolName": "team_send_message",
  "input": {},
  "expiresAt": 1234567890
}
```

新增 host reply endpoint：

```text
POST /v1/sessions/:sessionId/tool-requests/:requestId
```

成功：

```json
{ "ok": true, "result": { "messages": [] } }
```

失败：

```json
{
  "ok": false,
  "error": { "code": "conflict", "message": "worker-to-worker coordination is not allowed" }
}
```

bridge 在 prompt 结束时拒绝所有未完成 tool request，并设置 60 秒默认超时。

## 7. 权限底线

Secretary：

```text
team:read
team:message
team:message_all_workers
team:read_own_messages
```

Worker：

```text
team:read
team:message_secretary
team:reply
team:read_own_messages
```

统一限制：

- actorAgentId 只能由 host adapter 上下文传入，不能由 MCP tool 参数指定；
- text 上限沿用 coordination 的 64 KiB，工具层后续可收紧到 16 KiB；
- 单 Team 最多 3 个 Worker；
- 每 Agent 每分钟最多 20 条；
- archived/disabled TeamGroup 拒绝写入；
- 工具调用写入 `team_tool.invoked` / `team_tool.failed` 审计；
- 审计不保存消息正文。

## 8. 首期实现记录

已完成：

- coordination reply/thread：
  - `replyToMessageId`、`threadId`；
  - parentMessageId 持久化；
  - reply 权限和 target 校验；
  - Communication list/detail 暴露 thread 信息；
- `TeamToolService`：
  - `team_context`；
  - `team_list_members`；
  - `team_send_message`；
  - `team_reply_message`；
  - `team_list_messages`；
  - `team_get_message`；
  - actor-scoped 读取；
  - Worker→Worker、跨 Team、self-send 拒绝；
  - 无 session recipient 返回 skipped；
  - `team_tool.invoked` / `team_tool.failed` 审计；
- Qoder bridge：
  - `teamTools` session 开关；
  - in-process `she_team` MCP server；
  - 6 个 tool schema；
  - `tool-request` NDJSON event；
  - `POST /v1/sessions/:id/tool-requests/:requestId`；
  - tool request timeout/cancel 清理；
- Qoder adapter：
  - `agentId` 与 `teamTools` 选项；
  - tool-request host callback；
  - 结果/错误回传 bridge；
- control-plane：
  - `AgentRuntimeManager.setTeamToolHandler()`；
  - Qoder driver 绑定当前 agentId；
  - main 接线 TeamToolService；
- CommunicationDeliveryWorker 投递 prompt metadata 增加 `agentSessionId`，便于 Agent 回复时绑定正确 SHE session；
- Qoder worker image 构建脚本安装 `zod`。

验证：

```text
tsc -b              ✓
vue-tsc --noEmit    ✓
Vitest              ✓ 94 files / 478 tests
```

### MVP-0.1 补充完成记录

已完成：

- TeamToolService 增加运行时限流：
  - 默认每 Agent 每分钟最多 20 次发送；
  - 默认单条 text 最多 16 KiB；
  - 默认每次最多 fanout 到 3 个 Worker；
  - 超限返回 `conflict` / `invalid_request`；
- Team MCP tool 审计接入 Group 审计：
  - teamId 已知时写入 `agent_group` aggregate；
  - `AgentGroupAuditEventView` 增加 toolName/ok/messageIds/error；
  - PWA Group 审计展示 MCP tool 调用、消息数量和错误；
- PWA Teams 时间线按 `threadId` 聚合：
  - 每个 thread 显示参与者、消息数量、状态集合；
  - reply 显示 parentMessageId；
  - 消息详情展示 parent/thread；
- 测试补充限流、文本大小、fanout 上限和审计展示数据。

真实 qodercn 账号 + Docker bridge E2E 仍受运行环境凭据限制，当前使用 fake SDK bridge 做完整链路验证。

### MVP-1 实施记录：Task Delegation

已完成：

- Task 数据模型增加：
  - `teamGroupId`；
  - `delegationDepth`；
  - SQLite migration v18；
- TaskSubmissionService 增加内部 host-authenticated 提交选项：
  - `createdByAgentId` / `createdByAgentSessionId`；
  - `teamGroupId` / `delegationDepth`；
  - 公共 HTTP 输入不能伪造这些字段；
- 新增 4 个 Team MCP tools：
  - `team_delegate_task`；
  - `team_get_task`；
  - `team_read_result`；
  - `team_cancel_child_task`；
- 委派规则：
  - Secretary only；
  - 同 Team enabled Worker only；
  - Team 必须关联 active Topic；
  - parent Task 必须由当前 Secretary 执行；
  - depth 超过 1 拒绝；
- Task 结果回流：
  - child Task 设置 `createdByAgentId` / `createdByAgentSessionId`；
  - 复用现有 TaskRunner `task.report` 路由回 Secretary；
- 读取/取消授权：
  - Secretary 可读本 Team child Task；
  - Worker 只能读自己的 child Task；
  - 只有委派 Secretary 可以取消；
- PWA Teams 页面增加 TeamGroup child Task 列表：
  - status；
  - worker；
  - delegation depth；
  - parentTaskId；
- Team tool 审计增加 `taskIds`，可追踪 tool → task 关系。

验证：

```text
tsc -b              ✓
vue-tsc --noEmit    ✓
Vitest              ✓ 94 files / 478 tests
```

### MVP-2 实施记录：Secretary↔Secretary 受限联邦

已完成：

- 新增 `TeamFederationLink`：
  - sourceGroupId / targetGroupId；
  - allowedKinds；
  - enabled；
  - createdBy / 时间戳；
  - SQLite migration v19；
- CommunicationMessage sender 增加 `groupId`，区分同 Team 与 federated 消息来源；
- API：
  - `GET/POST /v1/team-federation-links`；
  - `PATCH /v1/team-federation-links/:id`；
  - `POST /v1/team-federation-links/:id/revoke`；
  - `POST /v1/team-federation/messages`；
- 权限边界：
  - 仅 Secretary 可发送联邦消息；
  - 目标必须是目标 Team 的唯一 enabled Secretary；
  - 必须有 enabled 的定向 federation link；
  - link allowedKinds 必须允许该消息类型；
  - 目标 Secretary 必须有 active session；
  - Worker 跨 Team 明确拒绝；
  - 不自动转发 Task、不开放 worker mesh；
- Team MCP：
  - `team_context` 返回 federationPeers；
  - 新增 `team_send_federated_message`；
  - `team_reply_message` 自动识别 federated parent 并通过反向 link 回复；
- PWA Teams：
  - 显示当前 Team 的 inbound/outbound federation links；
  - 创建有向 link；
  - 撤销 link；
- 审计：
  - `team_federation.changed` / `team_federation.revoked`；
  - communication.enqueued 记录 sourceGroupId/recipientGroupId/thread/parent；
  - Group 审计可追踪 MCP federation tool 调用。

验证：

```text
tsc -b              ✓
vue-tsc --noEmit    ✓
Vitest              ✓ 94 files / 478 tests
```

### 收尾硬化记录

已完成：

- TeamGroup MVP 不变量：
  - 每个 TeamGroup 最多 1 个 Secretary；
  - 每个 TeamGroup 最多 3 个 Worker；
  - addMember 阶段直接拒绝越界成员；
- Federation link 创建前置校验：
  - source/target 必须各有且只有一个 enabled Secretary；
- PWA thread 分组逻辑抽为纯函数 `groupMessageThreads()`：
  - 按 threadId 聚合；
  - 消息按时间排序；
  - participants/states/lastAt 可测试；
  - 增加 PWA 纯函数测试；
- 代码审核修复：
  - federation topicId 必须匹配目标 Team Topic；
  - federation priority/字节长度校验；
  - TeamToolService federation 依赖可选并 fail-closed；
  - Task parent topic 一致性检查；
  - Qoder tool actor 使用 SHE agentSessionId。

验证：

```text
tsc -b              ✓
vue-tsc --noEmit    ✓
Vitest              ✓ 94 files / 478 tests
```

### Phase 4 实施记录：异步可靠投递

已完成：

- CommunicationDeliveryState 增加 `deferred`；
- 新增 `DeferredCommunicationWorker`：
  - 周期扫描 deferred inbox 消息；
  - 查找 recipient 在对应 Topic 中可用的非 closed session；
  - 要求 session 已有 externalSessionId；
  - 绑定 session 后转为 queued，由 CommunicationDeliveryWorker 正常投递；
  - 支持 `runOnce()` 确定性测试和后台 loop；
- CommunicationService 增加 `activateDeferred()`：
  - 校验 deferred 状态；
  - 校验 recipient session 所属 Agent；
  - 记录 `communication.activated` 审计；
- TeamToolService：
  - 发送消息时 no-session recipient 不再 skipped；
  - 自动生成 deferred message；
- FederationService：
  - 目标 Secretary 无 active session 时生成 deferred message；
- 事件：
  - `communication.deferred`；
  - `communication.activated`；
- PWA 状态筛选增加 `deferred`；
- control-plane 启动 DeferredCommunicationWorker，shutdown 时停止。

验证：

```text
tsc -b              ✓
vue-tsc --noEmit    ✓
Vitest              ✓ 94 files / 478 tests
```

### Phase 5 实施记录：Deferred TTL、指标与 PWA 运维面板

已完成：

- deferred message 默认 TTL 24 小时；
- CoordinationService / FederationService 创建 deferred 消息时写入 `expiresAt`；
- CommunicationService 增加 `expire()`：
  - 仅允许 deferred 消息；
  - 转为 expired；
  - 写入 `communication.expired` 审计；
- DeferredCommunicationWorker 每次 tick：
  - 先清理过期 deferred；
  - 再绑定可用 session；
  - 统计 activated / expired / waiting；
- DeferredCommunicationWorker status 增加：
  - activatedTotal；
  - expiredTotal；
  - waitingCount；
  - lastActivatedId；
  - lastExpiredId；
  - lastRunAt；
  - lastError；
- 新 API：
  - `GET /v1/communications/deferred/status`；
- PWA Teams 顶部增加 deferred delivery 状态：
  - state；
  - waiting；
  - activated；
  - expired；
  - lastError；
  - 手动刷新；
- 新增 deferred expiry 和 status 测试。

验证：

```text
tsc -b              ✓
vue-tsc --noEmit    ✓
Vitest              ✓ 94 files / 478 tests
```

## 9. 明确未实现

- 长期 deferred 指标存储与趋势图；
- 真实 qodercn 账号的 Docker E2E；
- 跨 Team Task 自动转发/审批；
- 公共 Worker Pool 和 tenant mailbox。

## 10. 后续规划

### MVP-0.1

- 已完成：PWA thread 聚合、tool audit 展示、TeamTool 限流；
- 待补：真实 Qoder bridge Docker E2E。

### MVP-1

- 已完成：`team_delegate_task`、child Task、depth、读取/取消和 PWA task 关系；
- 待补：真实 Worker runtime 的 Secretary 汇总闭环 E2E。

### MVP-2

- 已完成：跨 Team Secretary↔Secretary 受限消息、federation link、MCP tool 和 PWA 管理；
- 待补：跨 Team Task 显式审批后转发；
- 公共 Worker Pool 继续不进入当前 MVP。
