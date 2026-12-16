# 任务单：AgentRole 收敛与 Team 协调权限统一（第一阶段）

> 日期：2026-12-16
> 状态：已完成（第一阶段；待真实多 Agent 联调）
> 关联审核：`docs/20261216-审核-人机小团队可行性与修复建议.md`
> 关联前序：
> - `docs/20261215-任务-Team工具分级与Worker-Coordinator协作.md`
> - `docs/20261215-修复-Connector入口与Team-Coordinator职责拆分.md`

## 1. 目标

把“Agent 是什么角色”和“一个 Team 当前由谁协调”拆成两个互不混用的事实：

```text
Agent 能力事实（runtime/部署策略决定）
  canExecute / canBeEntry / teamTools(none|readonly|full) / coordinator-capable

Team 当前角色（Owner 显式设置，同一时间唯一）
  TeamGroup.coordinatorAgentId
    ├─ 当前 Coordinator：拥有 Team 协调工具权限
    └─ 其余成员：一律按 Worker 处理
```

第一阶段只收敛 AgentRole、Team Coordinator 与 Team 工具/消息权限，不实现审批流、Fleet 生命周期、TaskRunner metadata P0 等后续项。

## 2. 不可变原则

1. **不再用 `agentRole` 判定权限。** 新建 Sandbox 不要求用户选择 `agentRole`；旧字段只允许在“无 capability profile 的存量数据”兼容路径读取，不能覆盖新能力模型。
2. **`teamToolsPolicy` 是唯一的 Sandbox Team 能力配置。**
   - `none`：不注入 Team MCP，`teamTools=none`，不可协调。
   - `worker`：Team MCP 仅允许 Worker 动作，`teamTools=readonly`，不可协调。
   - `coordinator`：Team MCP 全量工具面，`teamTools=full`，具备“可被选为 Coordinator”的资格；但**不代表当前就是 Coordinator**。
3. **Team 只有一个当前 Coordinator，权威字段为 `TeamGroup.coordinatorAgentId`。** 同一 Team 不并存多个 active coordinator。
4. **Task 级 `coordinatorAgentId` 只作审计/归属。** 不是授权来源；Owner 直接交给 Worker 的根任务不会让 Worker 获得协调权。
5. **Coordinator 可以联系全体成员；Worker 只能回复/上报当前 Coordinator。** Worker 不能列出完整成员名单、不能联系其他 Worker、不能委派任务。
6. **Owner 的会话入口与服务入口切换不改变 Team Coordinator。**
7. **Worker prompt context 最小化。** Worker 只看到自己、当前 Coordinator 与当前任务；完整成员列表只给当前 Coordinator。
8. **Coordinator-first 审批流本阶段不实现。** 本轮只确保现有 permission 审批的“谁有资格作为 Coordinator 处理”基于统一角色来源。

## 3. 实施项

