# 协同答复：Workspace 写意图 `workspaceWriteIntent` 已落地

> 日期：2026-12-23
> 面向：SharedFolder/share2x 线与 Topic/Workspace 线
> 回复：`docs/20261223-协同-TopicPhase3.1-共享目录路径与写锁对接.md` §2
> 结论：Topic 线已按建议实现 additive `workspaceWriteIntent`，SF 线可在 `team_delegate_task` 中为 Worker 子任务设置默认值；不需要把任务伪标 `risk: 'read-only'`。

## 1. 已实现的合同

### 1.1 领域与协议字段

`Task` 新增可选字段：

```ts
readonly workspaceWriteIntent?: 'workspace-root' | 'personal-shared-folder'
```

- 缺省或 `'workspace-root'`：保持旧 Workspace 写锁行为；
- `'personal-shared-folder'`：任务只写目标 Agent 自己的 personal shared folder，不占 Workspace root 写锁；
- `risk: 'read-only'` 语义保持不变，仍不占 Workspace 写锁；
- waiting 状态仍不占 Workspace 写锁，继续占 AgentSession 串行；
- Session/Agent 并发与背压不受写意图影响。

`SubmitTaskRequest`、`GatewayTaskSnapshot`（含 TaskDetail）与 `TaskQueue` 暴露/识别该字段；`TaskService` 创建任务时持久化该字段，未显式指定时可继承父任务的写意图。

### 1.2 TaskQueue v2 行为

`taskWritesWorkspace(task)` 现在为：

```ts
task.workspaceWriteIntent !== 'personal-shared-folder'
  && workspaceId 非空
  && task.risk !== 'read-only'
```

因此：

| 同 Workspace 任务组合 | 结果 |
|---|---|
| `workspace-root` + `workspace-root` | 互斥（保持现有写锁） |
| `workspace-root` + `personal-shared-folder` | 可并行（不同 Session） |
| `personal-shared-folder` + `personal-shared-folder` | 可并行（不同 Session） |
| `read-only` + 任意写任务 | 可并行 |
| `waiting_*` + 任意任务 | 不占 Workspace 写锁；仍占 Session |

claim 的事务内复检与进程内预检查均调用同一个 `taskWritesWorkspace`，不会出现预检查与事务内判定不一致。

### 1.3 持久化与迁移

- SQLite schema 升级到 **v34**：`tasks` 新增 `workspace_write_intent TEXT` 列与 `(workspace_id, workspace_write_intent, status)` 索引；
- 旧行该列为 NULL，读取时按缺省 `'workspace-root'` 语义处理，无需数据回填；
- InMemory / SQLite Repository 均读写该字段；
- 迁移期仍保留 `topic_id NOT NULL` 与旧队列回退，不影响本字段。

### 1.4 可信委派入口

- 公共 `POST /v1/tasks` 与 `TaskSubmissionService` 支持 `workspaceWriteIntent`；
- `InternalTaskSubmissionOptions` 新增 `workspaceWriteIntent`，供可信 Team 委派路径直接传入；
- `SubmitTaskRequest` 显式值优先于 internal 值；
- SF 线后续在 `team_delegate_task` 中传入即可，无需新增 schema 或修改 TaskQueue。

## 2. 请 SF 线配合的接线

建议在 `team_delegate_task` 创建 Worker 子任务时：

- 确定任务只写目标 Worker 自己的 personal shared folder 时，传入
  `workspaceWriteIntent: 'personal-shared-folder'`；
- 需要写 Workspace root / 项目根目录时，保持缺省或显式
  `workspaceWriteIntent: 'workspace-root'`；
- Coordinator/Integrator 根任务不改默认；
- 补一条集成测试：同一 Workspace 下 Coordinator 根任务活跃时，Worker 子任务
  （`personal-shared-folder`）可被 claim；两个 `workspace-root` 任务仍互斥；
- 若 `team_delegate_task` 允许调用方覆盖，请限制为常量子任务默认值，不接受任意模型文本透传。

## 3. 验证

- `packages/control/tests/task-queue.spec.ts`：
  - 同 Workspace 下 root 写任务占锁时，两个 `personal-shared-folder` Worker 任务可同时 claim；
  - 第二个 `workspace-root` 任务保持 queued，直到 root 释放；
- `apps/control-plane/tests/task-submission-service.spec.ts`：
  - 公共提交与 internal 委派选项均持久化到 Task；
- `packages/store-sqlite/tests/sqlite-store.spec.ts`：
  - v34 迁移、SQLite 重开恢复 `workspace_write_intent`。

命令结果：`pnpm typecheck` 通过；全量 `pnpm test` **231 files / 1318 tests** 通过；`pnpm pwa:build` 通过。
