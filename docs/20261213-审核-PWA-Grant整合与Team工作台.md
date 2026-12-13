# 审核：PWA Grant 呈现整合与 Team 工作台重构

> 日期：2026-12-13
> 状态：现状审核 + 重构建议
> 范围：PWA Teams/授权 UI、Grant 领域模型、团队级授权汇总、审计与后续任务拆分
> 关联：`docs/20261213-设计-人机小团队能力矩阵与SHE入口路由.md`

## 0. 结论

Grant 当前“多而散”主要不是领域模型错误，而是**信息架构问题**：

- WorkerGrant、ApprovalGrant、TaskExecutionGrant、Workspace grant 语义不同，不能合并成一张表；
- 但它们都可以被理解为“某个 principal/agent 在某个范围可执行某类动作”；
- PWA 应提供 Team 作用域的授权汇总视图，保留独立领域服务作为唯一事实源；
- 不建议把所有 grant 硬塞进一个泛化 grant 表，否则会破坏现有的审批、任务执行、worker 池和文件边界。

建议做法：

```text
领域层继续分开
  + 新增 Team 作用域的只读授权汇总 view
  + PWA Teams 页面增加“授权”tab
  + 全局 Grants 页面保留为跨团队管理入口
```

## 1. 当前 Grant 类型盘点

### 1.1 WorkerGrant

- protocol：`packages/protocol/src/management.ts`
- API：`apps/control-plane/src/routes/agent-groups.ts`
- 含义：principal/tenant 被允许使用 shared public worker pool。
- 关键字段：`groupId`、`principalId`、`tenantId`、`allowedCapabilities`、`maxConcurrentTasks`、`maxQueuedTasks`、`priority`、`expiresAt`。
- 当前 PWA：**没有看到 Team 页面内的 WorkerGrant 管理 UI**；API 已存在。

### 1.2 ApprovalGrant

- protocol：`packages/protocol/src/approval-grant.ts`
- PWA：`apps/pwa/src/pages/ApprovalGrantsPage.vue`
- 含义：用户显式授权 Team Leader 代批指定工具/风险范围的 permission approval。
- 关键字段：`teamGroupId`、`granteeAgentId`、`scope.toolKinds`、`scope.maxRisk`、`maxUses`、`expiresAt`。
- 它只影响 permission approval，不创建 Task，也不替代 TaskExecutionGrant。

### 1.3 TaskExecutionGrant

- protocol：`packages/protocol/src/task-execution-grant.ts`
- PWA：`apps/pwa/src/pages/TaskExecutionGrantsPage.vue`
- 含义：允许指定 Agent 在某个 Topic 中按风险/预算/子任务数量自动推进 proposal/任务。
- 关键字段：`granteeAgentId`、`topicId`、`allowedRisk`、`maxBudget`、`maxChildTasks`、`maxDelegationDepth`、`maxUses`、`expiresAt`。
- 它和 approval permission 是两条不同授权线。

### 1.4 Workspace grant

- protocol：`packages/protocol/src/sandbox.ts` 的 `workspaceGrant`，以及 sandbox host mount/workspace 选择。
- PWA：Sandboxes 创建流程和 WorkspaceAuthorizationPanel。
- 含义：Sandbox 可选用哪个宿主机/工作区目录。
- 不是任务权限，也不是审批权限，必须在 sandbox 创建/迁移上下文中管理。

### 1.5 其他易混淆概念

- Agent `agentRole`：当前是静态组织角色，不是 grant；
- Team membership：Agent 是否属于 TeamGroup，不是用户授权；
- `TaskExecutionGrant`：不是 WorkerGrant；
- `ApprovalGrant`：不是“用户授权 Agent 执行任何任务”。

## 2. 当前 PWA 信息架构问题

