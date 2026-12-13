# 说明：AgentGroup 命令、Team MCP 与聊天会话语义

> 日期：2026-12-11
> 范围：`/help` 跨平台渲染、`/agent`、`/model agent`、TeamGroup 成员可见性、Chat/Task/Proposal/WorkTask 与 AgentSession 语义。

## 1. `/help` 换行与 Feishu/DingTalk 差异

### 结论

- 原问题是**渲染形态问题**，不是命令文本缺少 `\n`。
- DingTalk 的文本降级路径最明显：一个 `CardListBlock` 会被压平成一段 Markdown 文本，列表项之间的单个换行可能被平台 Markdown 渲染折叠。
- Feishu 走原生交互卡片路径，`CardListBlock` 会变成一个 `lark_md` 元素。通常比 DingTalk 可读，但仍依赖同一个 Markdown 元素内的换行解析。
- 本次改为：`/help` 按功能分类，并且**每个命令一个独立的 `text` block**。
  - Feishu 会为每个 block 生成独立的卡片元素；
  - DingTalk 文本降级会把 block 作为独立段落拼接。
- 因此这次修复对 Feishu 和 DingTalk 都生效。

### feishu4dsh 侧是否需要配合

本次 `/help`、`/agent`、`/model agent` 都只使用既有 `RenderIntent`：
- `card.text`；
- `card.blocks` 中的多个 text block；
- 不新增平台私有字段。

feishu4dsh 当前已有通用卡片渲染与文本降级逻辑，因此**本批不需要 connector 侧开发需求单**。后续若要做平台原生折叠/分栏/命令按钮，再单独提 connector 需求。

## 2. `/agent` 与 `/model agent`

已在 control-plane 增加：

```text
/agent
  列出当前 connector 绑定的 Secretary Agent 所属的启用 TeamGroup，
  以及每个 TeamGroup 的成员、角色和启用状态。

/model agent
  同样列出 TeamGroup 成员，并附带每个 Agent 当前配置的模型。
```

实现约束：

- 以 connector 绑定的 Secretary Agent 为入口；
- 通过 `AgentGroupRepository.listGroupsForAgent()` 找该 Agent 的 TeamGroup；
- 只显示 `kind=team && enabled=true` 的组；
- 一个 Secretary 属于多个 TeamGroup 时全部列出，按组名排序；
- 成员按 `secretary` 优先、再按 displayName 排序；
- 每个成员仍然单独一个卡片 text block，避免钉钉压平换行；
- `/model agent` 展示的是 `AgentInstanceView.model`，即该 Agent 在 SHE 中配置的默认模型；已有原生 session 的运行中模型仍可能来自 session metadata，后续可扩展为“session 实际模型”。

## 3. 同组 Agent 能否查看成员，以及为什么 leader 可能回答“没有其他成员”

### 能力上：可以

Team MCP 已提供：

```text
team_context
team_list_members
```

- `team_context`：返回当前 Agent 所属 TeamGroup、角色、memberCount、allowedActions、Topic/federation peers；
- `team_list_members`：返回指定 TeamGroup 的完整成员列表、角色、enabled、online、hasActiveSession。
- Secretary 和 Worker 都是 TeamGroup 成员，都可以调用这些只读工具；成员资格就是通信与查看边界。
- 实际注入的 actor 包含 `agentId/sessionId/promptId/taskId/topicId`，由 control-plane 在 host-mediated tool 调用时补齐。

### 哪些情况下 leader 会看不到成员

1. Connector 绑定的 Agent 与 PWA TeamGroup 中加入的 Agent 不是同一个 `agentId`；
2. 当前 Agent 不在该 TeamGroup，或 TeamGroup 被归档/禁用；
3. 该 Agent runtime 没有启用 host-mediated Team MCP（OpenCode / Qwen sidecar / dsh sidecar / Qoder bridge 的支持情况不同）；
4. 模型没有调用 `team_context` / `team_list_members`，而是仅凭上下文猜测；
5. 工具调用失败但错误没有回显给用户。

排查入口：

- PWA Teams 页面审计时间线查看 `team_tool.invoked` / `team_tool.failed`；
- 若没有任何 tool audit，说明模型没有实际调用工具；
- 若有失败记录，按 `errorCode/error` 检查 membership、runtime tool capability 或 Topic 约束；
- 新增 `/agent` 命令可直接从 SHE 读取权威成员列表，不依赖模型是否调用工具。

### 已知 runtime 差异与当前兜底

- OpenCode / Qwen sidecar / dsh sidecar / Qoder bridge 已有 host-mediated Team MCP 接线。
- dsh-web-service 的 HTTP API 当前没有 MCP 注入面，因此 dsh-web 不能直接调用 `team_*` 工具。
- 为避免这类 Agent 在回答“同组有哪些 Agent”时凭空说没有成员，TaskRunner 增加 host prompt context：
  - control-plane 在 agent prompt 前注入只读 TeamGroup 成员摘要；
  - 这段上下文不写入用户消息/transcript，不改变 Task 文本；
  - 只包含该 Agent 实际所属的启用 TeamGroup；
  - Team 消息、任务委派和审批仍要求 runtime 具备对应的 `team_*` MCP 工具。

