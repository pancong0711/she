# Topic 降级 Phase 3.2：Schedule / Proposal / WorkTask / TaskExecutionGrant 范围迁移

> 日期：2026-12-23
> 状态：已完成（实现、测试、文档）
> 范围：Schedule、TaskProposal、WorkTask、TaskExecutionGrant 的硬范围迁移与查询面；Topic 仅保留为可选筛选标签
> 关联：
> - `docs/20261223-设计-共享目录与Topic降级协同迁移.md`
> - `docs/20261223-Phase0-Topic降级语义冻结与兼容契约.md`
> - `docs/20261223-Topic降级-Phase2.1-Workspace存储与双写.md`
> - `docs/20261223-Topic降级-Phase3.1-TaskQueueV2.md`
> - `docs/SCHEDULE-TO-TASK.md`
> - `docs/TASKS.md`（M12 TP3.2）

## 0. 结论先行

1. `Schedule` 的执行目标改为 `Workspace` + 可选 `TeamGroup` + `Agent/Session`，Topic 变为可选标签；新增/运行/到点派发均不再校验 Topic 是否 active。
2. Topic pause/archive 不再级联暂停 Schedule；Schedule 的唯一暂停入口是显式 `pause`，恢复入口是显式 `resume`。
3. `TaskProposal` 新增 TeamGroup / TaskTree scope（`teamGroupId`、`parentTaskId`、`rootTaskId`）；创建时不再强制 Topic，未提供 Topic 时迁移期落隐藏 `topic-system-unfiled` 占位。
4. `WorkTask` 继承 Proposal 的 Workspace/TeamGroup/TaskTree；复用已有 WorkTask 时校验硬范围而不是 Topic 相等，Topic 仅在双方都没有 Workspace 的 legacy 行上作兼容 fallback。
5. `TaskExecutionGrant` 新增 TeamGroup / TaskTree scope；授权检查返回 `different_workspace` / `different_team` / `different_task_tree`，仅在 grant 完全没有硬范围字段时回退 legacy `different_topic`。
6. Proposal / WorkTask / Schedule / TaskExecutionGrant 的查询 API 均支持 `workspaceId`、`teamGroupId`，`topicId` 仅作附加筛选标签；不再要求先选 Topic。
7. WorkTask 执行提交补齐 `workTaskId`、`workspaceId`、`teamGroupId`、`rootTaskId` 透传；Schedule/WorkTask 派发可越过直接交互提交的 Topic active 旧门禁。

## 1. Schedule

### 1.1 目标与模型

`Schedule` 现有字段保持不变并扩展：

- `workspaceId?`：硬项目/文件范围；旧 Topic-only 输入由 `workspaceIdForTopic` 派生；
- `teamGroupId?`：可选 TeamGroup 协作范围；
- `topicId`：迁移期仍为 NOT NULL 存储列，但只作为 Topic 标签快照与筛选条件；
- `agentId` / `agentSessionId` / `sessionMode`：执行目标。

创建规则：

- 显式 `topicId`：仅校验 Topic 行存在，不校验 active；archived/paused Topic 也可以作为标签附加；
- 不提供 `topicId`：通过 `ensureUnfiledTopicId()` 使用隐藏 `topic-system-unfiled` 占位，不阻断创建；
- 显式 `workspaceId` / `teamGroupId`：控制面注入的 Workspace/TeamGroup lookup 存在即通过；
- 省略 `workspaceId` 且存在 Topic：继续通过 `workspaceIdForTopic` 双写派生 Workspace。

### 1.2 Topic 状态不再级联

- `TopicManagementService.updateTopic(status=paused|archived)` 与 `archiveTopic()` 不再修改关联 Schedule；
- `ScheduleService.runNow()` 不再读取 Topic 状态；
- `ScheduleService.tickDue()` 不再按 Topic 状态自动 pause，所有 due schedule 正常走 occurrence claim 与派发；
- `ScheduleService.dispatchRun()` 在提交 Task 时携带 `scheduleId`，`TaskSubmissionService` 对显式 Schedule 派发不执行直接交互提交的 Topic active 检查。

### 1.3 事件

- `schedule.created` / `schedule.updated` payload 在已有 `topicId` 基础上携带可选 `workspaceId`、`teamGroupId`；
- `ScheduleView` 返回可选 `workspaceId`、`teamGroupId`，`topicTitle` 继续在 Topic 行存在时投影。

## 2. Proposal / WorkTask / TaskExecutionGrant

### 2.1 数据契约

| 实体 | 硬范围字段 | Topic 字段语义 |
|---|---|---|
| `TaskProposal` | `workspaceId?`、`teamGroupId?`、`parentTaskId?`、`rootTaskId?` | 可选标签；数据库 `topic_id` 迁移期非空 |
| `WorkTask` | `workspaceId?`、`teamGroupId?`、`parentTaskId?`、`rootTaskId?` | 标签快照，不参与硬范围校验 |
| `TaskExecutionGrant` | `workspaceId?`、`teamGroupId?`、`rootTaskId?` | 标签快照，不参与硬范围校验 |

### 2.2 创建与解析

