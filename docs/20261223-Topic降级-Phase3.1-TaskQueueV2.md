# Topic 降级 Phase 3.1：TaskQueue v2（Session / Agent / Workspace）

> 日期：2026-12-23  
> 状态：已实施并通过定向与全量验证  
> 范围：全局 scope-based 任务 claim、TaskRunner/TaskWorker 接线、TopicQueue legacy 回退、与 SharedFolder 线的对接答复  
> 关联：
> - `docs/20261223-设计-共享目录与Topic降级协同迁移.md`
> - `docs/20261223-协同-TopicPhase2进展与SharedFolder对接清单.md`
> - `docs/20261223-Topic降级-Phase2.1-Workspace存储与双写.md`
> - `docs/20261223-Topic降级-Phase2.2-ConversationRoute收口与无Topic会话.md`
> - `docs/20261223-规划-Team文件交接与低Token协作.md`

## 0. 结论先行

1. 新增全局 `TaskQueue`（v2），claim 不再按 Topic 遍历，也不要求 Topic 处于 active；Topic 仅是 Task 上的可选标签快照。
2. 调度硬边界改为 Session + Agent + Workspace：
   - 同一 `agentSessionId` 硬串行（含 waiting 状态占位）；
   - per-Agent 并发限制与槽位预留继续由 `AgentWorkScheduler` 提供；
   - 同一 `workspaceId` 的活跃非 read-only 任务互斥（Workspace 写锁，可开关）。
3. `TaskWorker` 默认走 v2 全局 claim；`SHE_QUEUE_MODE=legacy` 可切回原 `TopicQueue`，回退路径与测试保留。
4. `TaskRunner` 不再要求 Topic 行存在，也不再因 `session.topicId !== task.topicId` 拒绝跨 Topic 复用；硬校验改为 Workspace 冲突检查。
5. 完成 SharedFolder 线提出的 Workspace.root / workspaceId / 事件传播对接项；仍需 SF 线配合的事项集中记录在第 6 节。

## 1. 目标模型

### 1.1 调度键与串行边界

| 维度 | 语义 | 实现 |
|---|---|---|
| Task | 每个任务最多一个有效 lease | `LeaseRepository.findByTaskId` + 事务内复查 |
| AgentSession | 同一 Session 永不并发 prompt | `OCCUPYING_TASK_STATUSES` 中同 `agentSessionId` 串行；覆盖 queued 等待外的所有 active/waiting 状态 |
| Agent | per-Agent 并发上限 + 排队背压 | 既有 `agentConcurrencyLimit`、`countActiveByAgent`、`reserveAgentSlot` |
| Workspace | 同一项目根最多一个活跃写者 | 仅 `status ∈ {dispatching,submitted,running}`、`risk !== read-only`、`workspaceId` 非空的任务持有写锁 |
| Topic | 标签/检索/展示 | v2 完全不读取 Topic 状态，不写 `Topic.activeTaskId` |

关键细节：

- **waiting 释放 Workspace 写锁，但不释放 Session 占位**：任务等待审批/回复/资源时不持有项目写锁，避免 Coordinator waiting 时阻塞 Worker；同 Session 仍不能接收第二个并发 prompt。
- **read-only 任务不占写锁**：`risk: 'read-only'` 可与同 Workspace 写任务并行，但仍受 Session/Agent 约束。
- **不同 Workspace 并行**：`workspaceId` 不同则写锁互不干扰；无 `workspaceId` 的 legacy 任务只受 Session/Agent 约束。
- **显式 laneKey 不再由 v2 解释**：legacy Topic 的 `concurrencyPolicy`/`laneKey` 只由 `TopicQueue` 使用；v2 不复原 Topic lane。

### 1.2 claim 顺序

所有 runnable（`queued` / `ready`）任务全局排序：

1. `ready`（wait 恢复）优先；
2. priority：`interactive` > `background` > `batch`；
3. `createdAt` / `seq` / `id` 稳定升序。

`TaskQueue` 提供可选过滤条件 `topicId` / `workspaceId` / `agentId` 供定向 worker 或测试使用；生产全局 worker 不传过滤器。

### 1.3 事务与恢复

- 进程内以全局互斥串行化 claim；有 `UnitOfWork` 时在单个 SQLite 事务内复查 Session、Agent、Workspace、lease 后，再写 `dispatching` + lease。
- 事务失败（例如 lease 写入失败）整体回滚，任务保持 `queued`。
- 过期 lease 回收仍为显式 `recoverExpiredLeases()`，转入 `needs_attention`，绝不静默重派有副作用的任务。
- heartbeat / release 仅允许 lease owner。

## 2. 代码改动