1. `ApprovalGrantsPage` 和 `TaskExecutionGrantsPage` 是两个独立顶级页面，用户必须理解领域才能找到正确入口。
2. `TeamsPage` 当前展示成员、Topic、任务、消息、审计，但**没有 Team 级授权视图**。
3. WorkerGrant 已有 API、没有对应 Team 页面，容易形成“API 存在但不可发现”。
4. Workspace grant 在 Sandboxes/Workspaces 中发现，和 Team 授权不在同一心智模型。
5. 多个页面都叫 Grant，但中心对象分别是：
   - principal 使用 worker pool；
   - leader 代批 permission；
   - leader 自主创建/分发任务；
   - sandbox 访问宿主机目录。
6. 现有 grant 字段命名不完全统一：`WorkerGrantView.id`、`ApprovalGrantView.grantId`、`TaskExecutionGrantView.grantId`。
7. 缺少统一视图：
   - 某 Team 当前有哪些有效授权；
   - 谁授权给谁；
   - 还剩多少次/多久过期；
   - 最近是否被使用；
   - 对应审计事件在哪里。

## 3. 建议的信息架构

### 3.1 Teams 页面增加“授权”tab

建议 Team 详情页改成清晰的 tab：

```text
概览 / 成员 / 能力矩阵 / 授权 / 任务 / 消息 / 审计
```

“授权”tab 按意图分组，而不是按数据库表分组：

```text
A. 团队执行授权
   - WorkerGrant：使用共享 worker pool
   - 显示 group、principal/tenant、能力、并发/队列、过期时间、优先级

B. 协调与代批授权
   - ApprovalGrant：允许哪个 Agent 代批哪些工具/风险
   - 显示 grantee、toolKinds、maxRisk、使用次数、过期时间

C. 任务推进授权
   - TaskExecutionGrant：允许哪个 Agent 在哪个 Topic 自动推进任务
   - 显示 grantee、topic、risk、预算、子任务数、 delegation depth、过期时间

D. 文件/工作区授权
   - Workspace grant：sandbox 能访问哪些宿主机目录
   - 以 sandbox/workspace 为维度展示，不直接合入 agent grant
```

### 3.2 全局 Grants 页面保留

全局页面用于：

- 跨 Team 查询；
- 安全审计；
- 批量吊销；
- 管理员排障。

但日常创建/查看应尽量从 Team 卡进入，因为用户心智是“给这个团队配授权”，而不是“先选 grant 类型再选团队”。

### 3.3 命名建议

UI 文案不要统一叫 Grant：

```text
WorkerGrant      -> 共享执行池授权
ApprovalGrant    -> 工具代批授权
TaskExecutionGrant -> 任务推进授权
Workspace grant  -> 工作区访问授权
```

底层类型名保留，避免迁移成本；UI 使用业务语言。

## 4. 建议的数据/API 设计

### 4.1 不合并底层表

保持：

- `worker_grants`
- `approval_grants`
- `task_execution_grants`
- workspace/sandbox mount 配置

原因：

- 生命周期不同；
- principal/actor 不同；
- 授权对象不同；
- 撤销和审计语义不同；
- 合并会导致大量 nullable 字段和错误校验。

### 4.2 新增只读汇总 view

```ts
interface TeamAuthorizationSummaryView {
  teamId: string
  workerGrants: readonly WorkerGrantView[]
  approvalGrants: readonly ApprovalGrantView[]
  taskExecutionGrants: readonly TaskExecutionGrantView[]
  workspaceGrants: readonly TeamWorkspaceGrantRefView[]
  effectivePermissions: readonly EffectiveTeamPermissionView[]
}
```

第一阶段可以由 PWA 并行调用现有 API 组合；等接口稳定后再加服务端 aggregate endpoint：

```text
GET /v1/agent-groups/:id/authorization-summary
```

### 4.3 Effective permission view

建议同时给出“有效权限”而不是只列 grant 原始记录：

