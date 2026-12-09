# 设计：Agent2Agent 通信、AgentGroup 与公共 Worker 池

> 兼容说明（2026-12-09）：AgentGroup/WorkerGroup 模型仍有效，但全局 Secretary/Worker 角色限制已移除；见 `docs/FLAT-TEAM-DYNAMIC-COORDINATOR.md`、`docs/FLAT-TEAM-COMPATIBILITY.md`。

> 日期：2026-12-04 ｜ 状态：需求已确认，设计 v0.1，评审后按 Slice 实施
> 范围：SHE control-plane 内部的 Agent 通信、任务路由、Agent Group 和公共 Worker 池
> 关联：
> - `docs/20261203-设计-Agent通信任务与Mailbox评审稿.md`
> - `docs/20261202-设计-Tenant权限模型与Mailbox协作.md`
> - `docs/20261203-规划-多项目协作与实施顺序.md`
> - `docs/20261203-需求-SHE-Connector与Secretary绑定模型.md`

## 0. 结论先行

1. **Agent2Agent 是通信与任务路由能力，不是自由 Agent mesh。**
   - 只有一套 Communication Log；
   - 只有一套 Task/TaskRun 状态机；
   - Agent 之间不直接持有对方 session，也不直接调用对方 HTTP 服务；
   - 所有跨 Agent 交互经 SHE 持久化、路由、授权和审计。

2. **Secretary 和 Worker 都可以有 Group。**
   - `SecretaryGroup`：用于 Secretary 的组织、可见性、协作和通知；
   - `WorkerGroup`：用于任务路由、容量管理和 Worker 选择；
   - Group 是逻辑实体，不是 Agent，不创建独立 session/workspace，不直接执行任务。

3. **公共 Worker 池必须存在，但必须显式授权、显式选择。**
   - 公共池由 owner/admin 管理；
   - 默认不对任何用户开放；
   - 用户通过 principal/tenant grant 获得使用权；
   - 用户或 Secretary 必须在 Topic/Task 策略中明确选择使用，禁止静默 fallback 到公共 Worker；
   - 公共 Worker 可被多个 tenant 共享执行能力，但 session、workspace、memory、artifact 必须按 tenant/task 隔离。

4. **Connector 绑定模型不变。**
   - 一个 Connector 仍只绑定一个专用 Secretary Agent；
   - Connector 不直接绑定 SecretaryGroup 或 WorkerGroup；
   - Secretary 可以属于多个 SecretaryGroup，也可以向 WorkerGroup 派发任务。

5. **Group 的任务语义是“选择其中一个成员执行”，不是广播执行。**
   - `Task -> WorkerGroup` 时，Scheduler 必须解析出一个具体 Worker；
   - Task 上最终仍保存具体 `agentId`；
   - 不允许一个 Task 同时广播给多个 Worker 执行。

## 1. 角色、Scope 与 Group 的关系

```text
Connector（1 个 Bot）
    └── 1:1 绑定 Secretary Agent
              ├── 可属于多个 SecretaryGroup（协作/可见性）
              └── 可向 WorkerGroup 提交 Task
                        │
                        ▼
                 Scheduler 选择一个 Worker
                        │
          ┌─────────────┴─────────────┐
          ▼                           ▼
   私有 WorkerGroup             公共 Worker 池
   owner/tenant 私有            shared + 显式 Grant
```

角色职责：

| 实体 | 职责 | 不做什么 |
|---|---|---|
| Secretary | 理解需求、拆解任务、选择 Worker/Group、向用户汇报 | 不直接执行工程任务、不直接访问其他 Agent 的 session |
| Worker | 执行 Task，返回 `task.report` | 不直接对用户/Bot 发言、不读取其他 Task workspace |
| SecretaryGroup | Secretary 管理、协作、通知、可见性 | 不作为 Task 执行者，不替代 Connector 绑定 |
| WorkerGroup | Worker 池、任务路由、容量/权限策略 | 不拥有独立 session，不复制 Task |
| Public Worker Pool | 跨 principal/tenant 开放的共享 WorkerGroup | 不默认启用，不共享 tenant 数据面 |