### 2.1 新增 `packages/control/src/task-queue.ts`

- `TaskQueue`：全局 claim / heartbeat / recover / release / getLease。
- `Workspace` 写锁可通过 `workspaceWriteLock`（默认 `true`）关闭。
- 若 `TaskRepository.listByStatuses` 可用，只加载 active/runnable 状态，避免扫描历史终态任务；否则回退 `listAll()`。
- 导出 `taskWritesWorkspace(task)` 供观察与后续策略复用。

### 2.2 `packages/core` + `packages/store-sqlite` + InMemory

- `TaskRepository` 增加可选 `listByStatuses(statuses)`。
- InMemory 与 SQLite 实现；SQLite 使用 `WHERE status IN (...)`。

### 2.3 `TaskRunner` 去 Topic 必需化

- `RunNextInput.topicId` 改为可选：
  - 提供 `topicId`：走 legacy `TopicQueue`，保持既有调用与测试行为；
  - 省略 `topicId`：走全局 `TaskQueue` v2。
- `resolveAgent(task, topic?)` 的 topic 变为可选；`RunNextResult.topic` 为可选（Topic 行缺失时合法）。
- `prepareAgentSession`：
  - workspaceKey 回退顺序：runtime → Topic → task.workspaceId → `default`；
  - 复用 Session 优先 `listByWorkspace(task.workspaceId)`，缺失时回退 `listByTopic`；
  - 显式 Session 绑定只拒绝已知的 Workspace 冲突，不再用 Topic 判定归属；
  - 新建 `AgentSession` 时写入 `workspaceId`。
- 任务 prompt metadata 增加可选 `workspaceId`，并沿 `AgentHostToolInvocationContext → TeamToolActorContext` 透传。
- `task.user_message` / `task.agent_event` 事件携带可选 `workspaceId`。

### 2.4 `TaskWorker` 与配置

- `TaskWorkerOptions` 新增 `queueMode: 'legacy' | 'v2'`（默认 `v2`）与 `workspaceWriteLock`（默认 `true`）。
- `TaskWorker.loop()`：
  - v2：直接 `runner.runNext({ ownerId, ... })`，不枚举 active Topic；
  - legacy：保留原 per-Topic 循环与 `Topic.activeTaskId` 行为。
- 环境变量：
  - `SHE_QUEUE_MODE=legacy` 回退 TopicQueue；默认 `v2`；
  - `SHE_QUEUE_WORKSPACE_LOCK=0` 关闭 Workspace 写锁。
- 诊断计数：v2 claim 写 `v2_queue_claims`，legacy claim 写 `legacy_queue_claims`；dry-run 同时展示两项。

### 2.5 联动修复：Workspace 范围与 SharedFolder 对接

- `WorkspaceService` 支持可选 `resolveSharedFolder(resourceId)`：
  - Create/Update 设置 `root.kind='shared-folder'` 时校验 broker 资源存在；不存在返回 `not_found`；
  - 持久化只存 `resourceId`；
  - 读视图可附带解析后的 `mountPath`（`/shared/<resourceId>`），不写入存储；
  - 未注入 resolver 的纯存储单测保持原有行为；
  - Workspace 归档/更新不会删除或卸载 broker shared resource。
- `control-plane` 组合根把 `SharedWorkspaceService.get()` 注入 `WorkspaceRuntime`。
- `team_delegate_task` 优先继承 `parentTask.workspaceId`，否则使用 `actor.workspaceId`；不再只依赖 Topic 派生。
- Task/事件视图继续暴露可选 `workspaceId`：`GatewayTaskSnapshot`、`TaskDetailView.task`、`task.enqueued`、`task.status_changed`、`task.worker_selected`、`task.user_message`、`task.agent_event`、`task.interaction_replied` 及对应 `GatewayTaskEventBase`。

## 3. 兼容与回滚

- `TopicQueue` 实现未改，`SHE_QUEUE_MODE=legacy` 时 `TaskWorker` 行为与升级前一致。
- `TaskService.submit` 在 Phase 4 前仍要求 `topicId` 或 `conversationKey`，未归类任务继续落到隐藏 `topic-system-unfiled`；v2 不检查该 Topic 是否 active。
- 旧 `laneKey` / `Topic.concurrencyPolicy` 保留原字段与 TopicQueue 语义；v2 不依赖它们。
- `topic_id` 仍为 NOT NULL；TaskQueue v2 已不依赖该列的非空性，Phase 4 可直接做 Contract。

## 4. 验证

新增/扩展测试：

