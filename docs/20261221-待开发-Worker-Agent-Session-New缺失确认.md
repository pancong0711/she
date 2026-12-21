# 待开发：Worker Agent 缺少 `/session new` 功能确认

> 日期：2026-12-21
> 状态：已实现（2026-12-21）；原问题确认与修复建议保留供审计
> 范围：Gateway 命令、User Connector、Direct Worker Agent、ConversationRoute / Topic / AgentSession 解析
> 关联文档：
> - `docs/GATEWAY.md`
> - `docs/CONVERSATION-ROUTING.md`
> - `docs/20261211-说明-AgentGroup命令与聊天会话语义.md`
> - `docs/20261214-任务-Connector访问模型简化与术语统一.md`
> - `docs/TASKS.md`
>
> 说明：本文只做问题确认、根因定位与修复建议，不包含代码修改。

## 1. 结论

`/session new` 命令本身存在，但**在 User Connector 绑定的 Direct Worker Agent 场景下不可用**。

用户已经与该 Worker Agent 正常收发过消息后，再发送：

```text
/session new
```

仍会得到：

```text
No active Topic for this conversation. Send a normal message first.
```

同一路径下 `/new`、`/session`、`/session use <id>`、`/session resume <id>` 也会失败。

这不是 Worker Agent runtime 缺少 ACP `session/new` 能力，也不是 PWA 缺少新建 Session 能力，而是 **Gateway 命令链路没有使用 User Connector 的 principal-scoped conversation key**。

## 2. 复现条件

1. 创建 User Connector（`accessRole: 'user'`，`accessMode: 'allowlist' | 'open'`）。
2. 将该 Connector 绑定到 Direct Worker Agent（默认 Agent 不具备 Team Coordinator 能力）。
3. 外部用户通过该 Connector 向 Worker Agent 发送一条普通消息，确认任务创建成功。
4. 在同一平台会话中发送 `/session new` 或 `/new`。

预期：为当前 Topic + Worker Agent 创建新的 AgentSession，并设为 active。

实际：返回 `No active Topic for this conversation. Send a normal message first.`。

## 3. 代码证据

### 3.1 `/session new` 命令入口存在

`apps/control-plane/src/command-service.ts:541-544`：

```ts
if (args === 'session' || args === 'sessions' || args === 'session list') return this.sessionCommand(command, renderId, 'list')
if (args === 'session new' || args === 'new') return this.sessionCommand(command, renderId, 'create')
if (args.startsWith('session use ')) return this.sessionCommand(command, renderId, 'use', args.slice('session use '.length).trim())
if (args.startsWith('session resume ')) return this.sessionCommand(command, renderId, 'resume', args.slice('session resume '.length).trim())
```

`sessionCommand` 最终调用注入的 `agentSessions.create(command)`（`command-service.ts:897`）。

命令分发层没有对 `access.kind === 'user'` 做显式拒绝；与之对照，`/agent new` 对普通 user 是明确 forbidden 的（`command-service.ts:527-529`）。

### 3.2 User Connector 的 Topic key 是 principal-scoped

`apps/control-plane/src/connector-access.ts:10-25`：

```ts
export function connectorConversationKey(input: {
  readonly connectorId: string
  readonly conversationId: string
  readonly access: GatewayAccessContext
}): string {
  if (input.access.kind !== 'user') return input.conversationId
  return [
    'connector',
    encodeURIComponent(input.connectorId),
    'user',
    encodeURIComponent(input.access.principalId),
    'conversation',
    encodeURIComponent(input.conversationId),
  ].join(':')
}
```

`resolveBoundConnectorRoute` 在 `apps/control-plane/src/main.ts:1023` 使用该函数生成 `conversationKey`。因此同一平台会话中不同 user 的 Topic 分别以：

```text
connector:<connectorId>:user:<principalId>:conversation:<conversationId>
```

建立。

### 3.3 User Connector 正常不会写 ConversationRoute

普通消息提交路径 `apps/control-plane/src/main.ts:1829`：

```ts
if (route.agentId !== undefined && route.agentId.trim() !== '' && (!('access' in route) || route.access?.kind !== 'user')) {
  await conversationRouteService.remember({ ... })
}
```

命令任务回写 `rememberCommandTask` 同样跳过 user（`main.ts:1795-1799`）。

同时，`resolveBoundConnectorRoute` 对 user principal 不读取 active route（`main.ts:1017-1025`），只有 owner 路由会读取 `conversationRouteService.get(connectorId, conversationId)`。

因此，对 User Connector 来说，实际事实源是：

```text
principal-scoped conversationKey -> Topic
```

而不是：

```text
ConversationRoute(connectorId, raw conversationId)
```

### 3.4 Session 命令仍按原始 conversation.id 查找

`apps/control-plane/src/main.ts:1143-1158`：

```ts
const sessionTargetForCommand = async (command) => {
  const connectorId = command.connectorId?.trim() || undefined
  const route = await conversationRouteService.get(connectorId, command.conversation.id)
  const bound = await resolveBoundConnectorRoute(command)
  const agentId = route?.activeAgentId ?? bound?.agentId?.trim()
  const topicId = route?.topicId ?? (await store.topics.findActiveByConversation(command.conversation.id))?.id
  ...
}
```

