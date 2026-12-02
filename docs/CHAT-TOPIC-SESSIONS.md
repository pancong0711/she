# Topic、AgentSession 与 Chat 会话模型

> 日期：2026-12-02
> 状态：PWA Chat / Topics / History 已按该模型调整；OpenCode interactive question smoke 已覆盖。

## 1. 领域层级

```text
Topic（项目）
  ├─ ConversationBinding（外部频道映射）
  ├─ AgentSession A（OpenCode / agent instance / sandbox）
  │    ├─ Task 1 → user.message + agent deltas + turn end
  │    └─ Task 2
  └─ AgentSession B（另一个 agent，可能使用另一个 sandbox）
       └─ Task 3
```

- **Topic** 是工作项目容器，不是单条聊天线程。
- **AgentSession** 是一个独立、可持续的 agent 对话上下文。
- **Task** 是某个 session 下的一次操作/回合。
- **Event** 是 Task/Topic 的底层持久化事件，用于审计、回放和历史重建。

不同 session 的上下文、消息和 agent 原生 session 不共享。

## 2. 并发规则

`Topic.concurrencyPolicy` 决定跨 Task 的 lane：

| policy | 行为 |
|---|---|
| `serial` | 整个 Topic 同时只执行一个 task |
| `per-agent` | 同一 agent 串行，不同 agent 可并行 |
| `per-session` | **推荐**；同一 session 串行，不同 session 并行 |
| `parallel` | 每个 task 独立 lane，仅适合无写入冲突场景 |

无论 policy 如何，TopicQueue 仍强制同一 AgentSession 不会同时运行两个 prompt。

PWA Chat 在 Topic 仍为 `serial` 时显示提示和“切换为 per-session”按钮；已有 Topic 不会被静默改变策略。

## 3. Chat UI

### Topic session 列表

选中 Topic 后，Chat 顶部显示该 Topic 下所有 AgentSession：

- 来自不同 Agent 的 session 同列展示；
- 每个 session 使用由 session id 稳定派生的色相（dot + 左边框 + 背景）；
- 显示 agent、state、session id、最后活动时间；
- 未读事件在 session 上显示 badge；
- 点击 session 会切换消息区，并加载该 session 的 transcript；
- “新建 session”清空当前 session，下一条消息创建新的 AgentSession。

Topics 页面的 session 列表同样使用颜色区分，并提供“进入会话”按钮，直接打开 Chat 中对应 session。

### 消息隔离

Chat 不再使用一个全局 `messages` 数组混合所有 session：

- 切换 session 时从 `/v1/sessions/:id/messages` 加载该 session 历史；
- 实时事件通过 `agentSessionId` 路由到对应 session；
- 非当前 session 的实时事件只增加 unread badge，不插入当前消息区；
- tool/interaction 消息同样带 task/session 归属。

## 4. Session transcript API

```http
GET /v1/sessions/:sessionId/messages?limit=200
```

返回：

```ts
{
  session: AgentSessionView,
  tasks: GatewayTaskSnapshot[],
  messages: SessionMessageView[]
}
```

消息来源：

- `task.user_message`：TaskRunner 在 prompt 启动前持久化完整用户请求；
- `task.agent_event`：text/tool/interaction；
- `task.status_changed`：失败的 task 生成 system 消息；
- 成功完成生成 system “任务完成”；
- 旧 task 没有 durable user event 时使用 `requestExcerpt` fallback。

transcript 是 event store 的只读投影，不是第二份可变聊天数据库。

## 5. Agent 交互式提问

OpenCode 的 `question` tool 会产生 pending form，而不是普通 assistant 文本：

```text
POST /api/session/:id/prompt
→ active = running
→ assistant content contains tool(question)
→ GET /api/session/:id/form returns pending form
→ form 回复前 session 保持 running
```

SHE 现在：

