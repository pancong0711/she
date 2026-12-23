# Topic、AgentSession 与 Task 的关系

> 日期：2026-11-30（2026-12-23 Topic 降级后更新）
> 关联：`docs/TOPIC-CENTRIC-MANAGEMENT-MODEL.md`、`docs/TOPIC-MANAGEMENT-API.md`、`docs/20261223-Topic降级-Phase3.3-ChatWorkspace入口与Tag命令.md`
> 注：Topic 已降级为可选归类标签；AgentSession 与 Task 的硬范围是 Workspace，Session 查询主键是 `workspaceId` / `agentSessionId`。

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
GET /v1/sessions?workspaceId=...&agentId=...
GET /v1/sessions?topicId=...                  # 兼容：Topic 仅作标签筛选
GET /v1/tasks/:id
```

`TopicDetailView.sessions` 是 Topic 下的 AgentSession 列表。
Task detail 同时返回 Task 和其 `agentSessionId` 对应的 AgentSession。

## 5. PWA 当前行为（2026-12-23 更新）

- Chat 主入口为 Workspace：`#/chat/<workspaceId>`，顶部提供 Workspace 选择/新建与可选 Topic 标签；
- Session 按 Workspace 加载，自动选择当前 Agent 最近的未关闭 Session；
- 提交任务发送 `workspaceId` + 可选 `topicId` 标签；未选标签时使用迁移期隐藏占位，不自动创建用户可见 Topic；
- 旧 `#/chat/<topicId>` 深链仍兼容：Topic id 被解释为可选标签，并尝试从历史 Session 恢复 Workspace；
- Topics 页面保留标签管理与“在 Chat 中继续”（会把已知 `session.workspaceId` 一并传入）；
- Chat 消息会显示 task、workspace、可选 tag、session id；
- Gateway 会话可使用 `/tag [<topic-id>|clear|list]` 调整可选标签；标签不改变 Workspace/Session/权限。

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