## 2. AgentGroup 模型

### 2.1 Group 类型

```ts
type AgentGroupKind = 'secretary' | 'worker' | 'team'

type AgentGroupScope =
  | { kind: 'owner' }
  | { kind: 'tenant'; tenantId: string }
  | { kind: 'shared' } // 仅公共 Worker 池使用

type AgentGroupVisibility = 'private' | 'tenant' | 'public'
```

约束：

- `secretary` 类型 Group 的 scope 只能是 `owner` 或 `tenant`；
- `worker` 类型 Group 的 scope 可以是 `owner`、`tenant` 或 `shared`；
- `team` 类型 Group 用于同组 Secretary/Worker 协作通信，scope 只能是 `owner` 或 `tenant`；
- `shared` 只允许 `public` visibility；
- TeamGroup 不参与 Worker 调度，详见 `docs/20261204-设计-同组Secretary与Worker通信.md`；
- Group 一旦包含已使用的历史 Task，不允许删除，只能停用/归档。

### 2.2 建议的数据结构

```ts
interface AgentGroup {
  id: string
  schema: 1
  name: string
  description?: string
  kind: AgentGroupKind
  scope: AgentGroupScope
  visibility: AgentGroupVisibility
  capabilities: readonly string[]
  enabled: boolean
  /** WorkerGroup 的默认调度策略；SecretaryGroup 忽略。 */
  schedulingPolicy?: WorkerGroupSchedulingPolicy
  createdBy: string
  createdAt: number
  updatedAt: number
}

interface AgentGroupMember {
  groupId: string
  agentId: string
  enabled: boolean
  /** WorkerGroup 中用于加权公平调度；默认 1。 */
  weight?: number
  addedBy: string
  addedAt: number
}
```

### 2.3 Group 成员约束

- 一个 Secretary 可以属于多个 `SecretaryGroup`；
- 一个 Worker 第一版最多属于一个“可调度”的 `WorkerGroup`；
  - 避免同一 Task 在多个池之间重复选择；
  - 公共 Worker 池本身就是一个可调度 WorkerGroup；
- Agent 不能自行加入/退出 Group；
- 只有 owner/admin 或 Group 管理者可以修改成员；
- Group membership 变更必须写审计事件；
- 被停用的 Group 不再接受新 Task，但历史 Task 保持原归属。

### 2.4 Group 不是 Agent

Group 没有：

- 独立 AgentSession；
- 独立 sandbox；
- 独立 workspace；
- 独立模型凭据；
- 直接收发平台消息的能力。

Group 只提供：

- 成员管理；
- 路由候选集；
- 可见性与授权；
- 协作/通知收件人集合；
- 统计和审计维度。

## 3. SecretaryGroup

### 3.1 用途

- 组织多个 Secretary（例如团队、项目、租户）；
- 让 Secretary 之间做受限的信息协作；
- 发送团队通知；
- 在 PWA 中按组展示 Secretary；
- 为未来的团队协作、值班 Secretary、备份 Secretary 留出扩展位。

### 3.2 第一版通信语义

第一版 `SecretaryGroup` 支持：

- `coordination.notice` 广播到 Group 内所有 enabled Secretary；
- `coordination.request` 默认只允许指定单个 Secretary；
- 后续可以评估“Group 内选一个 Secretary 处理”或“广播请求”的模式；
- 不允许通过 SecretaryGroup 创建 Task；
- 不允许普通用户把任意 Agent 拉入 Group 后获得其会话数据。

### 3.3 与 Connector 的关系

Connector 仍绑定单个 Secretary。SecretaryGroup 不能作为 Connector 的 `agentId`。

如果未来需要“一个 Bot 主 Secretary + 备份 Secretary”：