## 4. 用户消息为什么变成 Task，以及 Chat/Proposal/WorkTask 当前设计

### 当前实际链路

普通 connector 消息：

```text
GatewayMessageEvent
  -> TaskSubmissionService.submit(sessionMode=reuse)
  -> Task（一次 agent turn）
  -> AgentSession.prompt()
  -> task events / task report
```

因此当前实现中，**每条普通聊天消息都会形成一个 Task**；用户看到的“任务 #N”是 Task 序号，不等同于正式的 WorkTask。

### 设计目标与现状差异

设计文档已区分：

```text
ConversationTurn / AgentRun  普通对话
TaskProposal                 讨论后形成的结构化提案，可修订、搁置、合并
WorkTask                     Proposal 获批后的执行承诺，进入结果列表
Task                         当前兼容层中的一次执行回合
```

但 gateway 聊天入口目前仍是“消息即 Task”的兼容实现：
- 不会自动把普通讨论转成 Proposal；
- 不会自动创建 WorkTask；
- Proposal/WorkTask 通过独立的 control-plane API/PWA 流程管理；
- 这是当前阶段的产品/实现缺口，不是模型误判。

推荐后续改造：聊天先落 ConversationTurn；只有当用户明确确认或通过 proposal 流程后，才创建 WorkTask；Task 仅作为 WorkTask/AgentRun 的执行层。

## 5. Session 如何选择与管理

### Topic 与 Session

- Topic 是项目/会话容器，按 connector `conversation.id` 建立；
- 一个 Topic 可以有多个 AgentSession；
- Task 记录实际使用的 `agentSessionId`；
- 不同 Topic、不同 Agent 的 session 不共享上下文。

### 普通消息的默认选择

普通消息由 `TaskSubmissionService` 以 `sessionMode=reuse` 处理：

1. 按 `conversationKey` 找 active Topic；
2. 找该 Topic + Agent 的 preferred session；
3. preferred 不可用时，找该 Topic + Agent 最近的非 closed session；
4. 仍没有则新建 AgentSession，并把它保存为 preferred；
5. Task 固定写入本次实际使用的 session。

### 是否有时间轮换

没有。当前**不会按天或按时间段自动新建 session**。同一 Topic + Agent 会持续复用最近/preferred session，直到：
- 用户显式新建 session；
- session 被 close；
- session 状态不允许复用；
- PWA 选择另一个 session。

不同平台/不同聊天会话通常有不同 Topic，因此 DingTalk 与 PWA 不会天然共享同一个 session，除非显式绑定到同一个 Topic。

### 新建、切换、恢复

PWA 已支持：
- `POST /v1/topics/:topicId/sessions` 新建 session；
- `POST /v1/sessions/:id/resume` 恢复；
- `POST /v1/sessions/:id/close` 关闭；
- Chat 里选择 session、新建 session、查看 transcript。

Gateway 聊天命令现已支持：

```text
/session
/session list
/session new
/new
/session use <session-id>
/session resume <session-id>
```

语义：

- `/session`：列出当前 Topic + connector-bound Agent 的 session；
- `/session new` / `/new`：创建新 session，并写入该 Topic + Agent 的 preferred session；
- `/session use <id>`：选择仍可用的已有 session，并写为 preferred；
- `/session resume <id>`：恢复 closed/failed session，并写为 preferred；
- 后续普通消息仍走 `sessionMode=reuse`，因此会自动使用新的 preferred session；
- 这些命令不会删除历史 session，也不会改变历史 Task 记录。

## 6. 本次代码变更

- `apps/control-plane/src/command-service.ts`
  - 分类帮助、每命令独立 text block；
  - `/agent`、`/model agent`；
  - `/session`、`/session new`、`/new`、`/session use`、`/session resume`；
  - `/submit` 支持注入共享 submitter。
- `apps/control-plane/src/main.ts`
  - 从 connector-bound Agent 解析 TeamGroup 及其成员模型；
  - 用 `TopicAgentSessionPreference` 实现 session 列表/新建/选择/恢复；
  - `/submit` 接到 `TaskSubmissionService`，使用 `sessionMode=reuse`；
  - 为 TaskRunner 提供只读 TeamGroup prompt context。
- `packages/control/src/task-runner.ts`
  - prompt context 只注入 agent prompt，不污染用户消息与 transcript。
- `apps/control-plane/src/worker.ts`
  - 透传 prompt context resolver。
- 测试覆盖：
  - 帮助分块、TeamGroup 成员/模型列出、无 TeamGroup 错误；
  - `/submit` 共享提交器；
  - session 列表/新建/选择/恢复；
  - Team context 只进入 prompt、不进入 user message。
