# 协同：Topic Phase 3.1 后的 SharedFolder 路径与 Workspace 写锁对接

> 日期：2026-12-23  
> 面向：Topic/Workspace 线与 SharedFolder/share2x 线  
> 对应：`docs/20261223-Topic降级-Phase3.1-TaskQueueV2.md` §5.2、`docs/20261223-协同-TopicPhase2进展与SharedFolder对接清单.md`  
> 结论：TP3.1 已合入，Workspace 路径整合与 SF 收尾可视化已完成；Workspace 写锁与 Team personal shared folder 的边界需要 Topic 线增加显式写意图信号。
>
> **后续更新（2026-12-23）**：Topic 线已在 `d5b5063` 落地 `workspaceWriteIntent`（SQLite schema v34、TaskQueue 判定、公共/内部提交入口与测试）；SF 线已在 `team_delegate_task` 为 Worker 子任务默认设置 `workspaceWriteIntent: 'personal-shared-folder'`，并允许 Coordinator 通过受控枚举显式请求 `workspace-root`，同时补充 TaskQueue 集成测试。本文件 §2/§3 中“待 Topic 落地/待 SF 接线”的条目均已完成。

## 1. 本轮 SF 线已完成

### 1.1 Workspace 路径约定已定稿并落地

任务目录按 `Task.workspaceId` 是否存在选择稳定路径：

```text
workspaceId 非空:
/shared/<agentSharedId>/projects/<workspaceId>/tasks/<taskId>/
  brief.md
  inputs/
  notes/
  result.md
  result/

workspaceId 为空（legacy / 未归类任务）:
/shared/<agentSharedId>/tasks/<taskId>/
  brief.md
  inputs/
  notes/
  result.md
  result/
```