```text
Connector -> primary Secretary
               └── failover binding 由独立设计处理
```

第一版不做自动 failover。SecretaryGroup 不是 Connector 的路由目标，避免一个 Bot 同时创建多个会话。

## 4. WorkerGroup

### 4.1 用途

- 把同类 Worker 组织成容量池；
- Secretary 向“能力”而非具体 Worker 派发任务；
- 支持多个 Worker 的排队、并发和公平调度；
- 支持公共 Worker 池和私有 Worker 池共用同一套路由模型。

### 4.2 Task 目标模型

建议把 Task 的 Worker 选择拆成“请求目标”和“最终执行者”：

```ts
type TaskWorkerTarget =
  | { kind: 'agent'; agentId: string }
  | { kind: 'worker_group'; groupId: string; selection: 'one' }

interface TaskRoutingSnapshot {
  requestedTarget: TaskWorkerTarget
  selectedAgentId: string
  selectedGroupId?: string
  selectedBy: 'user' | 'secretary' | 'scheduler'
  selectionReason: string
  publicWorkerGrantId?: string
  routingAt: number
}
```

最终 Task 的 `agentId` 仍然是具体 Worker。Group 只是路由来源，不是第二个执行者。

### 4.3 Scheduler 选择流程

```text
1. 校验请求者是否有权使用目标 target
2. 过滤 enabled + healthy + role=worker + capability 匹配的成员
3. 应用 WorkerGroup / Principal 的并发和队列配额
4. 按调度策略选择一个 Worker
5. 在同一 UnitOfWork 中创建 Task + routing snapshot + assignment communication
6. 写审计事件
7. 无可用 Worker 时 fail-closed，不回退到其他 Group/公共池
```

第一版调度策略建议：

- 优先 `least-queue`；
- 队列相同按 `lastAssignedAt` 最久未使用；
- 再按 `agentId` 稳定排序；
- 支持 `weight` 但第一版可以只做简单加权轮询；
- 不使用随机选择，保证测试可重复。

### 4.4 能力匹配

Group 和 Worker 都声明 capabilities。候选 Worker 必须满足：

```text
task.requiredCapabilities ⊆ worker.capabilities
task.requiredCapabilities ⊆ group.capabilities
```

第一版可以只使用 `agent.prompt` 等现有通用能力；复杂工具能力后续再细化。

## 5. 公共 Worker 池

### 5.1 定位

公共 Worker 池是一个特殊 WorkerGroup：

```ts
interface PublicWorkerPoolPolicy {
  /** 只有显式 grant 的 principal/tenant 才能使用。 */
  requireExplicitGrant: true
  /** 默认关闭；创建 Pool 后不会自动向任何用户开放。 */
  defaultEnabledForUsers: false
  /** 单 Worker / 整池的容量上限。 */
  maxConcurrentTasks?: number
  maxQueuedTasks?: number
  /** 允许 worker 使用的 tool/capability 白名单。 */
  allowedCapabilities?: readonly string[]
  /** 公共池维护者。 */
  managedBy: string
}
```

### 5.2 WorkerGrant

```ts
interface WorkerGrant {
  id: string
  schema: 1
  groupId: string
  principalId: string
  tenantId: string
  allowedCapabilities: readonly string[]
  maxConcurrentTasks: number
  maxQueuedTasks: number
  priority?: 'normal' | 'high'
  expiresAt?: number
  enabled: boolean
  createdBy: string
  createdAt: number
  updatedAt: number
}
```

约束：

- Grant 是“允许使用”，不是“默认使用”；
- Grant 必须绑定 principal 或 tenant，不能匿名；
- 撤销 Grant 后：
  - 不再接受新 Task；
  - 该 principal 已排队的公共 Worker Task 默认取消或退回 Secretary；
  - 运行中的 Task 按取消策略处理，默认安全取消并保留审计；
