# 规划：真正 Flat Team 与动态 Agent 管理

> 日期：2026-12-09
> 状态：已确认，分阶段执行中
> 目标：把 SHE 从“Connector 固定绑定 Secretary + Agent 全局角色”演进为“Connector 接入 SHE、SHE 路由会话、协调权限按任务动态授予”的 Flat Team 模型。
> 关联：
> - `docs/GATEWAY.md`
> - `docs/20261202-设计-Tenant权限模型与Mailbox协作.md`
> - `docs/20261203-设计-Agent通信任务与Mailbox评审稿.md`
> - `docs/20261204-设计-Agent2Agent通信-AgentGroup与公共Worker池.md`
> - `docs/20261204-设计-同组Secretary与Worker通信.md`
> - `docs/20261206-设计-Qoder-bridge边界与小型A2A团队MVP.md`
> - `docs/20261204-实现-模型ProviderRoute与Session模型切换.md`

## 0. 结论摘要

1. **Agent 通用化**：sandbox Agent 不再永久分为 `secretary / worker / custom`。运行时统一为通用 Agent，所有 Agent 都具备被用户会话选中、被执行 Task、加入 TeamGroup、被授予协调权限的基础能力。
2. **SHE 掌握会话路由**：飞书/钉钉 Connector 只负责平台接入和消息转发，不永久拥有一名 Agent。SHE 维护 `conversation -> topic -> activeAgent/session` 路由，用户可按权限切换当前会话 Agent。
3. **Secretary 变成动态协调权限**：不再把 Secretary 作为 Agent 类型，而是一次会话/任务树范围内的 `coordinator/lead` 授权。任意 enabled Agent 都可以被选为某个任务树的协调者。
4. **TeamGroup 不设永久层级**：TeamGroup 是成员与协作边界，不是权力层级。每个根 Task 可以指定协调者；只有该任务树的协调者才能委派、取消子任务和向组内执行者广播。
5. **保留必要的控制不变量**：所有 Agent 间通信仍经 SHE 持久化、授权和审计；默认不允许 Worker/执行者自由 Mesh；公共 Worker 池继续需要显式授权。
6. **按 CPU 配置每 Agent 并发**：每个 Agent 的并发上限默认取该 Agent 所在 sandbox 的 CPU 配额，并提供可调接口；同一 AgentSession 永远串行。后续要把“等待锁”升级为可见、可恢复的 Agent Work Queue，并暴露实时状态。
7. **Group Owner 控制整个 Group**：当前先做一个 Gateway 人类用户 + 多个 Agent 组成的 Group。该用户是 Group owner，可管理组内全部 Agent 的模型/Provider 路由和会话路由；后续再扩展多人类成员。
8. **模型由用户控制**：Agent 默认模型、AgentSession 覆盖模型和工作量视图应统一到 PWA、CLI 和 Gateway 命令；Gateway 必须做用户权限校验，不能让任意聊天用户修改不属于自己的 Agent 模型。

## 1. 现状审计

### 1.1 当前已具备的基础

- Agent Runtime 已支持多种 sandbox Agent（OpenCode、Qwen Code 0、dsh、Qoder 等）。
- Topic / AgentSession / Task 模型已经存在；一个 Topic 可以有多个 AgentSession。
- `TaskSubmissionService` 已支持显式 `agentId`、WorkerGroup target、session `new/reuse/resume`。
- `Task` 已有 `agentId`、`agentSessionId`、`parentTaskId`、`createdByAgentId`、`teamGroupId`、`delegationDepth` 等任务树字段。
- `AgentTurnCoordinator` 已对同一 `agentId` 做 turn 串行，不同 Agent 可并行。
- Team MCP 工具已覆盖团队上下文、消息、任务委派、子任务查询/取消和受限联邦。
- Provider Route / AgentSession 模型切换已有 PWA 和部分 CLI/Gateway 入口。

### 1.2 当前与目标不一致的关键点

