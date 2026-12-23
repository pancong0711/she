# Topic 降级 Phase 2.1：Workspace 存储、additive workspaceId 与双写/回填

> 日期：2026-12-23  
> 状态：已完成（存储/服务/API/客户端/CLI/组合根接线）  
> 关联任务：`TP2.1`（`docs/TASKS.md` M12）  
> 上游设计：`docs/20261223-设计-共享目录与Topic降级协同迁移.md`  
> Phase 0 合同：`docs/20261223-Phase0-Topic降级语义冻结与兼容契约.md`

## 1. 目标

在不把 `topic_id` 改为可空、不删除旧字段的前提下，引入硬边界 `Workspace`，并把 `workspaceId` 以 additive 方式写入现有执行/规划记录：

- `AgentSession.workspaceId?`
- `Task.workspaceId?`
- `Schedule.workspaceId?`
- `TaskProposal.workspaceId?`
- `WorkTask.workspaceId?`
- `TaskExecutionGrant.workspaceId?`
- `ConversationRoute.workspaceId?`

旧输入 `topicId`-only / `conversationKey`-only 继续工作，并在迁移期派生虚拟 Workspace：

```text
workspace-legacy-<topicId>
```

派生 Workspace 不猜测真实目录：`root` 缺省即 virtual；后续由 Workspace API 显式挂到 `host-workspace` grant 或 broker `shared-folder`。

## 2. 存储与迁移

### 2.1 SQLite schema v31

新增：

- `workspaces` 表：`id/name/owner_principal_id/root_kind/root_ref/default_agent_id/status/created_at/updated_at`；
- 7 张表新增可空列 `workspace_id`：`agent_sessions`、`tasks`、`schedules`、`task_proposals`、`work_tasks`、`task_execution_grants`、`conversation_routes`；
- `idx_sessions_workspace`、`idx_tasks_workspace`、`idx_schedules_workspace`。

Migration v31 的 `apply` 会：

1. 为每个既有 Topic 幂等创建 `workspace-legacy-<topicId>`（`ownerPrincipalId=local-owner`，`status=active`，virtual root）；
2. 把 7 张表中 `workspace_id IS NULL` 的存量行回填为派生 Workspace；
3. 对缺失表的兼容数据库（历史上 20–23 版本冲突场景）跳过相应 `ALTER/UPDATE/INDEX`，避免升级阻断。

`TaskProposal/WorkTask/TaskExecutionGrant` 的读路径会优先读取 `data_json`，但若 `data_json` 尚未包含 `workspaceId`，则从新增列补入，保证 migration 回填后立即生效。

### 2.2 Repository 能力

- 新增 `WorkspaceRepository`（core port + InMemory + SQLite）；
- `AgentSessionRepository` / `TaskRepository` 增加可选 `listByWorkspace()`；
- 所有相关 SQLite repository 写入/读取 `workspace_id`；
- `SqliteStore.integrityReport()` 新增 `tasks.workspace_id`、`agent_sessions.workspace_id` 的 Workspace 引用检查。

## 3. Workspace 服务与双写

### 3.1 WorkspaceService

文件：`apps/control-plane/src/workspace-service.ts`

能力：

- `create/get/list/update`：显式管理 Workspace，支持 `root: host-workspace | shared-folder`；
- `ensureForTopic(topic)` / `workspaceIdForTopic(topic)`：确定性派生并懒创建 `workspace-legacy-<topicId>`；
- `backfill()`：幂等补齐派生 Workspace 与 7 类记录缺失的 `workspaceId`；
- `shadowReport()`：只读 shadow 对比：
  - 缺 `workspaceId` → `missing`；
  - `workspaceId` 不等于派生值且不是已知 Workspace → `mismatch`；
  - 指向已知 Workspace 的显式分配视为已解释差异，不报错。

### 3.2 双写路径

- `TaskSubmissionService`：解析 `input.workspaceId` 或 `workspaceIdForTopic(topic)`，写入新 Session、复用 Session（仅补缺）和新 Task；
- `TopicManagementService.createSession`：支持 `input.workspaceId` 或 `workspaceIdForTopic` 回调；
- `TaskService.submit`：接收 `workspaceId`，无显式值时继承父任务 `workspaceId`；
- `ScheduleService.create`：支持 `input.workspaceId` 或 `workspaceIdForTopic` 回调；
- `TaskProposalService.create` / `TaskExecutionGrantService.create`：支持显式 `workspaceId` 或 `resolveWorkspaceId(topicId)`；
- `WorkTaskService.materializeFromProposal`：新 WorkTask 继承 Proposal 的 `workspaceId`；
- 视图：`GatewayTaskSnapshot`、`AgentSessionView`、`ScheduleView`、`TaskProposalView`、`WorkTaskView`、`TaskProposalListItemView`、`TaskExecutionGrantView` 暴露可选 `workspaceId`。

