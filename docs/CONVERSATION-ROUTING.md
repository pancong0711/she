# ConversationRoute：SHE 会话级 Agent 路由

> 日期：2026-12-09
> 状态：Slice 1 后端主路径已实现
> 关联：`docs/GATEWAY.md`、`docs/20261209-规划-真正FlatTeam与动态Agent管理.md`

## 1. 目标

Connector 只负责平台消息接入，不再永久拥有某个 Agent。SHE 通过
`ConversationRoute` 决定一条外部会话下一条消息交给哪个 Agent、复用哪个
AgentSession。

```text
Feishu / DingTalk Bot
  → Connector
  → gateway.v1
  → SHE ConversationRoute
  → activeAgentId / activeAgentSessionId
  → TaskSubmissionService
  → AgentSession / Task
```

## 2. 数据模型

```ts
interface ConversationRouteView {
  connectorId?: string
  conversationKey: string
  topicId: string
  activeAgentId: string
  activeAgentSessionId?: string
  selectedBy: { kind: 'user' | 'system' | 'policy'; id?: string }
  updatedAt: number
}
```

主键为 `(connectorId, conversationKey)`。同一 conversation 的 route 切换不会删除
旧 AgentSession。

SQLite 表：

```text
conversation_routes
  connector_id
  conversation_key
  topic_id
  active_agent_id
  active_agent_session_id
  selected_by_kind
  selected_by_id
  updated_at
```

## 3. 路由优先级

1. `ConversationRoute` 存在且有效：使用 active Agent/Session；
2. 没有 route：使用 Connector 的 `defaultAgentId`；
3. 兼容旧 registry：回退读取 `agentId`；
4. 仍无有效路由：fail-closed，不落到宿主默认 Agent 或 OpenCode。

Gateway 普通消息在 TaskSubmission 成功后会写回 route。第一次消息负责建立
conversation → Topic → AgentSession 的绑定，后续消息复用 active route。

## 4. HTTP API

```http
GET /v1/conversations/:conversationKey/route?connectorId=...
PUT /v1/conversations/:conversationKey/route?connectorId=...
```

PUT 示例：

```json
{
  "topicId": "topic-1",
  "agentId": "sandbox:sbx-b:opencode",
  "agentSessionId": null,
  "selectedBy": { "kind": "user", "id": "owner" }
}
```

规则：

- Topic 必须 active；
- Agent 必须已注册、enabled、具备 `agent.prompt`；
- `agentSessionId` 必须属于同一 Topic 和 Agent；
- 切换到另一个 Agent 时默认清空旧 AgentSession；
- 只有有权限的用户/本地控制面可以写。

## 5. Gateway 命令

```text
/agent <agent-id>       切换当前 conversation 的 active Agent
/agent new <agent-id>   切换并创建新的 AgentSession
```

当前单用户 Connector 模型下：

- Connector 可配置 `groupId`、`defaultAgentId`、可选 `ownerActorId`；
- `ownerActorId` 存在时，只有匹配的外部 actor 可以执行 `/agent`；
- 未配置 `ownerActorId` 时按 legacy 单用户 Connector 处理；
- Group 必须存在且 enabled，默认 Agent 必须是 Group 的 enabled 成员。

## 6. Client / CLI

```ts
client.conversationRoute(connectorId, conversationKey)
client.putConversationRoute(connectorId, conversationKey, input)
```

```bash
she conversation route <conversation-key> [--connector <id>]
she conversation route set <conversation-key> --agent <agent-id> [--topic <id>] [--session <id>]
```

## 7. 审计与兼容

每次有效 route 变化写 `conversation_route.changed`：

- connectorId / conversationKey / topicId；
- previousAgentId / activeAgentId / activeAgentSessionId；
- selectedByKind / selectedById。

旧 Connector `agentId` 作为 `defaultAgentId` 的 legacy alias 保留一个兼容周期。
历史 Topic、AgentSession、Task 不改写。