| 当前行为 | 目标行为 |
|---|---|
| Connector 创建时固定绑定一个 Agent，普通编辑不可换 | Connector 只接入 SHE；SHE 维护可切换的会话路由 |
| `AgentInstanceView.agentRole` 是全局 `secretary/worker/custom` | Agent 无全局协调角色；协调权限按会话/任务授予 |
| `AgentGroupMember` 不保存角色，角色从 Agent 全局字段推导 | TeamGroup 成员资格与协调者分离；任务树记录协调者 |
| Connector 消息只路由到固定 Secretary | SHE 按当前 conversation route 选择 Agent |
| `team_delegate_task` 只允许全局 Secretary | 只允许当前任务树 coordinator 或显式 lead grant |
| `WorkerGroupRouter` 只选择 `agentRole === 'worker'` | 只按 WorkerGroup 成员、enabled/health、capability 和配额选择 |
| 同一 Agent 的第二个任务可能先被 claim、再等待 turn lock | 统一 Agent Work Queue，未获 turn 名额的任务保持 queued 并显示队列位置 |
| `/model` 只作用于 Connector 绑定的 Agent | 支持当前会话 Agent；受权用户可设置 Team 内指定 Agent 模型 |
| 任务列表不能按 Agent 聚合实时 workload | 提供 per-Agent work/tasks 视图和队列事件 |

### 1.3 本轮已确认的决策

- 现阶段按 **一个 Group = 一个 Gateway 人类用户 + 多个 Agent** 建模，不先实现多人类用户；
- 该人类用户是 Group owner，可修改 Group 内全部 Agent 的模型和 Provider 路由；
- Worker/执行者之间不直接通信，所有 Agent 间消息都经 SHE 持久化、路由、审计；
- 每 Agent 并发默认取 CPU 配额，提供可调接口；同一 AgentSession 永远不并发；
- 协调权限按 Task 树动态授予，不建立永久 TeamGroup 权力层级；
- Connector 不再固定拥有某个 Agent，Group 才是 Connector 和 Agent 的管理边界。

## 2. 目标领域模型

### 2.0 Group 与人类 Owner

当前先采用单人类用户模型：

```text
Human User / Group Owner
  └── Group
        ├── Connector（当前一个 Group 接一个 Gateway 用户/Bot）
        ├── Topic（项目/会话容器）
        ├── Agent A
        ├── Agent B
        └── Agent C
```

建议的 Group 字段：

```ts
interface AgentGroupOwnership {
  /** 当前阶段必填；旧数据可由 createdBy 推导。 */
  ownerPrincipalId: string
  /** Connector 归属 Group，而不是永久归属某个 Agent。 */
  connectorIds?: readonly string[]
  /** 新会话的初始路由 Agent；实际路由由 ConversationRoute 维护。 */
  defaultAgentId?: string
}
```

约束：

- Group owner 管理成员、默认路由、模型和 Provider 选择；
- Agent 不能自行修改 Group、成员、路由或模型；
- 当前 Connector → Group 为 1:1 或受控的一对多，后续多 Connector 可扩展；
- 多人类用户、邀请成员、角色权限放到后续阶段，不在本轮实现。

### 2.1 Agent

```ts
interface Agent {
  id: string
  enabled: boolean
  health: 'healthy' | 'unhealthy' | 'unknown'
  capabilities: readonly string[]   // agent.prompt, team.delegate, model.select, ...
  runtime: 'host' | 'sandbox'
  sandboxName?: string
  workspaceKey?: string
  model?: AgentModelRef
}
```

约束：

- `Agent` 没有永久的 `secretary/worker/custom` 角色；
- `custom` 不再用于新配置；旧数据可只读兼容；
- 任何 enabled、healthy、具备 `agent.prompt` 的 Agent 都可以被用户/路由策略选为会话目标；
- 是否允许被公共池调度、是否能接收 Gateway 会话，由 capability + 显式配置决定，而不是角色枚举。

### 2.2 ConversationRoute

新增 SHE 控制的会话路由，解决“消息进来后交给哪个 Agent”的问题。

```ts
interface ConversationRoute {
  schema: 1
  connectorId?: string
  conversationKey: string          // connector + external conversation/thread
  topicId: string
  activeAgentId: string
  activeAgentSessionId?: string
  selectedBy: { kind: 'user' | 'system' | 'policy'; id?: string }
  updatedAt: number
}
```

语义：

- Connector 可以配置初始/default Agent，但消息最终按 `ConversationRoute` 路由；
- 用户切换 Agent 时更新 active route，不删除旧 AgentSession；
- 新消息默认复用当前 active Agent 的 session；显式 `/new` 可创建新 session；
- 路由变化写入审计事件。

### 2.3 Scoped coordination grant