```ts
interface EffectiveTeamPermissionView {
  subjectKind: 'agent' | 'principal' | 'tenant'
  subjectId: string
  action: 'use-worker-pool' | 'approve-permission' | 'execute-task' | 'access-workspace'
  scope: Readonly<Record<string, unknown>>
  active: boolean
  reason?: string
  expiresAt?: number
  sourceGrantId: string
}
```

这样 owner 一眼能看到：

- 这个 Agent 当前能不能代批；
- 这个 principal 还能不能用公共池；
- grant 为什么无效（过期/吊销/已达使用上限）。

## 5. UI 组件建议

避免每个页面重复实现 grant 表单和列表，建议抽组件：

```text
GrantSummaryCard.vue
  - 标题、状态、差量字段、过期时间、使用次数
  - 展开详情
  - 撤销按钮

GrantGroupSection.vue
  - 按 intent 分组
  - 空态解释
  - 新建入口

GrantExpiryBadge.vue
  - active / expiring / expired / revoked / exhausted
```

Team 页面内：

```text
[成员] [能力] [授权] [任务] [消息] [审计]

授权
  [共享执行池授权]  2 项    [新建]
  [工具代批授权]    1 项    [新建]
  [任务推进授权]    0 项    [新建]
  [工作区授权]      3 项    [查看 Sandboxes]
```

## 6. 结构审核建议

### 6.1 应当保留的边界

- `TeamToolService` 不应自己管理 grant 生命周期；
- `AgentGroupService` 不应变成所有 grant 的超级服务；
- PWA 不直接拼接底层存储；
- 所有 grant 创建/撤销必须经对应 domain service，写审计事件；
- Team 页面只消费视图，不绕过授权服务。

### 6.2 建议的代码分层

```text
packages/protocol
  - 新增 TeamAuthorizationSummaryView / EffectiveTeamPermissionView

apps/control-plane/src
  - 新增 team-authorization-query-service（只读组合）
  - 复用 WorkerGrantRepository / ApprovalGrantRepository / TaskExecutionGrantRepository
  - 不新增第二套 grant 状态

apps/pwa/src
  - TeamsPage 增加授权 tab
  - GrantSummaryCard / GrantGroupSection 复用组件
  - 现有 ApprovalGrantsPage / TaskExecutionGrantsPage 保留全局管理
```

### 6.3 审计要求

需要在 Team 时间线看到：

```text
worker_grant.created / updated / revoked
approval_grant.created / revoked
task_execution_grant.created / revoked
workspace_grant.selected / unselected（或其等价 sandbox 审计）
```

审计投影建议统一带：

- `teamGroupId`；
- `grantKind`；
- `grantId`；
- `subjectId`；
- `action`；
- `expiresAt`；
- `reason`。

不必把敏感 scope 内容全文复制进审计摘要。

## 7. 与能力矩阵/入口路由的关系

Grant 页面不应和能力矩阵混在一起：

- 能力矩阵回答：“这个 Agent runtime 技术上能做什么？”
- Grant 回答：“谁被允许让它做这些事？”
- 有效能力 = runtime capability ∩ policy/grant。

建议 Team 页面顶部显示一张简洁的有效能力摘要，例如：

```text
本团队 coordinator 候选：
  - OpenCode-A  可协调 / Team 工具 full
  - dsh-web-B   仅执行 / 无 Team 工具
```

然后在“授权”tab 展开细粒度 grant。

## 8. 任务拆分建议

第一阶段（可直接推进）：

- [ ] 新增 `AgentCapabilityProfile` 或等价 view；
- [ ] runtime diagnostics 输出四项能力；
- [ ] PWA Agent 选择/团队成员卡片显示只读能力矩阵；
- [ ] dsh-web 明确标记 `coordinate=false / teamTools=none`；
- [ ] Connector/coordinator 校验改为使用能力 profile；
- [ ] 测试覆盖能力探测、降级、不可手工提升。

第二阶段（可直接推进）：