- Grant 变更、使用、撤销都要审计；
- 公共 Worker 不允许把 tenant A 的 workspace 复用到 tenant B。

### 5.3 用户显式选择

建议在 Topic/Principal 层增加策略：

```ts
interface WorkerUsagePolicy {
  /** 默认只允许用户自己的私有 WorkerGroup。 */
  defaultWorkerGroupIds: readonly string[]
  /** 用户显式允许使用的公共池。 */
  allowedPublicPoolIds: readonly string[]
  /** 是否允许 Secretary 在用户未指定时选择公共池。 */
  allowSecretaryAutoSelectPublic: boolean
}
```

默认值：

```text
allowedPublicPoolIds = []
allowSecretaryAutoSelectPublic = false
```

因此：

- 用户不配置时，只能使用私有 Worker；
- 公共 Worker 即使有 Grant，也不会被静默使用；
- 用户可以在 Topic 中设置默认 WorkerGroup；
- 用户可以在单次 Task 中显式选择公共池；
- 如果 Secretary 要建议公共池，必须把这个建议带回用户确认，或使用已由用户预先授权的 Topic 策略。

### 5.4 公共 Worker 数据隔离

公共 Worker 的“共享”只发生在执行能力层：

```text
共享：
  - Worker sandbox 镜像
  - Worker 进程/工具能力
  - Worker 池队列和容量

不共享：
  - AgentSession
  - workspace
  - task 上下文
  - artifact
  - tenant/principal 身份
  - 其他 Task 的 prompt/日志
```

每次 TaskRun：

- 创建 task-scoped workspace；
- 只注入当前 Task 的上下文；
- 结束后销毁/隔离临时工作目录；
- Worker 只向发起该 Task 的 Secretary 返回 `task.report`；
- Worker 不能直接向 Connector 或最终用户发送消息。

### 5.5 公共 Worker 的风险控制

- 公共池必须由 owner/admin 显式创建和启用；
- 每个公共 Worker 必须限制并发和队列；
- 必须有工具/能力白名单；
- 必须支持一键撤销 Grant；
- 必须有租户级资源与成本归集；
- 必须记录完整 task → grant → worker → secretary 审计链；
- 不允许公共 Worker 读取宿主 Docker/control socket；
- 不允许公共 Worker 获取 connector secret。

## 6. Agent2Agent 通信语义

### 6.1 允许的通信

```text
Secretary -> Worker          task.assignment / task.clarification
Worker -> Secretary          task.report
Secretary -> Secretary       coordination.request / response / notice
System -> Agent              system.notice
User/Connector -> Secretary  普通消息或 task 请求（经 gateway）
```

禁止：

- Worker 直接对用户/Connector 发消息；
- Worker 与 Worker 自由通信；
- 任意 Agent mesh；
- Agent 绕过 control-plane 直接调用另一个 Agent 的 HTTP/UDS；
- Agent 自己指定任意 recipient 或 Group。

### 6.2 通信消息与 Task 的边界

- `task.assignment`、`task.clarification` 是 Task 驱动通信，不重复进入普通 inbox；
- `task.report` 进入发起 Secretary 的 inbox，同时更新 Task；
- `coordination.*` 只进入 inbox，不创建 Task；
- Group notice 可广播到 Group 成员 inbox；Task 永远不广播执行。

### 6.3 Group recipient

在 CommunicationMessage recipient 上增加可选的 group 维度，保持旧字段兼容：

```ts
interface CommunicationRecipient {
  agentId?: string
  sessionId?: string
  groupId?: string
  role: 'secretary' | 'worker' | 'system'
}
```

规则：

- `groupId` 只用于 `coordination.notice` / `system.notice` 的广播；
- `task.assignment`/`task.clarification` 必须最终落到具体 `agentId`；
- `task.report` 必须回到具体发起 Secretary；
- 如果 Group 已停用或成员为空，消息进入 dead-letter/失败态，不静默丢弃；
- 同一成员在同一 Group 广播中只投递一次。

