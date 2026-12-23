# Topic 降级 Phase 4.1b：领域/API 可选 `topicId` 与停止占位写入

> 日期：2026-12-23
> 状态：Stage 2 完成；TP4.1 继续推进中
> 范围：核心领域类型、协议投影/API、TaskQueue/TaskRunner/Team/Schedule/Proposal/Grant/Route/Session 服务、SQLite v37（leases）
> 关联：`docs/20261223-Topic降级-Phase4.1a-SQLite可空topic_id合同迁移.md`、`docs/20261223-Phase0-Topic降级语义冻结与兼容契约.md`、`docs/TASKS.md`（M12 TP4.1）

## 0. 结论先行

1. **领域与协议真正可选 `topicId`**：`Task`、`AgentSession`、`Schedule`、`TaskProposal`、`WorkTask`、`TaskExecutionGrant`、`ConversationRoute`、`TaskLease` 的 `topicId` 改为可选；对应协议 View/Request/Response、Gateway Task snapshot/event 与事件 payload 同步支持缺失。
2. **新写入不再写隐藏占位**：Workspace / TeamGroup / TaskTree / AgentSession 等硬范围创建 Task、Session、Route、Schedule、Proposal、WorkTask、Grant 时，未选 Topic 标签即保存为 `NULL`，不再调用 `ensureUnfiledTopicId()`，也不自动创建 `topic-system-unfiled`。
3. **Topic 仍是可选软标签**：显式 `topicId` 输入继续校验 Topic 存在并作为快照/筛选标签；旧 `conversationKey`-only 入口在 Stage 4 前仍保留 legacy 自动建 Topic；旧库中的 `topic-system-unfiled` 行继续可读并在列表中隐藏。
4. **SQLite schema 升至 v37**：v36 的 7 张核心表保持可空；v37 将 `leases.topic_id` 同步放宽为可空，保证 label-free TaskQueue v2 claim 不写占位。
5. **`/tag clear` 语义切换**：清除 ConversationRoute 的 Topic 标签改为写 `NULL`，保留 Workspace / Agent / Session；现有 route 是标签权威，不再从 legacy ConversationBinding 回填旧标签。
6. **兼容与回滚**：不删旧列；历史 `TopicAgentSessionPreference` 与 ConversationBinding 继续可读；旧 `topicId`-only、`conversationKey`-only、legacy TopicQueue 与 `SHE_QUEUE_MODE=legacy` 均保留到 Stage 4。

## 1. 领域与协议合同

### 1.1 Core domain

以下字段由必填改为可选：

- `Task.topicId?: TopicId`
- `AgentSession.topicId?: TopicId`
- `Schedule.topicId?: TopicId`
- `ConversationRoute.topicId?: TopicId`
- `TaskProposal.topicId?: string`
- `WorkTask.topicId?: string`
- `TaskExecutionGrant.topicId?: string`
- `TaskLease.topicId?: TopicId`

同步调整 Core Events：`task.enqueued`、`task.status_changed`、`task.agent_event`、`task.user_message`、`task.interaction_replied`、`task.worker_selected`、`artifact.created`、`conversation_route.changed`、`agent_session.changed`、`agent_session.history_cleared`、`schedule.created`、`schedule.updated`、`agent.work.*` 的 `topicId` 均为可选；Topic 自身生命周期与 ConversationBinding 事件仍保留必填 `topicId`。

### 1.2 Protocol / API views

同步改为可选的投影与响应：

- `ConversationRouteView`、`AgentSessionView`、`SessionMessageView`
- `GatewayTaskEventBase`、`GatewayTaskSnapshot`、`GatewayMessageSubmission`
- `ScheduleView`、`TaskProposalView`、`ProposalListItemView`、`WorkTaskView`、`TaskExecutionGrantView`
- `AgentWorkItemView`、`SubmitTaskResponse`

`SubmitTaskRequest` / `CreateScheduleRequest` / `CreateTaskProposalRequest` / `CreateTaskExecutionGrantRequest` 原本已为可选输入；`UpdateScheduleRequest.topicId = null` 现在直接清除标签，不再落系统未归类 Topic。

## 2. 服务行为

### 2.1 Task / Session / Queue

- `TaskSubmissionService` 以显式 Workspace、TeamGroup、TaskTree 或 legacy Topic 解析范围；未选标签不创建占位 Topic。
- Workspace 作用域下，会话优先按 `AgentSessionPreference(agentId, workspaceId)` 复用；不再为无标签 Task 双写 legacy Topic preference。
- 显式 `agentSessionId` 校验优先 Workspace 硬范围；仅双方都没有 Workspace 时才以 Topic 标签作 legacy fallback。
- `TaskQueue` v2 claim 的 Lease 可为无 `topicId`；`TaskRunner` 的会话创建、prompt metadata、report header、事件与通信 correlation 均在 `topicId` 缺失时省略该字段。
- `TaskService.submit` 接受 `workspaceId` / `teamGroupId`，无标签时使用全局 `seq` 回退；有标签时仍按 Topic 递增。
- 用户并发配额在 label-free 路径按 principal-scoped route 的 Workspace（+ 绑定 Agent）计数，避免省略 Topic 绕过 `UserAgentGrant.maxConcurrentTasks`。
- `TaskService` 对 `conversationKey`-only 且无 Workspace 的旧调用继续自动建 Topic（留给 Stage 4 关闭）；一旦显式提供 Workspace，就不从旧 binding 回填标签。