不把 Secretary 做成 Agent 类型，而是把协调权限做成带作用域的授权。

Task 树建议补充两个显式审计字段：

```ts
interface TaskTreeFields {
  /** 根 Task；根任务自身可等于 taskId。 */
  rootTaskId?: string
  /** 该任务树当前的协调 Agent；子任务从父任务继承。 */
  coordinatorAgentId?: string
}
```

- 根 Task：`coordinatorAgentId` 默认为根任务执行 Agent；
- 子 Task：`coordinatorAgentId` 从父 Task 继承；
- 旧 Task 缺字段时由 `parentTaskId + createdByAgentId + agentId` 推导。

```ts
interface TeamLeadGrant {
  id: string
  schema: 1
  scope:
    | { kind: 'conversation'; conversationKey: string }
    | { kind: 'team'; teamGroupId: string }
    | { kind: 'task'; rootTaskId: string }
  leaderAgentId: string
  permissions: readonly (
    | 'team.delegate_task'
    | 'team.cancel_child_task'
    | 'team.message_workers'
    | 'team.send_federated_message'
  )[]
  maxDelegationDepth: number
  maxFanout: number
  expiresAt?: number
  createdBy: string
  createdAt: number
  revokedAt?: number
}
```

约束：

- 任意 Agent 都可以被授予 lead grant；
- 一个 Task 树同一时刻只有一个 active coordinator；
- 子 Task 的 `createdByAgentId` 记录实际发起委派的 Agent；
- `team_delegate_task` 校验 caller 是否是该父 Task 的 coordinator 或持有匹配的 lead grant；
- 取消子任务同样校验任务所有权和 lead grant；
- Worker/执行者默认不能互相委派，也不能直接面对 Connector；
- 是否需要 Worker↔Worker 通信后续单独评审，第一版默认仍禁止。

### 2.4 TeamGroup

TeamGroup 演进为：

```text
TeamGroup = 成员集合 + 协作/通信边界 + 可选 Topic
```

保留：

- 成员 enabled 状态；
- Topic 关联；
- 通信线程、审计、federation；
- 1 个 coordinator 的限制从“全局角色”改为“每个 root Task 树一个 coordinator”。

移除：

- TeamGroup 成员按全局 `agentRole` 过滤；
- TeamGroup 必须有永久 Secretary 字段；
- `custom` 不能加入 TeamGroup 的角色限制。

### 2.5 Task / Topic / Group 三层权限关系

三层不是三套互相独立的 ACL，而是由大到小的作用域：

```text
Group  = 资源与成员管理边界
Topic  = 会话/项目/任务容器
Task   = 一次执行以及由它产生的任务树
```

权限判定顺序：

1. **Group 层**：确认 actor 是否 Group owner、成员 Agent，或未来的人类成员；
2. **Topic 层**：确认该 Topic 是否属于当前 Group，actor 是否有访问该 Topic 的资格；
3. **Task 层**：确认 actor 是该 Task 的 assigned Agent、任务树 coordinator，或拥有匹配的 lead grant；
4. **Session 层**：确认 AgentSession 属于该 Agent 和 Topic，禁止跨 session 读写。

建议权限矩阵：

| 操作 | Group Owner | 任务树 Coordinator | 普通 Member Agent |
|---|---|---|---|
| 修改 Group 内 Agent 模型/Provider | 允许 | 不允许（除非另有 grant） | 不允许 |
| 切换当前会话 Agent | 允许 | 不允许 | 不允许 |
| 创建根 Task | 允许 | — | 不允许直接面向用户 |
| 委派 child Task | 允许 | 允许，仅限自己的任务树 | 不允许 |
| 取消 child Task | 允许 | 允许，仅限自己创建的子任务 | 不允许 |
| 读取本 Group 任务列表 | 允许 | 允许本任务树 | 允许自己参与的任务 |
| 读取其他 Agent 的私有 session | 允许 | 默认不允许，需显式授权 | 不允许 |
| 发送 Group 协调消息 | 允许 | 经 SHE 发给 Worker | 只回复 Coordinator，不直接 Worker↔Worker |
| 修改 Group 成员/Connector/默认路由 | 允许 | 不允许 | 不允许 |

关键含义：

