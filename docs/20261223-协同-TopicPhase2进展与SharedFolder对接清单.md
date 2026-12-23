# 协同：Topic 降级 Phase 2 进展与 SharedFolder 对接清单

> 日期：2026-12-23  
> 面向：Topic/Workspace 线与 SharedFolder/share2x 线  
> 结论：Topic 线当前进展不阻塞 SF 线；SF1.6 与 BL1.x 已完成。后续 Workspace 项目根路径整合需要 Topic/Workspace 线提供三个稳定接口字段。
>
> **后续更新（2026-12-23）**：TP3.1 已合入；Workspace 任务路径、Team sync 可视化与 `workspaceWriteIntent` 写锁对接见 `docs/20261223-协同-TopicPhase3.1-共享目录路径与写锁对接.md`。

## 1. 本次检查到的 Topic 线进展

已合入并验证：

- `0ee9db2` / `d38fcdc`：Phase 0/1，Team/A2A、Team Session、审批、Federation 去除 Topic 硬依赖；真实 runtime 审批闭环通过；
- `4d4ded1` 等：Phase 2.1，新增 `Workspace` 存储、7 类记录 additive `workspaceId`、双写、回填、shadow 报告，以及 `/v1/workspaces` API/client/CLI；
- `43809f4` / `fe961a3` / `be3ef90`：Phase 2.2，`ConversationRoute` 成为 owner/user principal-scoped 路由权威；`/session new|list|use|resume` 可在无 Topic 时工作（迁移期使用隐藏 `topic-system-unfiled` 占位）；`AgentSessionPreference` 新键 `(agentId, workspaceId)` 优先、旧 Topic preference fallback。

并行进行中（工作区未提交，不阻塞 SF 线当前范围）：

- TP3.1 TaskQueue v2：已出现 `packages/control/src/task-queue.ts`、`SHE_QUEUE_MODE`/`SHE_QUEUE_WORKSPACE_LOCK`、TaskWorker v2 claim 与 `TaskRunner` 接入等未提交改动；方向为全局 scope-based claim（Session 串行、Workspace 写锁、Agent 并发）并保留 TopicQueue legacy adapter。收口前请以实际提交为准。

尚未开始：

- TP3.2 Schedule/Proposal/WorkTask/TaskExecutionGrant 范围迁移；
- TP3.3 Transcript/事件权限/UI/CLI/Gateway 去 Topic 强依赖；
- TP4.1 `topic_id` 可空与旧字段清理。

## 2. SF 线本次完成的对接面

- per-Agent shared folder 稳定 ID：`agent-<sha256(agentId).slice(0,16)>-shared`；
- `AgentSharedFolderService.planAgentMounts` 可跨 Agent 的所有启用 Team 重新计算 own rw + teammates ro，并保留非个人与显式跨 Team 挂载；
- `POST /v1/sandboxes/batch-lifecycle` 的 `mode=recreate&refreshSharedMounts=true` 可将重算结果随容器重建一次应用；
- `POST /v1/shared-workspaces/:id/share` 提供 owner/admin 侧显式 share2x（只读）；
- Team MCP 不再有 `team_send_file`，消息只传 `taskId` + `/shared/...` 路径；
- 跨主机/federation 继续保留控制面内部 broker transfer/export fallback，不暴露给模型。

## 3. 需要 Topic/Workspace 线配合的事项

### 3.1 Workspace.root 引用 shared folder（TP2.1 后续/TP3.2）

`Workspace.root` 已定义 `kind: 'shared-folder'` 方向。请 Workspace 线明确并保持以下合同：

```ts
interface WorkspaceRootSharedFolder {
  kind: 'shared-folder'
  /** broker shared resource id，不是容器内 /shared/... 路径 */
  resourceId: string
}
```

要求：

- API 创建/更新 Workspace 时，校验 `resourceId` 存在于控制面视图（`sharedWorkspaceService.get(resourceId)`），不接受任意宿主路径；
- 返回视图可附带解析后的 `mountPath`（`/shared/<resourceId>`），但持久化只存 `resourceId`；
- Workspace 删除/归档不得自动删除 broker shared resource 或其中文件；
- Topic 归档同样不得级联删除/卸载 shared resource。

### 3.2 Task/事件稳定暴露 `workspaceId`

SF 路径当前约定为：

```text
有 workspaceId: /shared/<agentSharedId>/projects/<workspaceId>/tasks/<taskId>/...
无 workspaceId: /shared/<agentSharedId>/tasks/<taskId>/...
```

该约定已在 SF 线 helper、Team prompt、Flat/Qoder 工具描述与 `main.ts` 任务 prompt 接线中落地；`Workspace.root.kind='shared-folder'` 仍是独立项目根挂载，不替代 personal folder 的项目命名空间。

需要 Topic/Workspace 线保证：

- 委派/提交 Task 时，控制面在调用 Agent 前即可得到稳定的 `workspaceId`（缺失时用既有 `default`/派生 Workspace，不要求 Agent 侧自行猜）；
- `TaskDetailView`、`GatewayTaskSnapshot`、Team 委派/消息上下文与相关事件包含可选 `workspaceId`；
- `taskId` 保持不可变且全局唯一（或按 Workspace 唯一但跨 Workspace 也不冲突），SF 文件路径只使用不可变 `taskId`，不从 Topic 序号推导；
- Workspace 与 Topic 无强制绑定：无 Topic 的任务同样写入 shared folder 路径。

### 3.3 TP3.x 不得恢复对 Topic 的文件/执行依赖

请保持 Phase 0 冻结口径：

- Topic 归档/暂停不阻断 ConversationRoute、Task、Team 委派或 shared folder 文件读写；
- 权限与可见性仍由 Principal / TeamGroup / Workspace / shared binding 决定，Topic 只做可选标签；
- PWA/CLI/Gateway 切换到 Workspace/Session 主入口时，保留现有 shared folder 路径显示与 `taskId` 关联；
- TP3.1 TaskQueue v2 claim 不得因 `topicId` 为空或占位 Topic 而跳过 shared folder 任务；若按 Workspace 加写锁，应只影响同一 Workspace 的写任务，不阻断不同 Agent 自己的 shared folder 结果写入。

### 3.4 大团队 shared mount 上限

当前每 sandbox 最多 16 个 shared mount，Team 超过 16 成员会在 `planAgentMounts` / `syncTeam` fail-closed。后续大团队方案需要 Workspace/Team API 侧配合二选一：

- Team 只读视图 shared resource（控制面一次性展开/更新）；或
- broker 介导读取接口（保留逐次访问审计）。

在方案落地前，不静默截断挂载，不把 16 上限改为隐式行为。

## 4. 当前无需 Topic 线配合即可继续的 SF 工作

- 大团队只读视图 / broker 介导读取设计；
- 跨主机/federation fallback 的实际接线（目前仅保留 broker 内部能力与文档口径）；
- PWA 对 shared folder / team-sync pending 的进一步可视化；
- 批量重建的 UI 体验与真实 Docker 冒烟。

## 5. 验证

本轮 SF/BL 改动通过：

- `pnpm typecheck`
- `pnpm test`（231 files / 1296 tests，包含 Topic 线当前未提交 TP3.1 工作区改动）
- `pnpm pwa:build`

新增/扩展测试：

- `apps/control-plane/tests/sandbox-batch-lifecycle-service.spec.ts`
- `apps/control-plane/tests/sandbox-batch-lifecycle-routes.spec.ts`
- `apps/control-plane/tests/agent-shared-folder-service.spec.ts`
- `apps/control-plane/tests/shared-workspace-routes.spec.ts`