这里存在三个错位：

1. `conversationRouteService.get` 使用原始 `command.conversation.id`；
2. `store.topics.findActiveByConversation` 也使用原始 `command.conversation.id`；
3. `resolveBoundConnectorRoute` 返回的 `bound.conversationKey` 被丢弃，没有参与查找。

对 User Connector 而言：

- ConversationRoute 没有记录；
- Topic 的 `conversationKey` 是 principal-scoped，不等于原始 `conversation.id`；
- 所以 `topicId` 恒为 `undefined`。

`requireSessionTarget` 随即抛出：

```text
No active Topic for this conversation. Send a normal message first.
```

### 3.5 写路径同样使用错误的 key

即使只修复查找，`sessionCommands.create/use/resume` 仍以原始 `command.conversation.id` 写入 route：

- `apps/control-plane/src/main.ts:1231`（create）
- `apps/control-plane/src/main.ts:1252`（use）
- `apps/control-plane/src/main.ts:1271`（resume）

例如：

```ts
await conversationRouteService.switch(target.connectorId, command.conversation.id, {
  topicId: target.topic.id,
  agentId: target.agent.id,
  agentSessionId: session.id,
  ...
})
```

这会把 User Connector 的会话路由写到 `(connectorId, raw conversationId)` 下，不同 user 共用同一 key，既不能生效，也有跨用户路由串线风险。

### 3.6 新建 Session 不会更新 user 侧实际使用的 preference

`/session new` 的语义依赖 ConversationRoute 的 `activeAgentSessionId`：

- owner 路径：`resolveBoundConnectorRoute` 会读取 owner active route，把 `agentSessionId` 传给普通消息提交；
- user 路径：`resolveBoundConnectorRoute` 忽略 ConversationRoute，`submitMessage` 也不传 `agentSessionId`，TaskSubmission 继续按 `TopicAgentSessionPreference` 复用旧 session。

而 `sessionCommands.create` 没有写 `TopicAgentSessionPreference`。因此即使补齐 key 查找，如果不同时修正 user 路径的 session 选择，新 Session 仍不会成为下一条消息的实际执行 Session。

## 4. 影响矩阵

| 场景 | 当前结果 | 说明 |
|---|---|---|
| User Connector + Direct Worker Agent：`/session new` / `/new` | 失败 | `topicId` 解析不到，报无 active Topic |
| User Connector + Direct Worker Agent：`/session` / `/session list` | 失败 | 同一 `sessionTargetForCommand` 路径 |
| User Connector + Direct Worker Agent：`/session use` / `/session resume` | 失败 | `requireSessionTarget` 先失败 |
| User Connector + Direct Worker Agent：`/agent new` | forbidden | 命令层明确禁止普通 user 切换 Agent |
| Owner Connector：`/connect <worker>` 后 `/session new` | 正常（按当前代码） | owner Topic key 为原始 conversationId，且 route 已写入 |
| PWA Chat：选择 Worker Agent 后“新建 session” | 正常 | 走 TaskSubmission `sessionMode='new'`，不经过 Gateway `/session new` |
| Team `delegate_task` 给 Worker | 正常创建新 Session | `team-tool-service.ts:911` 固定 `sessionMode: 'new'` |
| Worker Agent 自己调用 `/session new` | 不适用 | `/session new` 是聊天命令，不是 Team MCP 工具；Worker 无自建 Session 工具 |
| 各 Agent Runtime 的 ACP `session/new` | 支持 | 共享 `AcpSessionBackend` / 各 adapter backend 实现 |

## 5. 根因拆解

| 编号 | 根因 | 位置 |
|---|---|---|
| R1 | Session 命令查找 Topic/Route 未使用 `resolveBoundConnectorRoute` 的 scoped `conversationKey` | `main.ts:1143-1158` |
| R2 | Session create/use/resume 写 ConversationRoute 仍使用原始 `command.conversation.id` | `main.ts:1231,1252,1271` |
| R3 | User Connector 的普通消息会话选择不读取 ConversationRoute，且 `/session new` 不更新 preferred session | `main.ts:1017-1025,1829`；`main.ts:1192-1238` |
| R4 | 产品权限语义未收口：要么允许 user 管理自己的 Session，要么明确拒绝并给出可理解提示，不能继续返回误导性的“先发普通消息” | `command-service.ts:832-907` |

## 6. 修复建议

### 6.1 传递 scoped conversationKey（P0）

- 让 `sessionCommand` / `GatewayAgentSessionCommands` 接收解析后的 `conversationKey`，或在控制面 session 命令实现中统一调用 `resolveBoundConnectorRoute` 并复用其 `conversationKey`。
- `sessionTargetForCommand` 必须按 scoped `conversationKey` 查询 active Topic 和 ConversationRoute，禁止对 user principal 使用裸 `command.conversation.id`。

### 6.2 写路由统一使用 scoped key（P0）

