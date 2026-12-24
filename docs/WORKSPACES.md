# Workspace 授权与叶子目录策略

> 状态：T6.5 首版（授权注册表 + PWA 页面）；broker 实际挂载强制执行仍待接入迁移 UI
> 代码：
> - `apps/companion/workspaces.mjs`
> - `apps/companion/server.mjs`
> - `apps/pwa/src/components/WorkspaceAuthorizationPanel.vue`
> - `docs/WORKSPACES.md`

## 1. 目标

Workspace 授权页用于显式登记用户允许 agent 访问的目录，并记录权限意图：

```text
read-only
read-write
```

原则：

- 只接受明确的叶子目录；
- 拒绝文件系统根目录；
- 拒绝用户 home 本身；
- 拒绝受保护系统路径；
- 不读取目录内容；
- 不执行 sudo；
- 授权记录只保存路径、标签和权限意图。

## 2. 授权注册表

默认路径：

```text
$XDG_CONFIG_HOME/she/workspaces.json
回退 ~/.config/she/workspaces.json
```

可覆盖：

```text
SHE_WORKSPACE_REGISTRY
```

权限：目录 0700，文件 0600。

记录示例：

```json
{
  "id": "ws-a6b3dc357be0",
  "label": "demo project",
  "path": "/home/user/projects/demo",
  "realPath": "/home/user/projects/demo",
  "mode": "read-write",
  "authorizedAt": 1760000000000
}
```

ID 由 realpath 的 SHA-256 前缀生成，同一真实目录重复授权会更新记录。

## 3. 路径规则

允许：绝对路径、存在、目录、当前用户可读；read-write 模式必须可写。

拒绝：

- `/` 或 Windows drive root；
- 用户 home 本身；
- `/home`、`/Users`、`/mnt`、`/media`、`/Volumes`、`/tmp` 等范围过大的容器目录本身；
- `/etc`、`/usr`、`/bin`、`/sbin`、`/lib`、`/boot`、`/dev`、`/proc`、`/sys`、`/run` 等受保护系统路径；
- 不存在的路径、非目录；
- read-write 授权但不可写。

symlink 会先 `realpath`，再按真实路径校验和判重。

## 4. Companion API

```text
GET    /api/workspaces
POST   /api/workspaces
DELETE /api/workspaces/:id
```

POST body：

```json
{
  "label": "demo project",
  "path": "/home/user/projects/demo",
  "mode": "read-write"
}
```

写操作要求 `X-SHE-Local-Action: 1`。响应包含 registry 路径、授权列表、exists/isDirectory/readable/writable、leafAuthorized 和 warnings。

## 5. PWA Workspaces 页面

页面支持查看授权、新增、选择 read-only/read-write、删除，并显示 realpath、r/w 权限、叶子目录状态和 warning。

## 6. Workspace 与 Sandbox 的关系

```text
Workspace = 用户授权的项目目录，可被 agent 长期使用
Sandbox    = 可重建的执行环境和运行时存储
```

- 不绑定 workspace 时，容器的 `/workspace` 只是 sandbox 本地 scratch；
- 绑定 read-write 授权目录时，broker 把它挂载为 `/workspace`；
- read-only 授权目录可用于 `/legacy` 只读参考，不作为项目写工作区；
- worker 可以只靠 `/inbox`、`/outbox` 交付，不必拥有 workspace；
- main/长期 worktree agent 推荐绑定明确 workspace；
- 删除 sandbox 不删除外部 workspace。

## 7. 强制边界

本版是授权策略注册表，不直接挂载宿主机目录。真正的目录挂载必须通过 broker 的 `hostMounts` 路径：broker 再次 realpath，拒绝根目录、home 本身、受保护系统路径、非目录，并强制 `/legacy` 和凭据 home 挂载只读。

当前限制：

- worker 的直接 workspace 模式仍由 `SHE_WORKSPACE_PATH` 决定，不读取本注册表的 read-only 策略；
- Agent Migration 已要求来源目录从授权列表选择，并在计划中记录 `workspaceAuthorizationId`；
- read-only 授权可在 Agent Migration 中用于新建 workspace 的 `/legacy` 只读挂载；
- 复用为 `/workspace` 时必须选择 read-write 授权；
- 后续仍需把 worker 直接模式与授权策略统一，才能对 worker 本身强制 read-only。

因此 T6.5 标记为部分完成，不能把本页的 read-only 选择误解为已经对 worker 强制只读。

## 8. 验收

- [x] 叶子目录校验；
- [x] root/home/系统路径拒绝；
- [x] read-only/read-write 权限意图；
- [x] 0600 registry；
- [x] PWA 新增/删除/列表；
- [x] warning 显示；
- [x] broker 侧已有二次校验与只读强制；
- [x] Agent Migration 强制绑定授权 ID；
- [ ] worker/sandbox 统一读取授权策略；
- [ ] macOS/Windows 真机验收。


## 9. 当前语义澄清（重要）