| ID | 任务 | 状态 | 验收 |
|---|---|---|---|
| P1.1 | 协议/存储：`AgentGroup.coordinatorAgentId` 与 SQLite migration；`AgentGroupView` 返回当前 Coordinator | [x] | 重启后保留；Team 视图可读 |
| P1.2 | 统一 Agent 能力判断：`coordinator-capable = canCoordinate && teamTools=full`；集中 legacy `agentRole` 兼容读取 | [x] | 能力不一致、旧数据兼容测试 |
| P1.3 | Team Coordinator 管理：显式设置/清除/首个可协调成员自动成为 Coordinator；切换前检查活跃委派任务 | [x] | 唯一 Coordinator；切换/清除/活跃任务阻断负例 |
| P1.4 | `CoordinationService` 不再读取 `agentRole`，改按 Team Coordinator 判定身份与方向 | [x] | Worker→Coordinator 允许；Worker→Worker 拒绝；无 Coordinator 拒绝 |
| P1.5 | `TeamToolService` 统一权限来源：只有当前 Team Coordinator 可用协调工具；移除 task-scoped coordinator 动态授权 | [x] | Owner 直派 Worker 任务不能委派；切换 Coordinator 后权限立即变化 |
| P1.6 | 执行 `TeamLeadGrant.permissions` / `maxDelegationDepth` / `maxFanout` | [x] | 权限撤销、深度超限、fanout 超限负例 |
| P1.7 | 修复 Task 根任务 `coordinatorAgentId` 默认指向执行者的问题；委派任务写入当前 Team Coordinator 作为审计 | [x] | Owner→Worker 根任务不被误判为 Coordinator；子任务审计正确 |
| P1.8 | `group-backup-source-provider` / Federation / Gateway 命令视图统一使用 Team Coordinator | [x] | 不再按 `agentRole=secretary` 找 leader |
| P1.9 | Worker prompt context 最小化；完整成员列表只注入 Coordinator | [x] | Worker context 不含其他 Worker 与模型列表 |
| P1.10 | PWA：Sandbox 创建移除 `agentRole`；Teams 页读取/切换 `coordinatorAgentId`；Gateway 只读展示当前 Coordinator | [x] | `pnpm --filter @she/pwa typecheck`/build 通过 |
| P1.11 | 测试与文档更新 | [x] | 新增/修订测试通过；相关文档与本任务单更新 |

## 4. 本轮明确不做

- Coordinator-first 审批路由、Owner digest、审批卡片/TTL；
- Agent 生命周期 Fleet 视图、pause/interrupt、mailbox turn 可观测；
- 审核文档 4.1 P0（TaskRunner metadata 注入）、4.3 capability 握手、4.5 宿主凭据解耦、4.6 用户频道回写、4.8 安全加固；
- 多级 Coordinator 或 Task 级动态 Coordinator 授权。

## 5. 兼容与迁移

- `SandboxSpec.agentRole` / `AgentInstanceView.agentRole` 保留为 deprecated 旧字段，不再由 PWA 新建时提交。
- 存量 Sandbox 无 `teamToolsPolicy` 时继续按旧策略推导能力（worker → worker；其余 legacy → coordinator）。
- 存量 Team 的 active team-scoped `TeamLeadGrant` 在启动迁移时回填 `AgentGroup.coordinatorAgentId`；没有 grant 但有 legacy `agentRole=secretary` 成员时维持现有迁移逻辑，同时写入 Coordinator 字段。
- `TeamLeadGrant` 仍保留任务/会话级授权与权限上限；Team Coordinator 身份改由 `AgentGroup.coordinatorAgentId` 持有。

## 6. 验证命令

```text
pnpm typecheck
pnpm test
pnpm pwa:build
pnpm security:check
```

## 7. 实施记录（2026-12-16）

### 7.1 数据与能力

- `AgentGroup` / `AgentGroupView` 新增唯一 `coordinatorAgentId`；SQLite migration v25 增加 `agent_groups.coordinator_agent_id` 与索引；`SqliteAgentGroupRepository` 完成读写持久化。
- `hasEffectiveCoordinatorCapability()` 收紧为 `canCoordinate && teamTools === 'full'`，避免单字段假绿。
- `isAgentCoordinatorCapable()` / `isAgentWorkerOnly()` / `isAgentEntryCapable()` 集中 legacy `agentRole` 兼容逻辑；有 capability profile 时完全忽略静态 `agentRole`。
- 新 Sandbox 的 `teamToolsPolicy` 默认值在 broker 创建时固化为 `worker`；PWA 创建表单移除 `agentRole`，只保留唯一的 Team 能力配置。

### 7.2 Team Coordinator 与权限