- **Task 权限**解决“谁能拆任务、派任务、取消和读结果”；
- **Topic 权限**解决“这条会话、这批任务和 workspace 属于哪个 Group/用户”；
- **Group 权限**解决“谁拥有人和 Agent 的组合、谁能管理模型和连接器”；
- 所有跨 Agent 的消息都进 Communication Log，由 SHE 投递；不开放 Worker↔Worker 直连。

## 3. Agent Work Queue 与并发语义

### 3.1 目标语义

- 同一 Agent 的有效 turn 并发默认取该 Agent 的 CPU 配额，并允许 owner 调低或调高；
- 同一 AgentSession 永远不允许并发 prompt；
- 同一 Agent 需要同时执行多个 Task 时，必须使用不同 AgentSession；
- 额外 Task 在达到有效并发上限后保持 `queued`，不得先 claim 再无限等待锁；
- 不同 Agent 可并行；
- 队列状态、顺序、原因、开始时间可查询并写入事件；
- 重启后 queued 状态可恢复；running 的异常中断进入 `needs_attention` 或可审计恢复，不静默重跑。

### 3.2 两层并发要明确区分

```text
Worker claim concurrency      = control-plane 同时处理多少个 Topic/任务循环
Agent turn concurrency        = 每个 Agent 实际同时执行几个 prompt
                                configured = sandbox CPU 配额（可调）
                                effective  = min(configured, runtimeCapability, safetyLimit)
Topic lane concurrency        = serial / per-agent / per-session / parallel
```

保留 `SHE_WORKER_CONCURRENCY` 作为 claim loop 数量，但不要让 claim 数量等于单 Agent 并发。Agent 并发还要受 runtime 能力和 session 约束：同一 AgentSession 仍固定串行。

### 3.3 新增视图

建议新增：

```http
GET /v1/agents/:id/work
GET /v1/agents/:id/tasks
```

返回：

```ts
{
  agentId: string
  configuredConcurrency: number   // 默认 sandbox CPU 配额
  effectiveConcurrency: number    // min(configured, runtime/safety)
  running: TaskWorkItem[]
  queued: TaskWorkItem[]          // 按 queuePosition 排序
  recent: TaskWorkItem[]
}
```

事件：

```text
agent.work.queued
agent.work.started
agent.work.finished
agent.queue.changed
```

## 4. 模型控制目标

### 4.1 三层模型状态

```text
Provider Route       宿主 API Key / base URL / 模型目录 / allowlist
Agent.model          Agent 默认模型（新 session 生效）
AgentSession.model   当前会话模型覆盖（runtime 支持时 live 切换）
```

### 4.2 Group Owner 的模型/Provider 权限

当前单人类用户 Group 中：

- Group owner 可以查看和修改 Group 内全部 Agent 的模型；
- Group owner 可以查看/选择 Group 内 Agent 可用 Provider 路由和模型 allowlist；
- 可以批量对 Group 内多个 Agent 应用同一模型；每个 Agent 独立校验，失败项单独返回；
- Provider 的 secret 仍由 host 持有，PWA/CLI/Gateway 只传 route/provider/model 标识；
- Agent 不能通过 MCP 工具自行修改自己或其他 Agent 的模型，除非未来单独显式授权。

### 4.3 统一控制面 API

```http
GET   /v1/agents/:id/models
PATCH /v1/agents/:id/model
PATCH /v1/sessions/:id/model
GET   /v1/groups/:groupId/agents/models
PATCH /v1/groups/:groupId/agents/model
```

PWA、CLI、Gateway 都调用同一控制面能力，不各自实现一套校验。`PATCH /v1/groups/:groupId/agents/model` 用于 Group owner 批量设置，返回每个 Agent 的成功/失败结果。

### 4.4 命令计划

CLI：

```bash
she agent models <agent-id>
she agent model <agent-id> --provider <provider> --model <model> [--variant <v>] [--effort <e>]
she agent model <agent-id> --clear
she session model <session-id> --provider <provider> --model <model> [--variant <v>] [--effort <e>]
```

Gateway（飞书/钉钉）：

```text
/model                                    当前会话 Agent 的模型
/model <provider>/<model>                 当前会话模型
/model agent <agent-id> <provider>/<model> 用户有权限时设置指定 Agent 默认模型
/agent <agent-id>                         切换当前会话 Agent
/agent new <agent-id>                     为当前会话新建目标 Agent session
```

权限：