- OpenCode adapter 每 250ms 轮询 active/messages/forms；
- 将 form 映射为 `interaction-request` AgentEvent；
- 通过 `task.agent_event` 持久化，并实时映射为 gateway
  `interaction.requested`；
- PWA Chat 渲染 select/text 字段和“提交回答”按钮；
- 回复调用：

```http
POST /v1/sessions/:sessionId/interactions/:interactionId/reply
{
  "answer": { "q0": "Yes, continue" }
}
```

control-plane 将 reply 转发到 OpenCode form reply endpoint，OpenCode 在同一 turn
中继续执行。

未解决问题：

- 当前 PWA 表单渲染重点覆盖 text/single-select；多选/自定义校验仍待补；
- permission request 与 question form 使用相近但不完全相同的 OpenCode API，后续需
  统一成同一 interaction 处理器。

## 6. 关键修复：stale outcome 导致提前“任务完成”

OpenCode 复用 session 时，新 prompt 刚提交、执行尚未开始时，短时间可能仍暴露上一轮的
`outcome: succeeded` 和空 active map。旧 adapter 会误判为当前 turn 已完成，造成：

- Chat 显示“任务完成”；
- agent 实际仍在 running；
- 后续 assistant question 没有归入当前 task。

新适配器在 `prompt` 后必须观察到以下之一才开始接受 terminal outcome：

- prompt API 返回的新 user message id 出现在 message list；
- 出现新的 message id；
- active session 进入 running。

同时只读取 prompt user message 之后的 assistant 内容，避免把上一轮文本重复到新回合。

## 6.1 清空 Chat 历史

Chat 的“清空历史”不是删除 Task/Event 审计数据，而是写入一个每个 session 独立的
transcript 投影边界：

```text
AgentSession.metadata.historyClearedAt = epochMs
```

- `DELETE /v1/sessions/:id/messages`：清空一个 session 的 Chat 投影；
- `DELETE /v1/topics/:id/messages`：对该 Topic 下所有 session 设置清空边界；
- 清空后 transcript 只显示 `occurredAt > historyClearedAt` 的事件；
- Task、Event、Artifact、AgentSession、sandbox 和 registry 均保留；
- History 页面仍可查看完整 Task/Event 历史；
- Topic/Session 页面与 Chat 都提供二次确认的清空按钮。

清空后的 session 仍可继续发送消息；新事件按正常方式进入 transcript。

## 6.2 消息滚动

Chat 消息窗口默认定位到最新消息：

- 打开/切换 session 后滚动到底部；
- 用户位于底部附近时，新消息和流式 delta 自动跟随；
- 用户向上滚动阅读历史时，停止自动跟随并显示“跳到最新消息”按钮；
- 点击按钮或滚回底部后恢复自动跟随。

## 7. Verification

```sh
pnpm build
SHE_E2E_AGENT_IDS=opencode \
SHE_E2E_AGENT_BASE_IMAGE=docker.1panel.live/library/node:24-bookworm \
SHE_E2E_KEEP=1 node scripts/e2e-agent-images.mjs
SHE_E2E_OPENCODE_IMAGE=she-agent-opencode:e2e-latest pnpm e2e:opencode-interaction
```

Real OpenCode `2.4.2` smoke verifies:

- question tool creates a pending form while session remains `running`;
- form options/fields are exposed;
- reply removes the pending form;
- the same turn resumes and finishes with assistant text;
- session outcome becomes `succeeded`.

Unit/integration coverage additionally verifies stale reused-session outcome
handling, interaction event mapping, transcript reconstruction and reply routing.

## 8. History 页面

PWA 将 Tasks 与 Events 合并为一级 `History`：

- Tasks tab：人类可读的操作状态、session、sandbox、artifacts、cancel/retry；
- Events tab：同一批持久化 domain events 的底层 JSON 视图。

深层链接兼容：

- `#/tasks/:taskId` 仍打开 History/Tasks 详情；
- `#/events` 仍打开 History/Events。
