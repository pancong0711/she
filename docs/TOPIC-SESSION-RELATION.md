# Topic、AgentSession 与 Task 的关系

> 日期：2026-11-30（2026-12-23 Topic 降级 Phase 4.1d 后更新）
> 关联：`docs/TOPIC-CENTRIC-MANAGEMENT-MODEL.md`、`docs/TOPIC-MANAGEMENT-API.md`、`docs/20261223-Topic降级-Phase3.3-ChatWorkspace入口与Tag命令.md`
> 注：Topic 已降级为可选归类标签；AgentSession 与 Task 的硬范围是 Workspace/Team/TaskTree，Session 查询主键是 `workspaceId` / `agentSessionId`。新写入未选标签时 `topicId` 为空，不再写隐藏占位。

## 1. 结论

Topic **不保存单个 `sessionId`**。一个 Topic 可以关联多个 AgentSession：

```text
ConversationRoute(connectorId, conversationKey)
        ↓ 可选 topicId 标签
      Topic 1 ───── N AgentSession
                       ↓
                     Task
```

ConversationBinding 仅保留为显式外部入口映射；它不再自动创建或解析 Topic。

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
  title
  status
  description?
  defaultAgentId?
  tags?
  createdAt / updatedAt / lastActiveAt
}
```

`defaultAgentId` 只决定默认 Agent，不决定默认 Session。`displayNo/workspaceKey/activeTaskId/concurrencyPolicy` 已在 Phase 4.1c 删除，`conversationKey` 已在 Phase 4.1d 删除；Topic 只保留标签元数据。

### AgentSession

```ts
AgentSession {
  id                 // SHE 内部 session id
  topicId?           // 可选 Topic 标签；不为空时仅作归类/显示
  workspaceId?       // 硬项目/文件范围（新写入优先）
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
  topicId?           // 可选 Topic 标签快照
  workspaceId?       // 硬项目/文件范围
  teamGroupId?       // Team 协作范围
  agentId?
  agentSessionId
  sessionMode?: 'new' | 'reuse' | 'resume'
  ...
}
```

Task 的 `agentSessionId` 是不可变历史事实；不会因为 Topic 以后选择另一个默认 session 而改变。Topic 标签也不再参与 Task 的执行、权限或队列判断。

## 3. 写入流程

PWA Chat 提交：

```ts
{
  request,
  workspaceId: 'workspace-1',       // 硬范围
  topicId?: 'topic-optional-tag',   // 可选标签
  agentId,
  agentSessionId?: string,
  sessionMode: 'new' | 'reuse' | 'resume'
}
```

`TaskSubmissionService`：

1. 优先按显式 `workspaceId` / `teamGroupId` / `parentTaskId` 解析硬范围；`topicId` 仅作可选标签；
2. `conversationKey`-only 不再自动创建 Topic，也不作为执行范围；缺少 Workspace/Topic 标签/Team/TaskTree 时拒绝提交。Workspace/Team 范围未选标签时保存 `topicId = null`；
3. 校验显式 `agentSessionId` 优先属于同一 Workspace，只有双方都无 Workspace 时才用 Topic 标签作 legacy fallback；
4. 没有显式 session 时：
   - `new`：创建新的 AgentSession；
   - `reuse` / `resume`：优先按 `(agentId, workspaceId)` preference 与 Workspace 内 session 选择，旧 Topic preference 仅作 fallback；
5. 创建 Task 并写入 `workspaceId/teamGroupId + agentSessionId`，以及可选的 `topicId` 标签。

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
GET /v1/sessions?conversationKey=...          # 经 ConversationRoute 解析 Workspace/Session
GET /v1/tasks/:id
```

`TopicDetailView.sessions` 是 Topic 下的 AgentSession 列表。
Task detail 同时返回 Task 和其 `agentSessionId` 对应的 AgentSession。

## 5. PWA 当前行为（2026-12-23 更新）

- Chat 主入口为 Workspace：`#/chat/<workspaceId>`，顶部提供 Workspace 选择/新建与可选 Topic 标签；
- Session 按 Workspace 加载，自动选择当前 Agent 最近的未关闭 Session；
- 提交任务发送 `workspaceId` + 可选 `topicId` 标签；未选标签时 `topicId` 为空（SQLite `NULL`），不创建用户可见或隐藏占位 Topic；
- 旧 `#/chat/<topicId>` 深链仍兼容：Topic id 被解释为可选标签，并尝试从历史 Session 恢复 Workspace；
- Topics 页面保留标签管理与“在 Chat 中继续”（会把已知 `session.workspaceId` 一并传入）；
- Chat 消息会显示 task、workspace、可选 tag、session id；
- Gateway 会话可使用 `/tag [<topic-id>|clear|list]` 调整可选标签；`/tag clear` 写空标签并保留 Workspace/Session，标签不改变执行/权限边界。

## 6. 持久化 preferred session

SQLite schema v7 增加 legacy 表：

```text
topic_agent_session_preferences
  topic_id
  agent_id
  session_id
  updated_at
  PRIMARY KEY(topic_id, agent_id)
```

v32 起新增 Workspace 维度权威 preference：

```text
agent_session_preferences
  agent_id
  workspace_id
  session_id
  updated_at
  PRIMARY KEY(agent_id, workspace_id)
```

规则：

- 每个 `(agentId, workspaceId)` 最多一个 preferred session，是 Workspace 范围的首选键；
- 旧 `(topicId, agentId)` preference 在带 Topic 标签的 legacy 任务上继续双写/回退读取；
- 每次任务解析出实际 session 后，会更新对应的 workspace preference；仅当 Task 带 Topic 标签且 Session 的 `topicId` 仍等于该 Topic 时才同时写 legacy key，避免软标签改标签后写出不满足 Topic/Agent/Session 触发器的偏好行；
- `sessionMode=reuse/resume` 且未显式指定 session 时，优先使用 preference；
- preference 失效或状态不满足时，回退到同一 Workspace + Agent 最近的 session（legacy fallback 才用 Topic + Agent）；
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