- Group owner 可管理本 Group 内任意 Agent 的模型/Provider；
- 当前单用户组中，Gateway actor 与 Group owner 映射后即可执行模型和路由管理；
- 未来多用户模式再增加 invited member / read-only 等角色；
- 所有写操作写审计事件，secret 永不进入命令文本或事件。

## 5. 兼容与迁移原则

1. `AgentInstanceView.agentRole`、`SandboxAgentRole` 先标 deprecated，不立即从协议删除；
2. 读旧数据时：
   - `secretary` 映射为“可为会话/Team 的初始 coordinator 候选”；
   - `worker` 映射为通用 Agent；
   - `custom` 保留显示和历史兼容，但新 TeamGroup/Connector 不再要求/接受该角色；
3. 现有 Connector 的 `agentId` 迁移为 Group 的 `defaultAgentId` 或初始 `ConversationRoute`；Connector 新增可选的 Group 归属；
4. 现有 TeamGroup 的 Secretary 迁移为该 Group 的初始 coordinator，仅影响新任务；历史 Task 不改写；
5. 新逻辑不再依赖全局角色，但旧字段必须保持一个发布周期的兼容读取；
6. 删除字段和移除旧语义必须单独发版并写迁移说明。

## 6. 实施切片

### Slice 0：决策与契约冻结

| ID | 任务 | 依赖 | 验收 |
|---|---|---|---|
| FT0.1 | 评审并冻结本规划中的目标模型、术语和兼容策略 | — | 本文状态改为已确认 |
| FT0.2 | 盘点所有 `agentRole`、Connector binding、TeamTool、WorkerGroupRouter 使用点 | — | 形成文件/测试影响清单 |
| FT0.3 | 定义 `ConversationRoute`、`TeamLeadGrant`、Agent work queue 的协议类型和错误码 | FT0.1 | typecheck；协议导出完整 |
| FT0.4 | 确定 external actor → Group owner/permission 映射 | FT0.1 | 安全边界文档与负例清单 |
| FT0.5 | 定义 Group owner、Connector→Group、Topic→Group 的归属约束 | FT0.1 | 归属/跨 Group 负例清单 |

### Slice 1：SHE 会话路由

| ID | 任务 | 依赖 | 验收 |
|---|---|---|---|
| FT1.1 | SQLite migration：ConversationRoute + 索引 + 兼容读取 | FT0.3 | 迁移/重启恢复测试 |
| FT1.2 | ConversationRoute service：get/put/switch/audit | FT1.1 | 正常、禁用 Agent、未知 Agent、跨 Topic 负例 |
| FT1.3 | Gateway message/command 使用 active route，不再固定 connector.agentId | FT1.2 | 同一 conversation 切换 Agent 后消息进入新 Agent session |
| FT1.4 | PWA Chat 支持切换当前会话 Agent 并新建/复用 session | FT1.3 | 会话历史不丢失；旧 Agent session 保留 |
| FT1.5 | Gateway `/agent`、`/agent new` 命令和权限校验 | FT1.4 | 成功切换、无权限、Agent 不可用负例 |
| FT1.6 | Connector 归属 Group，配置从“固定 Agent”改为 Group 默认/初始 Agent | FT1.3 | 旧 connector 可升级；新 connector 不依赖全局 Secretary 角色 |

### Slice 2：动态 Team Coordinator

| ID | 任务 | 依赖 | 验收 |
|---|---|---|---|
| FT2.1 | SQLite migration：TeamLeadGrant、Group owner/connector 归属、Task `rootTaskId` / `coordinatorAgentId` 字段 | FT0.3 | 迁移/唯一 active lead 约束 |
| FT2.2 | TeamLeadGrant service：grant/revoke/validate/expiry | FT2.1 | scope、权限、过期、撤销负例 |
| FT2.3 | TaskSubmissionService：写入 `rootTaskId` / `coordinatorAgentId`，支持任意 Agent 作为 root coordinator | FT2.2 | 根任务、子任务、session 归属测试 |
| FT2.4 | TeamToolService：委派/取消/广播按 lead grant + 任务树授权，不再按全局 secretary 角色 | FT2.3 | 任意 Agent 可成为 lead；非 lead 操作拒绝 |
| FT2.5 | WorkerGroupRouter：去掉 `agentRole === 'worker'`，改按成员/capability/health/配额选人 | FT2.2 | 任意组内 enabled Agent 可被选中 |
| FT2.6 | AgentGroupService：Group owner 权限、TeamGroup 不再按全局角色限制成员；WorkerGroup 只按成员资格 | FT2.5 | 权限矩阵、custom/legacy 数据兼容与负例 |
| FT2.7 | Federation 权限从全局 Secretary 改为 team/task lead 授权 | FT2.6 | lead 可发；非 lead 拒绝 |
| FT2.8 | PWA Teams：显示任务树 coordinator、当前 lead、成员工作负载；移除固定 Secretary/Worker 标签 | FT2.4 | 创建/切换/撤销 lead 的 UI 闭环 |
| FT2.9 | MCP `team_context` 返回动态 role/grant 语义 | FT2.4 | 旧字段兼容；权限说明清晰 |

