# Topic / Binding / AgentSession 管理 API

> 日期：2026-11-30（2026-12-23 Phase 4.1d 更新）
> 状态：Topic 降级为可选标签后的写 API
> 适用：PWA、CLI、AI client、后续 MCP

## 1. 原则

- Topic 是可选归类标签；项目/文件硬范围是 Workspace，执行上下文是 AgentSession，Task/TaskTree 承载任务树。
- 独立 Topic 不要求先有外部 conversation。
- ConversationBinding 是外部入口映射；同一 `conversationKey` 同时只能有一个 active binding。
- AgentSession 是 agent 在 Workspace 下的可恢复执行上下文；多个 Session 可带同一个可选 Topic 标签。
- 写入先经过 control-plane；PWA、CLI 不直接改 SQLite。
- 元数据写入产生 `topic.updated`、`conversation_binding.changed`、`agent_session.changed` 事件。
- 归档 Topic 只改变状态，不删除 task、artifact 或 session 历史。

## 2. HTTP 路由

所有路由走 companion 的 `/v1/*` 代理，响应格式：

```json
{ "ok": true, "value": {} }
```

错误格式：

```json
{ "ok": false, "error": { "code": "conflict", "message": "...", "retryable": false } }
```

### Topic

```text
GET    /v1/topics
POST   /v1/topics
GET    /v1/topics/:id
PATCH  /v1/topics/:id
POST   /v1/topics/:id/archive
```

创建请求：

```json
{
  "title": "论文项目",
  "description": "可选",
  "defaultAgentId": "opencode",
  "tags": ["research"]
}
```

`conversationKey`、`workspaceKey`、`concurrencyPolicy`、`displayNo` 均已从 Topic
合同移除；旧客户端发送会被忽略。创建 Topic 不再自动创建 ConversationBinding；
需要外部会话映射时请显式调用 `POST /v1/topics/:id/bindings`。

更新请求只发送需要修改的字段。`description`、`defaultAgentId`、`tags` 使用
`null` 清空：

```json
{
  "title": "新标题",
  "description": null,
  "defaultAgentId": "hermes",
  "status": "paused"
}
```

### Conversation bindings

```text
GET    /v1/topics/:id/bindings
POST   /v1/topics/:id/bindings
DELETE /v1/bindings/:bindingId
```

```json
{
  "conversationKey": "feishu:chat-1",
  "channel": "feishu",
  "displayName": "研究群",
  "externalChatId": "oc_xxx"
}
```

解绑是软解绑：`active=false`，历史 route/审计不删除。解绑后同一个
`conversationKey` 可以绑定到另一个 Topic。

### Agent sessions

```text
GET    /v1/topics/:id/sessions
POST   /v1/topics/:id/sessions
POST   /v1/sessions/:id/resume
POST   /v1/sessions/:id/close
```

```json
{
  "agentId": "opencode",
  "workspaceId": "workspace-1",
  "adapterId": "opencode",
  "sandboxName": "sbx-research",
  "workspaceKey": "default",
  "externalSessionId": "ses_xxx",
  "state": "idle"
}
```

安全规则：

- `busy` / `starting` session 不允许 close/resume；
- `closed` / `failed` session 可 resume 为 `idle`；
- 关闭 session 不删除历史 task；
- session 的 `externalSessionId` 是 adapter 原生 id，SHE 自己的 `id` 才是稳定主键。

## 3. 客户端

`@she/client` 对应方法：

```ts
await client.createTopic(input)
await client.updateTopic(topicId, patch)
await client.archiveTopic(topicId)
await client.createTopicBinding(topicId, input)
await client.unbindConversation(bindingId)
await client.createTopicSession(topicId, input)
await client.resumeAgentSession(sessionId)
await client.closeAgentSession(sessionId)
```

## 4. PWA

Topics 页现在支持：

- 新建 Topic（纯标签）；
- 修改标题、描述、默认 agent、标签与状态；
- pause / resume / archive；
- 添加/解绑 conversation；
- 创建 AgentSession；
- resume / close AgentSession。

所有操作完成后会重新加载 Topic 详情和列表 counts。

## 5. 后续

- Agent registry 与 route policy；
- 从 Topic 详情直接提交 task/cancel/retry；
- conversation binding 的默认 target 与 lastSeen 更新；
- schedule 写 API；
- MCP scoped tools。