- `TeamLeadGrantService` 增加 `coordinatorAgentId()`、`coordinatorPolicy()`、`setTeamCoordinator()`、`clearTeamCoordinator()`、`autoAssignCoordinator()`、`reconcileCoordinator()`。
- 首个具备协调能力且 enabled 的成员在加入 Team 后自动成为 Coordinator；Owner 可显式切换/清除；存在活跃委派子任务时拒绝切换/清除。
- Team-scoped `TeamLeadGrant` 仍保存 `permissions`、`maxDelegationDepth`、`maxFanout` 与有效期；Coordinator 身份以 `AgentGroup.coordinatorAgentId` 为准。授权过期时动作权限 fail-closed，不会回退为全权限。
- `CoordinationService`、`TeamToolService`、`FederationService`、`GroupBackupSourceProvider`、Gateway 命令视图、入口路由与 `promptContextForTask` 全部改为读取同一个 Coordinator 解析结果。
- `TeamToolService` 不再认可 task-scoped coordinator；只有当前 Team Coordinator 可 delegate/cancel/federate，并实际校验 `team.delegate_task` / `team.cancel_child_task` / `team.message_workers` / `team.send_federated_message`、最大委派深度和 fanout。

### 7.3 Task 与 Worker 上下文

- `TaskService` 不再把根任务执行者默认写成 `coordinatorAgentId`；该字段只由显式审计路径写入。
- `TeamToolService` 委派任务时写入当前 Team Coordinator 作为审计归属。
- `buildTaskTeamPromptContext()` 抽出并测试：Coordinator 收到成员列表；Worker（包括“有协调能力但当前未激活”的成员）只收到自身、当前 Coordinator 与当前 task id，不接收其他 Worker、模型配置或 Federation peer。

### 7.4 PWA / API

- 新增 `PUT/DELETE /v1/agent-groups/:groupId/coordinator` 与对应 Protocol/API 类型。
- Teams 页直接从 `AgentGroupView.coordinatorAgentId` 读取当前 Coordinator，并通过新接口原子切换/清除；角色标签区分 Coordinator、Worker（可晋升）、Worker-only。
- Gateway 页面只读展示当前 Coordinator，不再加载 TeamLeadGrant 推导角色；User Connector 候选与校验统一使用能力 profile。
- Sandboxes 页移除 `agentRole` 展示/表单，Team 能力标签明确“能力上限 ≠ 当前 Coordinator”。

## 8. 验证记录

```text
pnpm typecheck             ✓
pnpm test                  ✓ 182 files / 897 tests
pnpm pwa:build             ✓ (vue-tsc + vite build)
pnpm security:check        ✓
pnpm release:check-versions ✓
```

新增/更新重点测试：

- `team-prompt-context.spec.ts`：Coordinator vs Worker 上下文最小化；能力退化时不泄露成员列表。
- `team-tool-service.spec.ts`：task.coordinatorAgentId 不再授权；Coordinator 切换后权限即时变化；permission / depth / fanout 负例。
- `coordination-service.spec.ts`：`coordinatorAgentId` 是唯一角色权威，legacy `agentRole=worker` 不再覆盖。
- `team-lead-grant-service.spec.ts`：自动指定、切换、清除、活跃委派任务阻断。
- `sqlite-store.spec.ts`：v25 migration 与 `coordinatorAgentId` 持久化。
- `agent-capability-profile.spec.ts`：协调资格需要 `canCoordinate && teamTools=full`，默认策略为 worker。
- `broker.spec.ts`：新 Agent runtime 未显式给策略时默认 `worker`。

## 9. 剩余风险与下一阶段

- 本阶段未修复审核 4.1 P0（TaskRunner 注入 `taskId/topicId/agentSessionId` 元数据），真实多 Agent 机机闭环仍需先修该项并做真实 runtime/Team MCP 集成测试。
- 未修复 4.3 capability 与 sidecar capabilities 握手、4.5 宿主 OpenCode 凭据门控、4.6 用户频道回写、4.8 安全加固、4.9 执行槽/弹性调度。
- Coordinator-first 审批流与 Owner digest/卡片仍为下一阶段。
- 本阶段未改动审批 TTL、消息频道回写和 Agent 生命周期 pause/interrupt。