### Slice 3：Agent Work Queue

| ID | 任务 | 依赖 | 验收 |
|---|---|---|---|
| FT3.1 | 新增 AgentWorkScheduler：per-agent FIFO、CPU 默认并发、可调上限、slot 获取/释放 | FT0.3 | 同 Agent 达上限排队；不同 Agent 并行 |
| FT3.2 | TaskRunner 接入 scheduler，未获 slot 的任务保持 queued，不提前 claim 后等待；同 session 强制串行 | FT3.1 | 任务状态、session 串行、queuePosition 正确 |
| FT3.3 | 持久化/恢复 queue 状态和 stale running 处理 | FT3.2 | sidecar/control-plane 重启测试 |
| FT3.4 | `GET /v1/agents/:id/work`、`GET /v1/agents/:id/tasks` | FT3.2 | API 契约测试 |
| FT3.5 | 事件 `agent.work.*` 和 PWA per-Agent workload 视图 | FT3.4 | 实时刷新；队列位置可见 |
| FT3.6 | 与 Topic lane、CommunicationDeliveryWorker、cancel/retry 联调 | FT3.5 | 同会话、inbox、跨 Topic、取消负例 |

### Slice 4：统一模型控制

| ID | 任务 | 依赖 | 验收 |
|---|---|---|---|
| FT4.1 | `GET /v1/agents/:id/models`、统一 model catalog 读取 | FT0.3 | 模型列表与 diagnostics 一致 |
| FT4.2 | `PATCH /v1/agents/:id/model` 权限与校验统一 | FT4.1 | 默认模型、清除、非法模型测试 |
| FT4.3 | `PATCH /v1/sessions/:id/model` 统一 session override | FT4.1 | live/next-session 语义测试 |
| FT4.4 | CLI：`agent models`、`session model` 命令 | FT4.2/FT4.3 | human/JSON 输出；错误码 |
| FT4.5 | Gateway：`/model agent ...`、`/agent` 权限与审计 | FT4.2/FT1.5 | owner/普通用户/越权负例 |
| FT4.6 | PWA Agents/Chat/Teams 复用统一模型控件；Group owner 批量选择 Group 全部 Agent 模型/Provider | FT4.1 | Team 成员模型可见可改；批量部分失败可见 |

### Slice 5：迁移、文档与 E2E

| ID | 任务 | 依赖 | 验收 |
|---|---|---|---|
| FT5.1 | 旧 agentRole/Connector/TeamGroup/owner 数据迁移与 dry-run | Slice 1–2 | 迁移报告；旧数据可启动 |
| FT5.2 | 更新 GATEWAY、Flat Team、Team MCP、CHAT/TOPIC、CLI 文档 | Slice 1–4 | 文档与实现一致 |
| FT5.3 | 增加动态会话路由 E2E | Slice 1 | 飞书/钉钉消息切换 Agent，旧 history 保留 |
| FT5.4 | 增加动态 lead delegation E2E | Slice 2 | A 作为 lead 委派 B/C；任务树与报告闭环 |
| FT5.5 | 增加 per-Agent queue/concurrency E2E | Slice 3 | A 忙时排队、B 并行、重启恢复 |
| FT5.6 | 增加模型控制 E2E | Slice 4 | PWA/CLI/Gateway 三种入口设置同一 Agent/Session 模型 |
| FT5.7 | 更新 release notes 与兼容矩阵 | 全部 | 发布说明包含 breaking change 和回滚说明 |

## 7. 测试矩阵

### 7.1 会话路由