- `TaskProposalService.create`：
  - 接受 `topicId?`、`workspaceId?`、`teamGroupId?`、`parentTaskId?`、`rootTaskId?`；
  - 至少提供 Topic / Workspace / TeamGroup / TaskTree 之一；
  - 未提供 Topic 时调用 `ensureUnfiledTopicId()`；
  - `workspaceId` 缺省时继续通过 `resolveWorkspaceId(topicId)` 派生；
  - TeamGroup / TaskTree 字段写入 Proposal，并随审批请求默认进入 Approval context 的 `teamGroupId`。
- `TaskExecutionGrantService.create`：
  - 接受 `topicId?`、`workspaceId?`、`teamGroupId?`、`rootTaskId?`；
  - 同上解析隐藏 Topic 与派生 Workspace；
  - 主组合根在持久化前校验显式 Workspace / TeamGroup / rootTask 存在（Topic 存在但不要求 active）。
- `WorkTaskService.materializeFromProposal`：
  - 新 WorkTask 继承 Proposal 的 `workspaceId`、`teamGroupId`、`parentTaskId`、`rootTaskId`；
  - 复用已有 WorkTask 时：
    - 双方都有 `workspaceId` 且不同 → conflict；
    - 双方都有 `teamGroupId` 且不同 → conflict；
    - 双方都有 TaskTree 字段且不同 → conflict；
    - 只有双方都没有 `workspaceId` 时才保留 legacy Topic 相等回退；
  - 迁移修复：已有 legacy WorkTask 缺失 scope 且 Proposal 带了 scope 时补齐并保存。

### 2.3 Grant 范围判定

`checkTaskExecutionGrant` 对硬范围按如下顺序判定：

1. grant 有 `workspaceId`：Proposal 必须具有相同 `workspaceId`，否则 `different_workspace`；
2. grant 有 `teamGroupId`：Proposal 必须具有相同 `teamGroupId`，否则 `different_team`；
3. grant 有 `rootTaskId`：Proposal 必须具有相同 `rootTaskId`，否则 `different_task_tree`；
4. grant 三个硬范围字段都缺失：才回退 legacy `grant.topicId === proposal.topicId`，不同返回 `different_topic`。

`TaskExecutionGrantService.authorizeProposal` 不再按 Topic 预过滤候选 grant，而是按 `granteeAgentId` 取候选并逐个执行完整范围检查，因此同 Workspace/Team/Tree 下 Topic 标签不同不影响自动审批。

### 2.4 WorkTask 执行链路补齐

`WorkTaskExecutionService.execute()` 在提交标准 Agent Task 时：

- 传入 `workTaskId`（此前由 `TaskSubmissionService` 丢失，本轮补齐）；
- 传入 `workTask.workspaceId`；
- 通过内部选项传入 `teamGroupId` 与 `rootTaskId`；
- `TaskSubmissionService` 对显式 WorkTask 派发不执行 Topic active 旧门禁，确保归档 Topic 标签不会阻断已批准 WorkTask 执行；
- `TaskService.submit` 将 `workTaskId`、`workspaceId`、`teamGroupId`、`rootTaskId` 持久化到新 Agent Task。

## 3. 查询 API 与客户端

### 3.1 HTTP

| 接口 | 查询参数 |
|---|---|
| `GET /v1/schedules` | `topicId?`、`workspaceId?`、`teamGroupId?`、`status?`、`limit`、`offset` |
| `GET /v1/proposals` | `topicId?`、`workspaceId?`、`teamGroupId?`、`query?`、`status` |
| `GET /v1/work-tasks` | `topicId?`、`workspaceId?`、`teamGroupId?`、`query?`、`status`、`includeChildTasks` |
| `GET /v1/task-execution-grants` | `topicId?`、`workspaceId?`、`teamGroupId?`、`rootTaskId?`、`granteeAgentId?`、`includeRevoked` |

- 所有参数均为可选；Topic 参数只是附加筛选条件；
- Proposal / WorkTask 查询不再以 `topicId` 为必填，客户端 `proposals()` / `workTaskResults()` 的 `topicId` 改为可选并支持 Workspace/Team；
- `schedules()` / `taskExecutionGrants()` 同步序列化新增筛选字段；
- CLI `schedule list` 支持 `--topic`、`--workspace`、`--team`；`schedule create/update` 支持不传 `--topic`，并新增 `--workspace`、`--team` 目标映射。

### 3.2 存储

- SQLite schema 升级到 **v33**：`schedules` 增加 `team_group_id` 列及 `(workspace_id, updated_at)` / `(team_group_id, updated_at)` 索引；
- `ScheduleRepository.listPage` 支持 `workspaceId`、`teamGroupId` 过滤；`SqliteScheduleRepository.save` 在冲突更新时同步 `topic_id`、`workspace_id`、`team_group_id`；
- Proposals / WorkTasks / Grants / Schedules 的 TeamGroup 与 TaskTree 字段写入现有记录 JSON（Schedules 使用新增列），迁移期继续保留 `topic_id NOT NULL`。

## 4. 兼容与回滚

