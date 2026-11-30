# Topic、AgentSession 与 Task 的关系

> 日期：2026-11-30
> 关联：`docs/TOPIC-CENTRIC-MANAGEMENT-MODEL.md`、`docs/TOPIC-MANAGEMENT-API.md`

## 1. 结论

Topic **不保存单个 `sessionId`**。一个 Topic 可以关联多个 AgentSession：

```text
ConversationBinding(conversationKey)
        ↓
      Topic 1 ───── N AgentSession
                       ↓
                     Task
```

原因：

- 一个 Topic 可以同时使用多个 Agent；
- 同一 Agent 也可以有多个独立 session；
- Task 必须保存它实际使用的 session，避免“以后切换默认 session 改坏历史记录”；
- OpenCode 等 agent 还有自己的原生 session id，需要另外保存。

## 2. 数据结构

### Topic

```ts
Topic {
  id
  conversationKey
  defaultAgentId?
  concurrencyPolicy
  ...
}
```

`defaultAgentId` 只决定默认 Agent，不决定默认 Session。

### AgentSession

```ts
AgentSession {
  id                 // SHE 内部 session id
  topicId            // 必填；session 永远属于一个 Topic
  agentId            // 具体 Agent 实例
  adapterId
  sandboxName?
  externalSessionId? // OpenCode/Qwen/Kimi 等原生 session id
  state
  lastTaskId?
  ...
}
```

### Task

```ts
Task {
  topicId
  agentId?
  agentSessionId
  sessionMode?: 'new' | 'reuse' | 'resume'
  ...
}
```

Task 的 `agentSessionId` 是不可变历史事实；不会因为 Topic 以后选择另一个默认 session 而改变。

## 3. 写入流程

PWA Chat 提交：

```ts
{
  request,
  conversationKey: 'pwa:local',  // 或 topicId
  agentId,
  agentSessionId?: string,
  sessionMode: 'new' | 'reuse' | 'resume'
}
```

`TaskSubmissionService`：

1. 按 `topicId` 或 active `conversationKey` 找到 Topic；
2. 没找到 Topic 时创建 Topic 和 ConversationBinding；
3. 校验显式 `agentSessionId` 属于该 Topic 且属于该 Agent；
4. 没有显式 session 时：
   - `new`：创建新的 AgentSession；
   - `reuse` / `resume`：选择该 Topic + Agent 最近的 session；
5. 创建 Task 并写入 `topicId + agentSessionId`。

Worker 执行时：

1. TaskRunner 读取 `task.agentSessionId`；
2. 找到 SHE AgentSession；
3. 如果有 `externalSessionId`，调用 agent adapter 的 `resumeSession`；
4. 如果没有，创建原生 session，并把 `externalSessionId` 回写到 AgentSession。

## 4. 查询 API

```text
GET /v1/topics/:id
GET /v1/sessions?topicId=...
GET /v1/sessions?agentId=...&conversationKey=...
GET /v1/tasks/:id
```

`TopicDetailView.sessions` 是 Topic 下的 AgentSession 列表。
Task detail 同时返回 Task 和其 `agentSessionId` 对应的 AgentSession。

## 5. PWA 当前行为

- Topics 页面显示 Topic 下 sessions；
- Topic 行和详情提供“在 Chat 中继续”；
- Chat 深链使用 `#/chat/:topicId`；
- Chat 打开某个 Topic 时使用 `topicId` 提交任务；
- 没有 Topic 深链时仍使用 `conversationKey=pwa:local`；
- Chat 会自动选择该 Topic + Agent 最近的未关闭 session；
- 用户仍可显式选择“新建 session”；
- Chat 消息会显示 task、topic、session id。

## 6. 持久化 preferred session

SQLite schema v7 增加：

```text
topic_agent_session_preferences
  topic_id
  agent_id
  session_id
  updated_at
  PRIMARY KEY(topic_id, agent_id)
```

规则：

- 每个 Topic + Agent 最多一个 preferred session；
- trigger 强制该 session 必须属于同一个 Topic 和 Agent；
- 每次任务解析出实际 session 后，会更新 preference；
- `sessionMode=reuse/resume` 且未显式指定 session 时，优先使用 preference；
- preference 失效或状态不满足时，回退到该 Topic + Agent 最近的 session；
- 新建 session 后，preference 指向新 session；
- 历史 Task 的 `agentSessionId` 永不因 preference 更新而改变。

`TopicDetailView` 通过可选字段暴露：

```ts
preferredSessions?: readonly TopicAgentSessionPreferenceView[]
```

PWA Chat 打开 Topic 深链时会读取 preference；Topics 详情页也会显示：

```text
preferred: agent-id → session-id
```

## 7. 后续改进

- `#/chat/:topicId/session/:sessionId` 更细深链；
- session rename/archive；
- session resume 失败时新建 session 的显式提示；
- 同一 session 的并发 lane 测试。