- connector 消息首次进入创建 Topic 和 AgentSession；
- 同一 conversation 切换 Agent 后，新消息进入新 Agent，旧 session 可回看；
- 无权限切换拒绝；
- Agent 禁用/不健康时 fail-closed，不回退到其他 Agent；
- Connector 重启后 active route 保留。

### 7.2 动态 coordinator

- 任意 Agent 可被授予 lead；
- 非 lead 不能委派、取消、广播；
- lead 过期/撤销后立即失效；
- 子任务只能委派给同 Team 成员；
- 任务深度和 fanout 超限拒绝；
- Worker 不能直接获得用户消息。

### 7.3 并发与队列

- 同一 Agent 任务数超过 configuredConcurrency 后，其余 queued 且有 queuePosition；
- effectiveConcurrency 受 runtime capability 限制；
- 不同 Agent 两个任务并行；
- 同一 AgentSession 绝不并发；同一 Agent 多 session 可在上限内并行；
- 取消 queued/running 任务释放正确；
- control-plane/agent sidecar 重启后状态可恢复或明确 needs_attention。

### 7.4 模型

- Agent 默认模型改变，新 session 使用新模型；
- session override 只影响当前 session；
- 不支持 live switch 的 runtime 明确提示 next-session；
- 非 Group owner 用户不能改其他 Agent 模型；
- Group owner 可批量设置 Group 内全部 Agent 模型；部分 Agent 无对应 Provider 时逐项失败；
- 非法 provider/model 被拒绝。

## 8. 已确认与仍需讨论的问题

### 8.1 已确认

1. 现阶段一个 Group 对应一个 Gateway 人类用户 + 多个 Agent；
2. Group owner 可管理 Group 内全部 Agent 的模型和 Provider 路由；
3. Worker/执行者之间不直接通信，所有 Agent 间消息都经 SHE；
4. 每 Agent 并发默认按 sandbox CPU 配额，提供可调接口；同一 AgentSession 固定串行；
5. 协调权限按 Task 树动态授予，不建立永久 TeamGroup 权力层级；
6. Gateway 会话切换使用 `/agent <id>`，`/agent new <id>` 创建新 session；
7. Connector 新增 `defaultAgentId` / Group 归属，旧 `agentId` 只读兼容一个版本；
8. 旧 TeamGroup 的 Secretary 作为新任务的初始 coordinator，不改写历史 Task；
9. CPU 配额取 sandbox spec 的 `cpus`，`effectiveConcurrency = min(configured, runtimeCapability, safetyLimit)`；
10. 同一 Agent 并发默认只跨不同 AgentSession 生效；同一 Topic 内默认不并行创建同一 Agent 的多 session；
11. Group 内批量模型设置返回逐 Agent 结果，允许部分成功；
12. 第一阶段 Connector 与 Group 做 1:1 UI，数据模型预留多 Connector；
13. Task 可见范围：Group owner 全组；Coordinator 本任务树；普通 Agent 只看自己参与的任务；
14. Coordinator 默认不能修改 Worker 模型，模型管理权留在 Group owner；
15. Agent 队列第一版按 FIFO + priority，不做运行中抢占。

### 8.2 评审状态

本轮没有阻塞性开放问题。实现过程中如出现协议或安全边界变化，再单独提交设计评审。

## 9. 非目标

本次不包含：

- 任意 Agent 自由 mesh 通信；
- 无审计的自动 Agent 发现/注册；
- 自动故障迁移或跨机器 failover；
- 公共 Worker 池权限模型重写（只移除全局 worker 角色依赖）；
- 同一 AgentSession 并发执行（永远禁止）；
- 自动把任务拆到同 Agent 的多个 session（需要显式策略）；
- 在 Agent prompt 中透传 bot secret、模型 secret 或 control token。

## 10. 评审通过后的实施顺序

```text
Slice 0  契约冻结
   ↓
Slice 1  会话路由（先让 SHE 真正掌握“和谁聊”）
   ↓
Slice 2  动态 coordinator（让任意 Agent 可被授予调度权）
   ↓
Slice 3  Agent Work Queue（把单并发和排队做成可见、可恢复）
   ↓
Slice 4  统一模型控制（PWA / CLI / Gateway）
   ↓
Slice 5  迁移、文档、E2E、发布
```

每个 Slice 完成后先跑定向测试和 typecheck；Slice 1/2/3/4 全部完成后跑 real-Docker runtime E2E 和完整发布验收。