- `personalTaskRoot(agentId, workspaceId?)` 与 `personalTaskDir(agentId, taskId, workspaceId?)` 为唯一 helper；`workspaceId`/`taskId` 必须为单一路径段，`/`、`\`、`.`、`..` 等会被 `invalid_request` 拒绝；
- `Workspace.root.kind='shared-folder'` 仍是独立项目根挂载（`/shared/<workspaceResourceId>` 或 host grant），**不**与 personal shared folder 的项目命名空间混淆；
- `TaskRunner` 把 `task.workspaceId` 传入 `promptContextForTask`，Team prompt 与文件交接提示据此生成精确的当前任务目录；`Current Workspace` 与 `Current task` 分开注入；
- `team_delegate_task` 的 Workspace 继承沿用 TP3.1：优先父任务 `workspaceId`，其次 actor `workspaceId`；
- Team MCP 工具描述（Flat MCP 与 Qoder adapter）同步说明 workspace 任务路径；不含 `team_send_file`；
- `taskId` 仍由 `TimeOrderedIdGenerator` 全局唯一且不可变；路径不依赖 Topic 序号。

### 1.2 PWA / Client 收尾

- `@she/client` 新增 `syncTeamSharedFolders(input)`；
- PWA `shared-workspaces` API 新增 `syncTeamSharedFolders`；
- `SharedWorkspacePanel` 新增：
  - personal shared folder 计数与卡片标记；
  - Team 选择 + rebind 开关 + “同步 Team 挂载”重试入口；
  - 逐 Agent 同步结果（`ok/skipped/failed`、changed、folderCreated、reason、sandboxName）；
  - 每 sandbox 16 个 shared mount fail-closed 与任务路径说明。
- `AgentGroupAuditEventView` 增加可选 `pending` 投影，`AgentGroupService.listAudit` 映射 `agent_group.shared_folders_pending_rebind` 的逐 Agent 结果；PWA Teams 审计页可直接展示待重绑原因与失败项。

## 2. 请 Topic 线配合：Workspace 写锁不得阻塞 personal shared folder 写入

### 2.1 问题

TP3.1 §5.2.1 已指出：当前 `taskWritesWorkspace(task)` 只判断 `workspaceId` 非空且 `risk !== 'read-only'`。Team 委派子任务会继承父任务/actor 的 `workspaceId`，因此 Coordinator 与多个 Worker 可能在同一个 Workspace 上被 Workspace 写锁串行化，即使按目标模型 Worker 只写自己的 personal shared folder。

### 2.2 建议的显式合同

请 Topic 线在 TaskQueue / Task schema 增加可审计的显式写范围，而不是让 SF 线把任务误标为 `risk: 'read-only'`：

```ts
// additive, 缺省兼容旧行为
readonly workspaceWriteIntent?: 'workspace-root' | 'personal-shared-folder'
```

约定：

- 缺省或 `'workspace-root'`：保持当前 Workspace 写锁行为（兼容旧任务）；
- `'personal-shared-folder'`：任务只写目标 Agent 自己的 personal shared folder，不占 Workspace 写锁；仍受 Session 串行与 per-Agent 并发/背压约束；
- `team_delegate_task` 委派的 Worker 子任务默认可设 `'personal-shared-folder'`；Coordinator / Integrator 的根任务保持 `'workspace-root'`；
- 如果任务仍需写 Workspace 根/项目目录，则必须显式使用 `'workspace-root'`；
- 持久化建议：SQLite additive 列 + backfill `'workspace-root'`；迁移 dry-run 可统计两类任务数量；
- 测试建议：同 Workspace 下 Coordinator 根任务运行中，Worker 子任务（`personal-shared-folder`）可并发 claim；两个 `'workspace-root'` 任务仍互斥；`read-only` 与 waiting 语义保持不变。

在 Topic 线实现该字段前，SF 线不会在 `team_delegate_task` 中伪标 `read-only`，也不会绕过 TaskQueue；只会在文档与 tool/prompt 中维持“Worker 写自己的 shared folder，项目根默认单写者”的约定。

### 2.3 已满足/保持的 TP3.1 对接项

- `TaskDetailView` / `GatewayTaskSnapshot` / `TaskRunner` / Team 委派与消息上下文继续携带可选 `workspaceId`；
- Topic 归档/缺失不影响 Task claim、Session 或 shared folder；
- Workspace root 校验只存 `resourceId`、视图解析 `mountPath`，归档不删除/卸载 broker shared resource；
- 无 Topic 任务仍可进入 shared folder 路径；无 Workspace 任务回退 `/shared/<agentSharedId>/tasks/<taskId>/`。

## 3. SF 线后续

已闭环（2026-12-23）：

- Topic 线落地 `workspaceWriteIntent` 后，SF 线已在 `team_delegate_task` 为 Worker 子任务默认写入 `workspaceWriteIntent: 'personal-shared-folder'`；Coordinator 可在确有根目录写入需求时传入受控枚举 `workspaceWriteIntent: 'workspace-root'`，非法值被 parser 拒绝；Coordinator/Integrator 根任务保持缺省/`workspace-root`；`team-tool-service.spec.ts` 增加同 Workspace 根任务占锁时 Worker 可 claim、第二个 root 仍 queued，以及受控枚举正负例集成测试。

仍未完成：

1. 大团队 > 16 shared mounts：Team 只读视图或 broker 介导读取设计，继续 fail-closed；
2. 跨主机/federation fallback 实际接线（当前保留 broker 内部 transfer/export 能力与内部合同，尚无跨主机传输通道）；
3. 真实 Docker 环境批量 recreate/restart 冒烟与 model-proxy assignment 重应用提示。

## 4. 验证

新增/扩展测试：

- `apps/control-plane/tests/agent-shared-folder-service.spec.ts`：workspace/legacy task 目录、非法路径段；
- `apps/control-plane/tests/team-prompt-context.spec.ts`：workspace 任务目录、Current Workspace、shared-folder handoff；
- `apps/control-plane/tests/agent-group-service.spec.ts`：pending audit 投影；
- `packages/client/tests/client.spec.ts`：`syncTeamSharedFolders` 请求/响应；
- `apps/control-plane/tests/team-tool-service.spec.ts`：`team_delegate_task` 默认 personal 写意图、受控 `workspace-root` 覆盖与非法值拒绝，以及同 Workspace 根任务持锁时 Worker 子任务可 claim / 第二个 root 保持 queued。

命令：

```sh
pnpm typecheck
pnpm build
pnpm vitest run apps/control-plane/tests/agent-shared-folder-service.spec.ts \
  apps/control-plane/tests/team-prompt-context.spec.ts \
  apps/control-plane/tests/agent-group-service.spec.ts \
  packages/client/tests/client.spec.ts --reporter=dot
pnpm pwa:build
```