- `sessionCommands.create/use/resume` 的 `conversationRouteService.switch` 使用同一个 scoped key。
- 若决定 User Connector 继续不持久化 ConversationRoute，则必须改为更新 `TopicAgentSessionPreference`，并让普通消息解析同一 preferred session；不能出现“写 route 但消息不读”的半套状态。

### 6.3 明确 user 会话语义（P0 产品决策）

两种可选方案：

- **方案 A：允许 user 管理自己的 Session**
  - `/session`、`/session new`、`/session use`、`/session resume` 均按 scoped key 工作；
  - 不同 user 的 Topic / Session / route 严格隔离；
  - user 不能访问其他 principal 或 owner 的 session id。
- **方案 B：Session 管理仅 owner 可用**
  - 在命令层对 user 返回明确的 `forbidden` 文案；
  - 同时在帮助/可用命令列表中不再向 user 暴露 `/session new`；
  - 避免当前这种“命令存在但一定失败”的误导状态。

建议优先方案 A，因为 Gateway 会向外部 user 展示该命令且 user 确实可能需要在长对话中开启新上下文；若选择方案 B，应在帮助和 Connector 文档中明确标注。

### 6.4 审计与安全（P0）

- User Connector 下任何 `ConversationRoute` / Session 操作必须附带 principal 隔离 key，禁止写入 `(connectorId, raw conversationId)` 这种跨用户共享键。
- `/session use` / `/session resume` 必须校验目标 Session 的 `topicId` 与 `agentId` 属于当前 scoped Topic 和绑定 Agent，防止枚举其他用户 session id。
- 增加审计字段：`connectorId`、`principalId`、scoped `conversationKey`、`agentSessionId`、`action`。

## 7. 需要补充的测试

1. **控制面集成测试（关键）**
   - 两个 user 共用同一 User Connector：normal message 各自建立独立 Topic；
   - user A `/session new` 成功，且新 Session 属于 A 的 Topic；
   - user B `/session new` 创建自己的 Session，不串到 A；
   - user B 使用 A 的 session id 执行 `/session use` 被拒绝；
   - `/session new` 后下一条普通消息实际进入新 Session，而非旧 preferred Session。
2. **Command service 单元测试**
   - 带 user access + scoped conversationKey 的 `/session`、`/session new`、`/new`、`/session use`、`/session resume`；
   - owner 路径回归不变。
3. **权限语义测试**
   - 若采用方案 B，断言 user 收到明确 forbidden，且帮助中不展示 `/session new`。
4. **回归测试**
   - Owner Connector `/connect` 到 Worker Agent 后 `/session new` 仍正常；
   - PWA Chat 新建 Session 与 Team `delegate_task` 新 Session 不受影响。

## 8. 验收标准

1. User Connector 的 Direct Worker Agent 在发送过普通消息后，`/session new` 与 `/new` 可创建属于当前 user + 当前 Topic + 该 Worker Agent 的新 AgentSession；
2. 后续普通消息确实使用新 active Session；
3. `/session` 可列出当前 user 的 Session 并标记 preferred；
4. 两个 user 之间无法通过 `/session use` / `/session resume` 互相访问 Session；
5. 不再出现误导性的 `No active Topic ... Send a normal message first`；
6. Owner Connector、PWA、Team delegation 路径无回归。

## 9. 非目标

- 不修改各 Agent Runtime 的 ACP `session/new` 实现；
- 不改变 PWA Chat 的 `sessionMode=new` 语义；
- 不在本次实现 Team Worker 自建 Session 的工具；
- 不引入新的底层 Grant 类型。

## 10. 待确认

1. User Connector 的普通 user 是否应被允许执行 Session 管理（方案 A / 方案 B）；
2. 若允许，是否需要限制最大 session 数或对 `/session` 列表脱敏；
3. User Session 的新建/切换是否写审计事件及 PWA 是否展示。


## 11. 实现记录（2026-12-21）

本轮已按方案 A 落地并合并到主线：

- 新增 `apps/control-plane/src/gateway-session-commands.ts`，统一处理 `/session`、`/session new`、`/session use`、`/session resume`；
- User Connector 路径使用 principal-scoped `conversationKey` 查找 Topic，并将当前会话写入 `TopicAgentSessionPreference`，不再写 `ConversationRoute`；
- Owner 路径继续使用 `ConversationRoute`，保持既有行为；
- `/session use` 与 `/session resume` 校验目标 Session 的 `topicId`、`agentId` 与当前用户 scoped Topic，阻止跨用户 Session 枚举；
- `/session` 列表对 user 使用首选会话标记；
- 新增 `agent_session.command` 审计事件；
- 各 Session 创建入口初始状态调整为 `idle`，并修复未使用 Session 卡在 `starting` 导致无法恢复/关闭或阻塞 Coordinator 切换的问题；
- 命令提示中的 “Secretary Agent” 角色措辞改为中性 “Agent”；
- 新增 `apps/control-plane/tests/gateway-session-commands.spec.ts` 覆盖同 connector 多用户隔离、`/session new` 后下一条消息进入新 Session、owner 路由不变与审计事件。