Workspaces 页面不是“对所有 sandbox agent 自动开放目录”的全局 ACL。

准确语义：

```text
Workspace Grant
  = 安全目录白名单 + read-only/read-write 权限意图
```

Sandbox 创建时必须显式选择一个 Grant，PWA 才会生成：

```text
hostMounts[target.kind=workspace]
```

Broker 会再次 realpath 校验后挂载；未选择时 `/workspace` 是 sandbox scratch。

当前限制：

- 一个 sandbox 最多一个 workspace mount；
- 同一个 Grant 可被多个 sandbox 重复选择，当前没有 writer lock；
- 删除 Grant 只影响未来创建选择，不会卸载已有容器；
- 修改 Grant 权限不会动态更新已运行 sandbox；
- PWA 创建 Sandbox 时发送结构化 `workspaceGrant { id, label }`，并兼容旧 label 回溯；SandboxView 暴露 workspaceMount 供 UI 展示使用情况；
- worker 直接模式仍不读取该 Grant registry。

后续建议：

- 增加 WorkspaceGrant ↔ SandboxBinding 持久化；
- 删除被引用 Grant 时显示受影响 sandbox；
- 增加同一目录多 writer 警告或排他策略；
- 将 Grant 审批、挂载和生命周期审计统一到 Topic/Agent 资源模型。


## 10. Team 共享目录与 share2x（2026-12-23 更新）

除用户授权的 Workspace Grant 外，broker 支持受控的 Team 共享目录：

- 资源由 broker 管理，容器内固定路径为 `/shared/<resourceId>`；
- 同一资源最多一个 sandbox 以 rw 挂载，其他授权 sandbox 以 ro 挂载；
- 创建 sandbox 时通过 `SandboxSpec.sharedMounts` 绑定，或停止后通过 `recreate({ sharedMounts })` 重绑；
- 控制面提供 `/v1/shared-workspaces` API 与 Agent 工具 `team_shared_workspace`；
- 控制面 rebind 需要 Agent 空闲，忙碌时 fail closed；
- 用户可通过 `POST /v1/shared-workspaces/:id/files` 写入共享输入（例如 downloads）；
- Coordinator 可通过 `team_shared_workspace` 向同 Team 成员授权，并在 `team_delegate_task` / `team_send_message` 中附带 `sharedWorkspaces` 引用；
- 共享资源支持可选 `expiresAt` TTL，broker 会清理到期且未挂载的资源；
- PWA Workspaces 页面提供创建、绑定、上传与 TTL 展示。

### 10.1 Per-Agent shared folder（share2team）

- 每个 Team Agent 拥有一个稳定 personal shared folder：`agent-<sha256(agentId).slice(0,16)>-shared`；
- 资源创建时设置 `ownerAgentId = Agent id`，不新增 `kind`/`teamGroupId` schema 字段；
- 自己的 sandbox 以 rw 挂载到 `/shared/<agentSharedId>`；星型可见性：Coordinator 对每个 Worker folder ro，每个 Worker 只对 Coordinator folder ro，Worker 之间默认不互挂；
- Team Agent 创建时由 `AgentSharedFolderService.prepareTeamAgentMounts` 在容器创建前准备挂载计划；
- Team 成员加入/移除后由 `agent_group` 成员变更钩子触发 `syncTeam` / `reconcileAfterMemberRemoved`；
- 运行中 sandbox 仅在空闲时 stop→recreate→start；忙碌成员跳过并写入 `agent_group.shared_folders_pending_rebind` 审计事件，不会静默打断任务；
- `ensureTeamSharedSpace(teamGroupId)` / `POST /v1/shared-workspaces/team-shared-space`（兼容旧 `POST /v1/shared-workspaces/team-sync`）可一键创建/重算星型挂载；Coordinator 切换后自动重算；`@she/client.syncTeamSharedFolders`、`ensureTeamSharedSpace` 与 PWA Shared Workspaces 的 Team 面板可显式执行并展示逐 Agent 结果；
- 自动同步的 pending 结果通过 `agent_group.shared_folders_pending_rebind` 审计事件记录，`AgentGroupAuditEventView.pending` 投影后在 PWA Teams 审计中可见；
- 每个 sandbox 仍受 16 个 shared mount 上限约束；Worker 恒为 own rw + Coordinator ro 两个挂载，不随 Team 人数增长；Coordinator 需要 own + 全部 Worker folder，超过 16 时仅 Coordinator 项 fail closed（`mount_limit_exceeded`）；
- `share2x`（指定 Agent ro）继续由 `PUT /v1/shared-workspaces/:resourceId/bindings/:agentId`、`POST /v1/shared-workspaces/:id/share` 或 `AgentSharedFolderService.sharePersonalFolderWithAgent` 完成。

### 10.2 Team 内文件交接约定