## 7. 审计事件

至少增加：

```text
agent_group.created / updated / disabled
agent_group.member_added / member_removed
worker_grant.created / updated / revoked
worker_pool.opt_in_changed
task.worker_selected
task.routing_failed
coordination.dispatched
```

`task.worker_selected` 应包含：

- requestedTarget；
- selectedAgentId；
- selectedGroupId；
- grantId（若使用公共池）；
- selectionReason；
- requester principal/tenant；
- timestamp。

## 8. API / PWA 最小范围

### 8.1 API

建议新增：

```text
GET    /v1/agent-groups
POST   /v1/agent-groups
PATCH  /v1/agent-groups/:id
POST   /v1/agent-groups/:id/members
DELETE /v1/agent-groups/:id/members/:agentId

GET    /v1/worker-grants
POST   /v1/worker-grants
PATCH  /v1/worker-grants/:id
DELETE /v1/worker-grants/:id
```

Task 提交接口保持向后兼容；新增目标 union：

```json
{ "target": { "kind": "worker_group", "groupId": "wg-public-1", "selection": "one" } }
```

### 8.2 PWA

最小 UI：

- Agent Groups 列表/成员管理；
- Worker 池容量和健康概览；
- Public Worker Pool 的 Grant 管理和撤销；
- Topic 的 Worker 使用策略；
- Task 提交时选择 Worker 或 WorkerGroup；
- 使用公共池时显示明确的“由共享 Worker 执行”提示；
- 显示最终选中的 Worker 和路由原因。

## 9. 数据迁移与兼容

- 现有 Agent 不自动加入任何 Group；
- 现有 Task 的 `assignedAgentId` 不变，`targetGroupId` 为空；
- 现有 Connector → Secretary 绑定不变；
- Group/Task routing 新字段必须 optional；
- 旧客户端提交普通 `agentId` 仍然可用；
- 迁移不改变历史 Communication/Task 语义；
- 公共 Worker 功能必须由 feature flag 或明确配置开启，默认关闭。

## 10. 实施切片

### Slice A：契约与数据底座

- `AgentGroup` / `AgentGroupMember` / `WorkerGrant` 类型；
- SQLite migration；
- 存储层和只读 API；
- Group 不是 Agent 的架构边界测试。

### Slice B：私有 WorkerGroup 任务路由

- TaskTarget union；
- Scheduler 从 WorkerGroup 选择一个 Worker；
- routing snapshot、审计、失败负例；
- 现有单 Agent 任务不回归。

### Slice C：Secretary ↔ Secretary coordination

- 直接 Secretary 之间的 request/response/notice；
- SecretaryGroup notice 广播；
- inbox delivery/ack/retry/dead-letter；
- 跨 scope 默认拒绝。

### Slice D：公共 Worker 池

- `shared` WorkerGroup；
- WorkerGrant 和用户 opt-in 策略；
- 并发/队列配额；
- tenant/task workspace 隔离；
- PWA 管理页和显式选择提示。

### Slice E：可观测性与运维

- Group 容量、排队、延迟、失败率；
- public worker 使用量/成本归集；
- Grant 过期和撤销；
- audit/export/告警。

## 11. 验收不变量

- [ ] Group 不能拥有 AgentSession / workspace / 直接执行 Task；
- [ ] Connector 仍只能绑定单个 Secretary Agent；
- [ ] 一个 Task 只被一个 Worker 执行；
- [ ] WorkerGroup 路由失败时 fail-closed，不回退到公共池；
- [ ] 公共 Worker 默认不可用，必须 Grant + 用户显式选择；
- [ ] 公共 Worker 不共享 tenant 的 session/workspace/artifact；
- [ ] Worker 只能向发起 Secretary 返回 report；
- [ ] `task.assignment/task.clarification` 不会重复进入普通 inbox；
- [ ] `coordination.*` 不会创建 Task；
- [ ] 所有 Group/ Grant/选择/撤销都有审计事件；
- [ ] 撤销 Grant 后无新 Task 被接受；
- [ ] 旧 Task、旧 Connector、旧 Agent 路由保持兼容。