- `packages/control/tests/task-queue.spec.ts`（8 tests）：
  - Topic 归档、Topic 行缺失仍可 claim；
  - 同 Session 跨 Topic/Workspace 串行；
  - Workspace 写锁阻塞第二个写者但放行 read-only；
  - 不同 Workspace 并行、关闭写锁后并行；
  - per-Agent 并发跨 Topic；
  - ready 优先与过期 lease 恢复；
  - claim 过滤与输入校验。
- `apps/control-plane/tests/worker.spec.ts`：
  - v2 worker 在所有 Topic 归档时仍 claim；
  - legacy worker 保留 per-Topic 门控，验证回滚路径。
- `packages/store-sqlite/tests/sqlite-store.spec.ts`：
  - SQLite 下 v2 claim、Workspace 写锁、重开恢复；
  - lease 写入失败时事务回滚、任务保持 queued。
- `apps/control-plane/tests/workspace-service.spec.ts`：shared-folder root 校验与 `mountPath` 视图。
- `apps/control-plane/tests/task-worker-team-mcp.spec.ts`、`team-tool-service.spec.ts`、`server.spec.ts`：
  - workspaceId 进入 prompt metadata、host tool context、Team actor context；
  - 委派任务继承 parent/actor workspaceId；
  - gateway 事件保留 workspaceId。

验证命令：`pnpm typecheck`、`pnpm test`（全量）。

## 5. 与 SharedFolder/share2x 线的对接答复

对应 `docs/20261223-协同-TopicPhase2进展与SharedFolder对接清单.md`：

### 5.1 已落地

- **3.1 Workspace.root shared-folder**：
  - 创建/更新 Workspace 时只接受 `{ kind: 'shared-folder', resourceId }`，并通过 `SharedWorkspaceService.get()` 校验资源存在；
  - API 视图补充解析后的 `mountPath`；
  - 仅持久化 `resourceId`，不级联删除/卸载 shared resource；
  - Topic 归档不影响 shared resource 或 Workspace root。
- **3.2 workspaceId 全链路**：
  - `TaskRunner` 将 `task.workspaceId` 注入 prompt metadata；
  - `AgentHostToolInvocationContext` / `TeamToolActorContext` / 两款 adapter 与 Runtime HTTP client 均透传 `workspaceId`；
  - `team_delegate_task` 优先继承父任务 Workspace，其次 actor Workspace；
  - Task 事件（enqueued/status/agent_event/user_message/worker_selected/interaction_replied）与 Gateway task 事件携带可选 `workspaceId`；
  - `taskId` 继续由 `TimeOrderedIdGenerator` 全局唯一、不可变，shared folder 路径无需从 Topic 序号推导。
- **3.3 不恢复 Topic 依赖**：
  - v2 claim 不读取 Topic 状态；Topic 归档/暂停/缺失均不影响 claim；
  - Workspace 写锁仅作用于具有相同非空 `workspaceId` 且 `risk !== 'read-only'` 的活跃任务。

### 5.2 需要 SF 线注意 / 后续配合

1. **Tags vs Workspace 写锁边界**：当前写锁以 Task 的 `workspaceId` 为准，无法感知“任务实际只写自己 personal shared folder”这一路径事实。若 Team 希望同 Workspace 内多个 Worker 并发写各自 shared folder，需满足其一：
   - 任务标记 `risk: 'read-only'`（仅适用纯读取/只回写 shared folder 的场景，由控制面确认安全）；
   - 任务使用独立 Workspace / virtual workspace；
   - 后续在 Task 上增加显式 `workspaceWriteIntent`（或由 SF 线给出 shared-folder-only 判定信号），TaskQueue 再据此跳过 Workspace 写锁。
2. **Team 只读视图 / 大团队 16 挂载上限**：不在 TP3.1 范围；继续按要求 fail-closed，不静默截断。
3. **Workspace 删除/归档语义**：Phase 3 仍不提供 Workspace 删除；归档只改 `status`，不触碰 broker 资源。若 SF 线需要清理策略，应显式单独 API，不挂在 Workspace 状态变化上。
4. **Ticket 对齐**：SF 文档中“Task/事件稳定暴露 workspaceId”的 Team prompt 文案尚未新增 workspace 路径段；当前 shared folder 路径仍使用 `/shared/<agentSharedId>/tasks/<taskId>/...`，是否增加 `projects/<workspaceId>/` 由 SF 线确认后，由 Topic 线补 prompt context。

## 6. 尚未开始

- TP3.2 Schedule/Proposal/WorkTask/TaskExecutionGrant 范围迁移；
- TP3.3 Transcript/事件权限/UI/CLI/Gateway 去 Topic 强依赖；
- TP4.1 SQLite Contract（`topic_id` 可空、旧字段清理、TopicQueue 移除）。