- [ ] Connector `routingMode` 与 ConversationRoute；
- [ ] owner/user principal 边界；
- [ ] Team 页面授权 tab；
- [ ] 授权汇总 view 与共享组件；
- [ ] 旧 fixed-agent connector 回归测试。

第三阶段（后续）：

- [ ] 任务级 coordinator assignment；
- [ ] ExecutionSlot/ResourcePool/admission；
- [ ] per-session workspace/lock；
- [ ] 多 worker replica 与自动扩缩容。

## 9. 验收标准

- 从 Team 卡可以找到该团队的全部授权类型；
- WorkerGrant 不再“只有 API 没有 UI”；
- 一个团队的有效授权、过期授权、吊销授权可一眼区分；
- 底层 grant 表不合并，服务边界不被破坏；
- 授权创建/撤销进入 Team 审计时间线；
- 能力矩阵和 Grant 职责不混淆；
- 现有 ApprovalGrants/TaskExecutionGrants 页面和 API 不回归。

## 10. 结论

**Grant 应整合的是视图和入口，不是底层数据模型。**

Team 工作台是 owner 的自然操作中心，应该把“成员、能力、授权、任务、消息、审计”放在一起；同时保留独立 domain grant service 和全局管理页。这样既能消除“好多个 grant”的认知负担，又不会引入一个语义混乱的超级 grant 表。

## 11. 代码/功能/结构审核发现

以下是本轮静态审核的主要发现，按优先级记录。

### P1：Agent 能力 profile 尚未成为协议对象

- 现状：`AgentInstanceView.capabilities` 是 adapter capability 字符串列表；Team MCP 是否可用主要出现在 diagnostics check 和非结构化 `info` 中。
- 影响：PWA 无法稳定地展示四项能力，也无法用统一规则阻止 dsh-web 被选为 coordinator。
- 建议：新增结构化 `AgentCapabilityProfile` view，由 runtime driver/manager 生成；PWA 只消费 view。

### P1：Connector 仍按静态 secretary 角色校验

- 位置：`apps/control-plane/src/connector-routing.ts`、`apps/control-plane/src/main.ts`。
- 现状：Connector 必须绑定 `agentRole=secretary`，且绑定不可变。
- 影响：无法表达“direct entry agent”和“team coordinator entry”的差别。
- 建议：保留旧 fixed-agent 兼容，但校验逐步改为 `canBeEntry`；team-coordinator 模式额外要求 `canCoordinate && teamTools=full`。

### P1：Team 工具权限仍大量依赖 `agentRole`

- 位置：`apps/control-plane/src/team-tool-service.ts`、`coordination-service.ts`、`agent-group-service.ts`。
- 现状：secretary/worker 的方向限制、委派和单 secretary 团队约束均来自静态角色。
- 影响：动态 coordinator 和扁平团队会与静态角色冲突。
- 建议：短期保留角色做兼容；中期引入 task-scoped coordinator/assignee 和能力校验，避免把所有协调权限绑定到 secretary 身份。

### P1：dsh-web 的 Team MCP 缺口需要显式结构表达

- 位置：`apps/control-plane/src/agent-runtime/dsh-web-driver.ts`。
- 现状：diagnostics 明确 `team-tools` 为 warn，`info.teamTools='prompt-context-only'`。
- 影响：这是正确的 runtime 事实，但尚未进入能力 profile/路由校验。
- 建议：映射为 `canCoordinate=false, teamTools=none`，并在 UI 上明确不可手工提升。

### P2：Grant UI 分散，WorkerGrant 缺少 PWA 入口

- 位置：`ApprovalGrantsPage.vue`、`TaskExecutionGrantsPage.vue`、`TeamsPage.vue`、`routes/agent-groups.ts`。
- 现状：ApprovalGrant/TaskExecutionGrant 有独立顶级页；WorkerGrant 有 API 但 Team 页无 UI；Workspace grant 在 Sandboxes 流程中。
- 建议：Team 页增加授权 tab，底层 grant 保持独立。