### 2.2 Route / Session commands

- `ConversationRoute` 成为标签权威：`remember()` 可保存无 Topic 的 route；`switch()` 仅在无既有 route 时才尝试 legacy ConversationBinding fallback。
- `GatewaySessionCommandService` 可在仅 Workspace 的 route 下创建/列出/选择/恢复 Session；Session 创建不再强制 Topic。
- `/tag clear` 传入无 `topicId` 的 route 更新，只清除标签，保留 Workspace/Agent/Session；`/tag set` 仍拒绝把隐藏系统占位设为用户标签。
- 文本命令的 user 任务访问检查优先按 principal-scoped route 的 Workspace/Session 硬范围判断，避免 label-free 任务绕过用户隔离。

### 2.3 Team / Schedule / Proposal / Grant

- `team_delegate_task` 不再要求继承 Topic 或配置占位 Topic；未继承标签时只写 TeamGroup/Workspace/TaskTree 硬范围。
- `ScheduleService` 创建无需 Topic（Workspace/Team 至少一项）；派发 Task 时可选携带标签；清除 `topicId` 为 `null` 不再写占位。
- `TaskProposalService` / `WorkTaskService` / `TaskExecutionGrantService` 允许无 Topic 的 Workspace/Team/TaskTree 记录并继续按硬范围筛选、授权与物化。
- `ApprovalRoutingNotifier` 与审批上下文在无 Topic 时省略 `topicId`。

## 3. SQLite 持久化

- v36：7 张核心表 `topic_id` 可空，触发器按非空标签/硬范围校验（见 Phase 4.1a）。
- v37：`leases.topic_id` 由 `NOT NULL` 放宽为可空；迁移在事务内动态重建表、保留全部列/索引/触发器/存量租约，并兼容旧 v35 库一路升级。
- Repository 读写映射在 `NULL` 时省略领域对象上的 `topicId`；分类统计（`summarizeByTopic`）只统计非空标签。
- `WorkspaceService.backfill()` / shadow report 跳过 label-free 行；这些行已应由 Workspace/Team 硬范围直接携带 `workspaceId`。

## 4. 兼容、回滚与边界

- 旧 `topicId` 显式输入仍校验 Topic 存在，悬空非空标签仍被数据库触发器拒绝。
- 旧库中 `topic-system-unfiled` 行继续可读，UI/列表继续过滤为隐藏系统项；新写入不再产生它。
- `ensureUnfiledTopicId` 依赖字段暂留为 `@deprecated` 可选注入以兼容外部构造器，但核心主流程不再调用；`unfiled-topic.ts` 保留给旧数据迁移与诊断。
- 回滚本切片：领域/协议恢复必填并向旧流程传 sentinel 即可；v37 只放宽可空、不删列，v36 代码按原列仍可读写。
- 本阶段不清理 Topic 旧字段（`conversationKey/workspaceKey/activeTaskId/concurrencyPolicy/displayNo`），不关闭 conversationKey-only 自动建 Topic，不移除 legacy TopicQueue。

## 5. 验证

新增/更新测试覆盖：

- `apps/control-plane/tests/task-submission-service.spec.ts`：Workspace-only 提交不创建 Topic、Session 无 `topicId`；legacy 输入保持兼容。
- `apps/control-plane/tests/conversation-route-service.spec.ts`：Workspace-only route 创建/解析；清除标签保留 Workspace/Agent/Session。
- `apps/control-plane/tests/gateway-session-workspace.spec.ts`：仅 Workspace 的 `/session new|list|use|resume`，不写隐藏占位。
- `apps/control-plane/tests/command-service.spec.ts`：label-free user 任务按 route Workspace 硬范围授权，跨 Workspace 拒绝。
- `packages/control/tests/{schedule-service,task-proposal-service,task-execution-grant-service}.spec.ts`：无 Topic 的 Scope/Team/TaskTree 创建、筛选、派发。
- `apps/control-plane/tests/{schedule-dispatch,proposal-approval-api,task-execution-grant-api,task-worker-team-mcp,topic-team-runtime-e2e}.spec.ts`：无 Topic 的派发、物化、MCP metadata、审批路由闭环。
- `packages/store-sqlite/tests/sqlite-store.spec.ts`：v35→v37 升级保留租约/列/触发器；label-free TaskQueue claim 的 Task 与 Lease `topic_id` 持久化为 `NULL` 且重开恢复。

验证命令：`pnpm typecheck`、`pnpm test`、`pnpm pwa:build`。

## 6. 后续 TP4.1

1. **Stage 3：清理 Topic 旧字段**：`Topic.conversationKey/workspaceKey/activeTaskId/concurrencyPolicy/displayNo` 停读停写、迁移与 DDL 删除；同步移除 TopicQueue 所需的 lane/active-task 旧耦合。
2. **Stage 4：移除 legacy TopicQueue 与自动建 Topic**：移除 `TopicQueue` adapter 与 `SHE_QUEUE_MODE=legacy`，关闭 conversationKey-only/首个空白 `/submit` 自动建 Topic，完成最终升级/回滚演练与 release note。