### 3.3 组合根 helper

文件：`apps/control-plane/src/workspace-runtime.ts`

`createWorkspaceRuntime()` 统一构造：

- `WorkspaceService`；
- `workspaceIdForTopic`（Session/Task/Schedule 双写）；
- `resolveWorkspaceIdForTopicId`（Proposal/Grant 双写）；
- `/v1/workspaces` route handlers；
- `backfill()`。

`main.ts` 接线只需要：

1. 创建 `workspaceRuntime`；
2. 启动时调用 `workspaceRuntime.backfill()`；
3. 把两个 resolver 传给 TopicManagement/TaskSubmission/Schedule/Proposal/Grant 服务；
4. 把 `workspaceRuntime.routeHandlers` 传给 `ControlPlaneServer` 的 `workspaces` 选项。

> 冲突管理：`main.ts` 接线通过独立 patch 只提交本线 hunk，SharedFolder 线在 `main.ts` 中的未提交改动保持原样；两边逻辑分别收敛在 `workspace-runtime.ts` 与 `agent-shared-folder-service.ts`，互不覆盖。

## 4. API / Client / CLI

### 4.1 HTTP API

- `GET /v1/workspaces`
- `POST /v1/workspaces`
- `GET /v1/workspaces/:id`
- `PATCH /v1/workspaces/:id`
- `GET /v1/workspaces/migration-shadow`

### 4.2 Client

`packages/client` 新增：

- `workspaces()`
- `workspace(id)`
- `createWorkspace(input)`
- `updateWorkspace(id, input)`
- `workspaceMigrationShadow()`

### 4.3 CLI

新增：

```bash
she workspace list
she workspace get <workspace-id>
she workspace create --name <name> [--owner <principal>] [--agent <agent-id>] [--root-kind host-workspace|shared-folder --root-ref <id>]
she workspace update <workspace-id> [--name <name>] [--status active|archived] [--agent <agent-id>] [--root-kind ... --root-ref ...]
she workspace migration-shadow
```

## 5. 与 SharedFolder/share2x 线的边界

本线只做：

- Workspace 数据模型/存储/API/双写/回填/shadow；
- `Workspace.root` 支持引用 `host-workspace` grant 或 `shared-folder` resourceId 的类型与持久化。

本线不做：

- broker shared resource 生命周期、挂载、share2x/team sync；
- `team_send_file` 移除与消息文件指针；
- sandbox 批量重建；
- 任何 Topic 对文件可见性的判断。

集成点保持为：SharedFolder 线提供 resourceId，Workspace 线通过 `root.kind='shared-folder'` 引用；两边通过稳定 ID 对接，不共享内部实现。

## 6. 验证

已通过定向测试：

```sh
pnpm exec vitest run packages/store-sqlite/tests/sqlite-store.spec.ts
pnpm exec vitest run apps/control-plane/tests/workspace-service.spec.ts
pnpm exec vitest run apps/control-plane/tests/workspace-routes.spec.ts
pnpm exec vitest run apps/control-plane/tests/task-submission-service.spec.ts
pnpm exec vitest run apps/control-plane/tests/schedule-dispatch.spec.ts
pnpm exec vitest run apps/control-plane/tests/topic-migration-dry-run-service.spec.ts
pnpm exec vitest run packages/client/tests/client.spec.ts packages/cli/tests/cli.spec.ts
```

覆盖点：

- migration v31 建表/加列/回填、旧库重开；
- Workspace CRUD 与 root 校验；
- 7 类记录 backfill 与 shadow 零差异；
- `topicId`-only、`conversationKey`-only、显式 `workspaceId` 双写；
- Proposal → WorkTask 继承 `workspaceId`；
- Schedule/Proposal/Grant 双写；
- `/v1/workspaces` HTTP 路由与 client/CLI 编译。

## 7. 后续

1. 进入 `TP2.2`：ConversationRoute 收口、`/session new` 无 Topic、preferred Session 新键；
2. 进入 `TP3.x`：TaskQueue v2、Schedule/Proposal/Grant 范围迁移、UI/CLI/Gateway 去 Topic 强依赖；
3. 与 SharedFolder 线在 `Workspace.root.kind='shared-folder'` 的 resourceId 上做端到端联调。