## 12. 待评审后确认的问题

1. 第一版是否允许一个 Worker 属于多个可调度 WorkerGroup？
   - 建议：不允许；一个 Worker 只能有一个调度 Group。
2. SecretaryGroup 的 notice 是否允许跨 tenant？
   - 建议：不允许；跨 scope 必须单独设计。
3. 公共 Worker 的 Grant 粒度第一版按 tenant 还是 principal？
   - 建议：数据模型保留二者，第一版产品按 principal/tenant 1:1 简化。
4. 公共 Worker 运行中的 Task 在 Grant 撤销后是取消还是等待完成？
   - 建议：默认安全取消；owner 可配置为允许完成当前任务。
5. 是否允许 Secretary 在用户未确认时自动选择公共池？
   - 建议：不允许；除非用户在 Topic 策略中显式开启。

## 13. 与当前 A2A Slice 的关系

现有代码已经有：

- 一套 Communication Log；
- `task.assignment` / `task.report` / `task.clarification`；
- inbox delivery、claim/ack/retry；
- per-agent turn 串行；
- PWA clarification 基础链路。

本设计在其上增加：

- Group 组织模型；
- WorkerGroup 任务路由；
- SecretaryGroup 协作通知；
- 公共 Worker Grant 和显式用户选择。

不重做：

- 第二套 Task；
- 第二套 Message；
- 自由 Agent mesh；
- Connector 与 Agent 的一对一绑定模型。

## 13.1 共享 Worker 数据清理

共享/公共 Worker 的任务数据生命周期、清理和“阅后即焚”设计见：

- `docs/20261204-设计-共享Worker任务数据生命周期与阅后即焚.md`

公共 Worker 默认使用 `ephemeral` 数据策略；查询结果先持久化，再进入 sealed TTL，最后由 janitor 调用 broker scrub/recycle。

## 14. 实施记录

### 2026-12-04：Slice A 基础数据与 API

已完成：

- `AgentGroup` / `AgentGroupMember` / `WorkerGrant` core domain 类型；
- `AgentGroupRepository` / `WorkerGrantRepository` 端口与 SQLite 实现；
- SQLite migration v11：
  - `agent_groups`
  - `agent_group_members`
  - `worker_grants`
- Control-plane API：
  - `GET/POST /v1/agent-groups`
  - `GET/PATCH /v1/agent-groups/:id`
  - `GET/POST /v1/agent-groups/:id/members`
  - `DELETE /v1/agent-groups/:id/members/:agentId`
  - `GET/POST /v1/worker-grants`
  - `PATCH /v1/worker-grants/:id`
  - `POST /v1/worker-grants/:id/revoke`
- 校验：
  - SecretaryGroup 不能使用 shared scope；
  - shared Pool 必须是 worker + public；
  - Group 成员角色必须匹配；
  - 一个 Worker 只能属于一个可调度 WorkerGroup；
  - WorkerGrant 只能指向 shared public worker group；
  - 同一 group/principal/tenant 同时只能有一个 enabled grant；
  - Grant capability 必须是 Group capability 的子集；
  - Group/成员/Grant 变更写审计事件。
- 测试：
  - AgentGroupService：创建、成员角色、单调度组、public grant、撤销、重复 grant、非法 scope；
  - SQLite：Group/member/grant 跨重启持久化；
  - 全量 Vitest：82 files / 409 tests 通过。

尚未完成（后续 Slice）：

- TaskTarget union 与 WorkerGroup 调度；
- SecretaryGroup notice/coordination 实际投递；
- 公共 Worker Grant 的运行时配额执行；
- PWA Agent Groups / Public Pool 管理页；
- 用户 opt-in 策略与 Task 提交时的显式选择；
- Worker 选择审计 `task.worker_selected`。