- 旧输入（只给 `topicId`）继续成功：照旧派生 Workspace 并保留 Topic 标签；
- 旧 Schedule 记录无 `teamGroupId`，迁移后默认 undefined；`topic_id` 不可为空约束未改变；
- 旧 WorkTask 无 `workspaceId` 时继续使用 Topic 相等回退；一旦任一方带 Workspace，即按 Workspace/Team/Tree 校验；
- 直接交互提交（Gateway/Chat、非 Schedule/WorkTask 派发）仍保留 Topic active 旧门禁，便于本阶段渐进切换；TP3.3 将 UI/CLI/Gateway 主入口切到 Workspace/Session 后统一收口；
- 新 `Workspace`/`TeamGroup` check 为可选依赖，单元测试构造最小 `ScheduleService` 时可不注入；生产组合根已注入；
- 本阶段不删除 `topic_id`、不清洗 Topic 旧字段、不移除 `TopicQueue`；Contract 留给 TP4.1。

## 5. 验证

新增/扩展测试：

- `packages/control/tests/schedule-service.spec.ts`：
  - Topic 归档不暂停 Schedule，到点继续派发且 `run-now` 可用；
  - 无 Topic Schedule 使用隐藏占位并绑定 Workspace/Team；
  - `list({ workspaceId })` / `list({ teamGroupId })` / `list({ topicId })` 过滤；
  - archived Topic 标签可附加，更新可将标签/scope 清为 null。
- `packages/control/tests/topic-management-service.spec.ts`：
  - Topic pause/archive 不再级联修改 Schedule。
- `packages/control/tests/task-proposal-service.spec.ts`：
  - 无 Topic 创建 Proposal 并持久化 Workspace/Team/TaskTree；
  - 查询按硬范围与 Topic 标签过滤。
- `packages/control/tests/work-task-service.spec.ts`：
  - WorkTask 继承 scope；
  - 同 Workspace/Team/Tree 跨 Topic 复用；Workspace/Team 不同冲突。
- `packages/control/tests/task-execution-grant-service.spec.ts`：
  - `different_workspace` / `different_team` / `different_task_tree` 与 legacy `different_topic`；
  - 无 Topic 创建、按 Workspace/Team/Tree 查询，以及跨 Topic 同 Workspace 自动授权。
- `packages/control/tests/proposal-query-service.spec.ts`：
  - Proposal / WorkTask 按 Workspace/Team 与 Topic 标签组合筛选。
- `packages/control/tests/task-proposal-approval-service.spec.ts`：
  - Proposal 的 TeamGroup 默认进入 Approval routing context。
- `apps/control-plane/tests/schedule-dispatch.spec.ts`：
  - 真实 `TaskSubmissionService` 派发无 Topic Schedule 与 archived-Topic Schedule，验证 Task 的 workspaceId/teamGroupId 与事件。
- `apps/control-plane/tests/task-submission-service.spec.ts`：
  - archived Topic 下显式 WorkTask 执行仍可入队，并持久化 workspaceId/workTaskId。
- `apps/control-plane/tests/work-task-execution-service.spec.ts`：
  - WorkTask 执行透传 workTaskId/workspaceId/teamGroupId/rootTaskId。
- `apps/control-plane/tests/proposal-approval-api.spec.ts`、`task-execution-grant-api.spec.ts`、`server.spec.ts`：
  - 无 Topic 的 Proposal/WorkTask/Grant 创建、按 workspaceId/teamGroupId 查询及客户端参数序列化。
- `packages/store-sqlite/tests/sqlite-store.spec.ts`：
  - migration v33、`schedules.team_group_id` 重开恢复与 `listPage` scope 过滤；Proposal/WorkTask/Grant 新字段持久化。

验证命令：

```sh
pnpm typecheck
pnpm test
pnpm pwa:build
```

结果：`pnpm typecheck` 通过；`pnpm test` 全量 **231 files / 1316 tests** 通过；`pnpm pwa:build` 通过。

## 6. 未包含 / 下一步

- TP3.3：Transcript/事件权限/UI/CLI/Gateway 主入口全面去 Topic 强依赖；
  - PWA Schedules / WorkTasks / Proposals / Grants 页面主筛选切到 Workspace/Team；
  - Gateway `/session`、`/submit` 不隐含 Topic；
  - Transcript 按 Session、事件授权按 Principal/Session/Task/Team/Workspace；
  - CLI 交互提交路径 `--workspace` 统一（当前 TP3.2 仅 Schedule 目标与查询面接入）。
- TP4.1：SQLite `topic_id` 可空、旧 Topic 字段清理、TopicQueue legacy adapter 移除、`topic-system-unfiled` 退出主流程；
- SharedFolder 线协同：`taskId` 仍为全局不可变 ID；Workspace/Team 已可稳定传入 Team 工具与 prompt metadata，`projects/<workspaceId>/` 路径段是否扩展仍按 SF 线约定推进；
- Workspace 写锁与“Worker 只写 personal shared folder”的调度策略跳过信号已由 `Task.workspaceWriteIntent`（`d5b5063`）落地，SF 线已在 SF1.9 接线并补集成测试。