### P2：`team_context.allowedActions` 与实际可调用工具不完全一致

- 位置：`apps/control-plane/src/team-tool-service.ts` 的 `context()` 与 `dispatch()`。
- 现状：worker 的 allowedActions 未列出 `team_list_members`，但 dispatch 允许 worker 调用。
- 影响：模型提示和实际授权可能不一致。
- 建议：统一 action 表，从同一 capability/authorization 函数生成。

### P2：资源只有创建时声明，没有 admission/execution slot

- 位置：`packages/protocol/src/sandbox.ts`、`apps/broker/src/docker-runtime.ts`、PWA Sandboxes 表单。
- 现状：`cpus/memoryMb/pids` 创建时声明并转成 Docker flags；没有 host 级容量登记、执行槽租约或动态资源调整。
- 影响：多用户/多团队共享时可能争抢资源，且无法用简单指标判断是否应扩 worker。
- 建议：增加 ExecutionSlot/ResourcePool 设计；当前先按单 worker 单槽安全运行。

### P2：per-agent turn 串行是当前安全基线

- 位置：`apps/control-plane/src/agent-turn-coordinator.ts`。
- 现状：同一 agent 的 turn 通过内存 promise 链串行。
- 影响：2 CPU 不等于 2 个任务并发；多 session 并发需要 per-session 锁和 workspace 隔离。
- 建议：本阶段明确单 worker 单槽；未来先做隔离，再开放并发。

### P3：Team worker 数量上限是静态常量

- 位置：`apps/control-plane/src/agent-group-service.ts` 的 `MAX_TEAM_WORKERS = 3`。
- 影响：资源池扩容后，团队容量仍被固定上限限制。
- 建议：保留安全默认，但后续按 policy/资源池动态配置，而不是唯一硬上限。

### P3：用户身份与 AgentGroup 的授权模型尚未完整落地

- 现状：有 approval principal 和 WorkerGrant principal 字段，但还没有通用的 UserAgentGrant/ConversationRoute 领域模型。
- 影响：owner/user 平面分离目前应视为设计目标，不能假装已实现。
- 建议：第二阶段先定义 principal + route + grant 的最小协议，再改 PWA/网关。

## 12. 本轮实施状态

### 2026-12-13

- 新增 Team 工作台授权面板 `TeamAuthorizationPanel.vue`；
- ApprovalGrant / TaskExecutionGrant 可以在 Team 卡内创建、查看、撤销；
- WorkerGrant 在有团队成员参与的 shared WorkerGroup 上展示、创建和撤销；
- 新增 `apps/pwa/src/api/worker-grants.ts`，补齐 WorkerGrant 的 PWA API；
- 仍然保留：
  - `ApprovalGrantsPage.vue` 作为全局管理页；
  - `TaskExecutionGrantsPage.vue` 作为全局管理页；
  - WorkerGrant 底层仍属于 WorkerGroup，不伪造 TeamGroup 关联；
  - 没有合并底层 grant 表。

后续待办：

- 抽取通用 `GrantSummaryCard` / `GrantGroupSection`，减少三个授权区块的重复模板；
- 后端增加 `TeamAuthorizationSummaryView` 聚合接口；
- Workspace grant 在 Team 授权面板提供跳转/摘要；
- 统一审计投影和 grant 失效原因展示。

### 2026-12-13：TeamAuthorizationSummary 聚合

- 新增 `GET /v1/agent-groups/:id/authorization-summary`；
- 返回：
  - team-scoped ApprovalGrant；
  - 关联 Topic 的 TaskExecutionGrant；
  - 与本团队成员相关的 shared WorkerGroup；
  - 对应 WorkerGrant；
- TeamAuthorizationPanel 改为单次聚合请求；
- 底层 grant 仍由独立 repository/service 管理；
- 新增 `team-authorization-query-service.spec.ts`；
- 全量 Vitest 157 files / 749 tests。