### 2026-12-04：Slice B 私有 WorkerGroup 任务路由

已完成：

- Task 请求增加显式 target union：
  - `{ kind: 'agent', agentId }`
  - `{ kind: 'worker_group', groupId, selection: 'one' }`
- `requiredCapabilities` 支持；
- `WorkerGroupRouter`：
  - 只允许 enabled worker group；
  - 过滤 disabled/unhealthy、非 worker、缺少 `agent.prompt` 或缺少 required capability 的成员；
  - 按 active task load、`lastAssignedAt`、`agentId` 确定性选择；
  - 支持 member weight；
  - public shared pool 在 Grant/opt-in 运行时实现前 fail-closed；
- Task 持久化 `targetGroupId`（SQLite migration v12）；
- `SubmitTaskResponse.routing` 返回请求目标、实际选中 Agent、Group、选择原因与时间；
- `task.worker_selected` 审计事件；
- `task.assignment` 的 recipient role 在 WorkerGroup 路由时正确标记为 `worker`；
- InMemory / SQLite TaskRepository 增加 active-by-agent 负载摘要；
- PWA/AI API 的 `/v1/tasks` body validation 已接受新 target/requiredCapabilities。

验证：

```text
tsc -b              ✓
vue-tsc --noEmit    ✓
Vitest              ✓ 83 files / 415 tests
```

剩余：

- SecretaryGroup notice/coordination 实际投递；
- 公共 Worker Grant 的运行时配额执行与用户显式 opt-in；
- PWA Agent Groups / Public Pool 管理页；
- Task 提交 UI 的 target 选择；
- 选择策略后续可扩展为更复杂的公平调度。

### 2026-12-04：Slice D 公共 Worker 显式启用（首期）

已完成：

- `worker_group` target 增加：
  - `grantId?: string`
  - `publicWorkerOptIn?: boolean`
- shared public WorkerGroup 路由规则：
  - 必须显式 `publicWorkerOptIn: true`；
  - 必须提供对应 Group 的有效 `grantId`；
  - Grant 必须 enabled、未过期且属于目标 Group；
  - 请求的 required capabilities 必须被 Grant 允许；
  - 缺任一项 fail-closed，不回退到私有 Worker。
- `TaskRoutingView.workerGrantId` 和 `task.worker_selected` 审计字段；
- Task 持久化 `workerGrantId`（SQLite migration v13）；
- public pool 仍不进行隐式选择，用户必须显式提供 grant/opt-in；
- 私有 WorkerGroup 继续可直接使用。

验证：

```text
tsc -b              ✓
vue-tsc --noEmit    ✓
Vitest              ✓ 83 files / 417 tests
```

仍未完成：

- Grant 级 maxConcurrentTasks / maxQueuedTasks 的运行时配额计数与拒绝；
- Topic/Principal 持久化的默认 public pool 选择策略；
- PWA 的 Public Worker Pool / Grant 管理页面；
- SecretaryGroup notice/coordination 实际投递。


### 2026-12-04：TeamGroup 与同组 Secretary/Worker 通信

- AgentGroup kind 增加 `team`，允许 Secretary 和 Worker 混合成员；
- TeamGroup 不参与 WorkerGroup 调度；
- 新增 `POST /v1/coordinations` 与 `CoordinationService`；
- 支持同组 direct/agent 与 group fanout；
- 允许 Secretary→Secretary、Secretary→Worker、Worker→Secretary；
- 禁止 Worker→Worker；
- 复用 CommunicationMessage / CommunicationDeliveryWorker；
- recipient 增加 `groupId` 审计字段；
- 每个 fanout 成员独立 CommunicationMessage、独立投递状态；
- 无 active session 的成员返回 skipped，不阻塞其他成员；
- `coordination.*` 不创建 Task，不替代 task.assignment/report。