- Team MCP 不再暴露 `team_send_file`；文件不通过消息或 outbox→inbox 拷贝传递；
- Agent 只写自己的 personal shared folder：
  - Task 有 `workspaceId`：`projects/<workspaceId>/tasks/<taskId>/{brief.md,inputs/,notes/,result.md,result/}`；
  - 无 `workspaceId`（legacy/未归类）：`tasks/<taskId>/{brief.md,inputs/,notes/,result.md,result/}`；
  - helper：`personalTaskRoot(agentId, workspaceId?)` / `personalTaskDir(agentId, taskId, workspaceId?)`；
- `Workspace.root.kind='shared-folder'` 是独立项目根挂载，不替代、也不混入 personal shared folder 的 `projects/<workspaceId>` 命名空间；
- Team prompt 由 `Task.workspaceId` 生成精确任务目录并注入 `Current Workspace`；Flat MCP / Qoder 工具描述同步说明；
- `team_send_message` 只传 `taskId`、状态和 `/shared/...` 路径指针，不贴大段正文；
- Worker 将结果写到自己的 shared folder，Coordinator 已 ro 挂载并直接读取；
- `/outbox` 保留给用户 artifact（`task_publish_artifact`）及临时产出；`/inbox` 保留用户附件与 legacy fallback；
- broker 内部 `transferOutboxFile` / `exportOutboxFile` / `publishOutboxFileToSharedResource` 继续保留，供跨主机/federation/用户导出 fallback 使用，但不作为 Team MCP 工具暴露给模型。

### 10.3 跨 Team share2x 与 owner/admin 边界

- 同 broker 跨 Team 共享优先使用 shared folder ro 挂载，不复制文件；
- owner/admin 专用入口：`POST /v1/shared-workspaces/:resourceId/share`，只接受 ownerAgentId 与 deterministic personal folder id 匹配的资源，body `{ targetAgentId, rebind? }`；
- 既有 `PUT /v1/shared-workspaces/:resourceId/bindings/:agentId` 仍保留，用于任意共享资源的显式 ro/rw 绑定；rw 仅 owner 可绑定；
- PWA 个人共享目录卡片提供“共享（只读）”快捷动作，普通共享目录仍提供完整绑定控件；
- 跨主机/federation 无法共享挂载：不向模型暴露 `team_send_file`，由控制面内部按需调用 broker `transferOutboxFile` / `exportOutboxFile` / `publishOutboxFileToSharedResource` fallback；同主机优先 ro 直读；
- 直接读取 shared folder 不产生逐文件读取审计，仅保留挂载关系与操作审计。

### 10.4 批量刷新 shared mounts

`POST /v1/sandboxes/batch-lifecycle` 在 `mode=recreate&refreshSharedMounts=true` 时：

- 对每个目标 Agent 汇总其所有启用 Team 的成员，重新计算 own rw + teammates ro；
- 保留非 personal shared workspace 与显式跨 Team personal ro 挂载；
- 超过 16 个 shared mount 时对单项目 fail-closed，不停止该 sandbox；
- 规划结果随 `broker.recreate({ sharedMounts })` 一次应用；
- restart 不支持 `refreshSharedMounts`（返回 400），因为 restart 不重建容器挂载。

### 10.5 Workspace 写锁与 Team personal shared folder 边界

- Team 委派子任务继续继承 `workspaceId`，以保持项目范围、事件和文件路径一致；
- 但按目标模型 Worker 只写自己的 personal shared folder，不应因同 Workspace 的写锁而被串行化；Coordinator/Integrator 的项目根写入仍需互斥；
- Task 通过 additive `workspaceWriteIntent: 'workspace-root' | 'personal-shared-folder'` 显式声明写范围（缺省按 `workspace-root` 兼容）；
- `TaskQueue` 的 `taskWritesWorkspace` 对 `workspaceWriteIntent === 'personal-shared-folder'` 返回 false：该任务不占 Workspace 写锁，但仍受 AgentSession 串行与 per-Agent 并发/背压约束；`risk: 'read-only'` 与 waiting 语义不变；
- `team_delegate_task` 创建 Worker 子任务时默认写入 `workspaceWriteIntent: 'personal-shared-folder'`；只有 Coordinator 显式传入受控枚举 `workspaceWriteIntent: 'workspace-root'` 时才写根目录（Zod/协议 schema 与实际 parser 均做严格枚举校验，不接受任意字符串）；Coordinator/Integrator 根任务保持缺省/`workspace-root`；Worker 写根目录不能通过伪装 `risk: 'read-only'` 绕过写锁；
- 集成测试覆盖：同一 Workspace 下 Coordinator 根任务持有写锁时，Worker 子任务仍可 claim；第二个 `workspace-root` 任务保持 queued。详见 `docs/20261223-协同-TopicPhase3.1-共享目录路径与写锁对接.md` 与 `docs/20261223-协同-TopicPhase3.1-写意图实现答复.md`。

设计细节见 `docs/20261223-规划-Team文件交接与低Token协作.md` 与 `docs/20261223-设计-共享目录与Topic降级协同迁移.md`。
