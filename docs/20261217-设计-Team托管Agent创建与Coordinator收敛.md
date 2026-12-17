# 设计：Team 托管 Agent、快捷创建与 Coordinator 收敛

> 日期：2026-12-17
> 状态：设计与实施记录
> 关联：
> - `docs/20261216-任务-AgentRole收敛与Team协调权限统一.md`
> - `docs/20261216-任务-Coordinator切换与会话轮换.md`
> - `docs/20261213-设计-人机小团队能力矩阵与SHE入口路由.md`
> - `docs/AGENT-RUNTIME-RECIPES.md`
> - `docs/FLAT-TEAM-COMPATIBILITY.md`

## 1. 结论

SHE 继续保留两套入口，但职责不同：

| 入口 | 定位 | 自由度 |
|---|---|---|
| Teams → Agents | Team 成员与协作边界的主路径；内置受控的 Sandbox Agent 快捷创建 | 低：模板、名称、模型凭据、能力上限 |
| Agents / Sandboxes | 高级运行面，用于集中管理、诊断、自定义镜像和自由开发测试 | 高：镜像、命令、网络、资源、模型代理细节 |

Team 是协作边界，不是 Sandbox 本身：

- **Agent capability**：`teamToolsPolicy = none | worker | coordinator`，表示能力上限，不是当前角色。
- **Team role**：由 `AgentGroup.coordinatorAgentId` 派生；同一 Team 最多一个 active Coordinator。
- **Runtime carrier**：每个 team-managed Agent 独占一个 sandbox，Agent ID 固定为 `sandbox:<sandboxName>:<runtimeKind>`。

## 2. 核心不变量

1. 一个 sandbox 只承载一个 Agent runtime；team-managed Agent 必须由 Team 快捷创建流程生成 sandbox。
2. 一个 Agent 最多属于一个 TeamGroup（全局强制）；它仍可同时属于一个 WorkerGroup 调度池。
3. 只有 enabled 且 `capabilityProfile.canCoordinate === true`、`teamTools === 'full'` 的成员才能成为 Coordinator。
4. 当前 Coordinator 的唯一权威是 `AgentGroup.coordinatorAgentId` 与 `coordinatorEpoch`；Agent 上不保存 Team 角色。
5. 第一个具备协调能力的 Team Agent 默认成为 active Coordinator。若 Team 只有 worker-only Agent，则不设置 Coordinator，并明确阻塞提示。
6. 显式清除/移出 Coordinator 后不静默晋升；由 Owner 显式选择或创建新 Coordinator。
7. Coordinator 切换必须经过统一 service 路径：能力校验、成员校验、活跃任务/turn 检查、epoch 递增、旧 grant 撤销、协作 session 轮换。
8. Team 快捷创建失败时回滚 sandbox 与成员关系，避免孤儿资源；镜像构建失败不创建 sandbox。

## 3. Active Coordinator 现状与安全评估

### 3.1 已实现

- 权威字段：`AgentGroup.coordinatorAgentId`、`coordinatorEpoch`。
- `TeamLeadGrantService`：
  - `setTeamCoordinator` / `clearTeamCoordinator`
  - `autoAssignCoordinator`
  - `reconcileCoordinator`
  - `coordinatorPolicy` 与 `hasPermission`
  - 活跃任务/turn 阻断切换
  - 切换时 epoch 递增、旧 Team grant 撤销、`onCoordinatorChanged` 会话轮换
- 统一消费方：`CoordinationService`、`TeamToolService`、Federation、Group backup、Gateway 视图、prompt context。
- 能力门控：`teamToolsPolicy` + runtime health + sidecar `tools.host-mediated` handshake。
- PWA Teams 页：设置/撤销 Coordinator、能力失效提示、旧会话轮换。
- 测试：`team-lead-grant-service.spec.ts`、`team-tool-service.spec.ts`、`agent-capability-profile.spec.ts` 已通过。

### 3.2 本次收敛的问题

| 优先级 | 问题 | 本次处理 |
|---|---|---|
| P1 | 同一 Agent 可加入多个 TeamGroup，存在跨 Team 工具上下文 confused-deputy 风险 | 在 `AgentGroupService.addMember` 强制一个 Agent 最多一个 TeamGroup |
| P1 | `addMember` 每次都会自动晋升，显式清除 Coordinator 后仍可能被静默重新分配 | 仅显式 `makeCoordinator` 或首次成员便利逻辑触发；`reconcileCoordinator` 不再自动晋升 |
| P1 | `TeamLeadGrantService.create()` / `revoke()` 可绕过统一 Coordinator 变更路径 | team-scope create 复用 `setTeamCoordinator`；revoke 走清空与 epoch/session 轮换 |
| P1 | Team 内创建 Agent 缺少原子编排，sandbox 未健康时 `addMember` 会失败 | 新增控制面 `createTeamAgent` 编排：创建 sandbox → 轮询健康 → 加成员 → 设 Coordinator；失败回滚 |
| P1 | 无 Coordinator 时 UI 只显示“未设置”，没有阻塞提示 | Teams 页增加未就绪提示、首个 Agent 默认 Coordinator 语义与快捷创建面板 |
| P2 | 无 capabilityProfile 的 legacy fallback 仍保留兼容 | 团队快捷创建强制显式 `teamToolsPolicy`；legacy 兼容预留至后续迁移清理 |
| P2 | Coordinator 切换与任务准入的 TOCTOU | 记录为后续事务化加固项，本轮保持 epoch 校验与会话轮换 |

## 4. Team First 创建流程

### 4.1 Team 创建

1. 创建 TeamGroup 基础信息（名称、scope、可选 Topic）。
2. 创建后进入空 Team 状态，显示 CTA：
   - **创建首个 Agent（默认 Coordinator）**
   - 添加已有 Agent（高级）
3. Team 没有 active Coordinator 时：
   - 概览页显示“未就绪”警告；
   - 成员页提示创建 Coordinator-capable Agent 或把现有成员设为 Coordinator；
   - 后端继续 fail-closed：不能委派、不能使用 team-coordinator 路由。

### 4.2 首个 Agent 规则

- 用户选择 `Coordinator-capable`（`teamToolsPolicy=coordinator`）时，创建成功并健康后自动设为 active Coordinator。
- 用户选择 `Worker-only`（`teamToolsPolicy=worker`）时，正常加入 Team，但不设 Coordinator，并展示阻塞提示。
- 后续 Agent 默认 `Worker-only`；需要可晋升能力时由用户显式选择 `Coordinator-capable`，但不会自动替换当前 Coordinator。
- 准确表述是“第一个具备协调能力的成员默认成为 Coordinator”，而不是 worker-only Agent 自动升级。

### 4.3 生命周期

- 移出 Team 默认只解除成员关系，保留 Agent/Sandbox。
- 销毁 Sandbox 由 Sandboxes 页或显式操作完成；后续应联动清理成员关系（本轮先在 UI 显示 Team 标签，服务端保留 fail-closed 行为）。
- 归档 Team 不销毁 sandbox；归档后 Team 不可接收新任务/协调消息。
- 删除当前 Coordinator 前仍检查活跃委派任务；删除后清空 Coordinator，不静默晋升。

## 5. Team 快捷创建 Sandbox Agent

### 5.1 受控 recipe 集合

Team 快捷入口只提供已验证的 host-mediated Team MCP runtime：

- `dsh-acp`
- `dsh-acp-minimal`
- `kimi-acp-no-subagent`
- `mcode-acp`
- `mcode-acp-no-subagent`
- `qwen-code-0`
- `opencode`

不暴露 `dsh` command、`qwen` command、`zcode`、`hermes`、`pi` 等非团队推荐模板。高级 Sandboxes 页仍可使用全部 recipe。

### 5.2 简化表单

必填/可见：

- Agent 显示名称
- Runtime 模板
- 能力上限：`Coordinator-capable` / `Worker-only`
- 模型凭据（Model Access Provider Route，可选；有凭据时默认 `model-proxy`）
- 首 Agent 且无 Coordinator 时：是否创建后设为 Coordinator（默认开）

隐藏/自动：

- 镜像、启动命令、网络模式、资源；默认使用 recipe `recommendedResources`
- `teamToolsPolicy` 由能力上限写入 sandbox `agentRuntime`
- sandbox label 写入 `she.team.groupId` 与 `she.team.managed`
- model-proxy 模式下自动补齐预装镜像并构建/校验
- 预装镜像构建与校验失败时不创建 sandbox

### 5.3 后端编排 API

新增控制面接口：

```http
POST /v1/agent-groups/:groupId/agents
```

请求：

```ts
interface CreateTeamAgentRequest {
  readonly sandbox: SandboxSpec
  readonly makeCoordinator?: boolean
  readonly displayName?: string
}
```

响应：

```ts
interface TeamAgentCreateResultView {
  readonly groupId: string
  readonly sandbox: SandboxView
  readonly agent: AgentInstanceView
  readonly member: AgentGroupMemberView
  readonly coordinatorAgentId?: string
}
```

编排步骤：

1. 校验 Team 可写、sandbox 带 `agentRuntime`。
2. `makeCoordinator=true` 时校验 `teamToolsPolicy=coordinator`。
3. 写入 `she.team.groupId` label 后创建 sandbox。
4. 轮询 Agent 健康（带缓存刷新），直到 `enabled && healthy && canExecute`；如设 Coordinator 还需 `isAgentCoordinatorCapable`。
5. 加入 Team 成员。
6. 如请求设置 Coordinator，则走 `setTeamCoordinator` 统一路径。
7. 任一步失败：逆序移除成员、销毁 sandbox（保留数据目录），返回原始错误。

镜像拉取/构建仍由 companion 的 `agent-image-build` job 完成，控制面负责状态权威，PWA 负责展示进度。

## 6. PWA 重构

### 6.1 Teams 页

- 概览：Coordinator 未设置/不可用时显示阻塞警告和跳转 CTA。
- Agents tab：
  - 新增 `TeamAgentCreatePanel` 快捷创建卡片；
  - 保留“添加已有 Agent”高级入口，并支持可选“同时设为 Coordinator”；
  - 成员卡显示角色、sandbox 状态、模型与健康；
  - 移除当前 Coordinator 后显示未就绪提示。
- 新建 Team 后空状态明确提示“创建首个 Agent 并作为 Coordinator”。

### 6.2 Sandboxes / Agents 页

- Sandboxes 保留完整高级创建能力，并在 team-managed sandbox 卡片显示所属 Team。
- Agent 仍作为所有 sandbox/host runtime 的统一注册表，支持诊断、模型、启停与并发管理。

### 6.3 共享逻辑

- 抽出 `team-agent.ts` 纯函数：受控 recipe 过滤、sandbox spec 构建、默认能力选择。
- 与 Sandboxes 页复用 recipe/镜像检查 API，避免复制后端状态逻辑。

## 7. 验收标准

- [x] 同一 Agent 加入第二个 TeamGroup 被拒绝（`conflict`）。
- [x] 同一 Agent 仍可同时加入一个 WorkerGroup 和一个 TeamGroup。
- [x] `makeCoordinator=true` 时，创建、健康检查、加成员和设置 Coordinator 原子完成；失败回滚。
- [x] 首个 Coordinator-capable Agent 默认成为 active Coordinator。
- [x] worker-only 首 Agent 创建后不设 Coordinator，Teams 页出现阻塞提示。
- [x] 显式清除 Coordinator 后，再次添加成员不会静默自动晋升。
- [x] Team 快捷创建只展示受控 recipe；模型可用时默认 model-proxy。
- [x] 快捷创建创建的 sandbox 带 `she.team.groupId` label。
- [x] PWA Teams 页展示快捷创建面板、未就绪提示和首个 Agent 默认 Coordinator 逻辑。
- [x] `pnpm typecheck`、`pnpm test`、`pnpm pwa:build` 通过。

## 8. 实施记录

### 8.1 后端

- `packages/protocol/src/management.ts`
  - `AddAgentGroupMemberRequest.makeCoordinator`
  - `CreateTeamAgentRequest` / `TeamAgentCreateResultView`
- `apps/control-plane/src/agent-group-service.ts`
  - TeamGroup 成员加入时拒绝已在其他 TeamGroup 的 Agent；WorkerGroup 调度池不受影响。
- `apps/control-plane/src/team-lead-grant-service.ts`
  - `reconcileCoordinator` 清理失效 Coordinator 后不再静默晋升。
  - team-scope `create()` 复用 `setTeamCoordinator()`。
  - team grant `revoke()` 清空 Coordinator 时走 epoch 递增、grant 撤销与会话轮换路径。
- `apps/control-plane/src/team-agent-provisioning-service.ts`
  - 新增 Team Agent 创建编排：校验 Team/spec → 写 team label 创建 sandbox → 刷新探测健康 → 加成员 → 可选设置 Coordinator → 失败回滚成员与 sandbox。
- `apps/control-plane/src/routes/agent-groups.ts` / `main.ts`
  - 新增 `POST /v1/agent-groups/:groupId/agents`。
  - `POST /v1/agent-groups/:groupId/members` 支持 `makeCoordinator`；仅当 Team 为空时保留首次成员便利分配，后续添加不静默晋升。

### 8.2 PWA

- `apps/pwa/src/team-agent.ts`
  - 受控 recipe 过滤与排序、默认能力选择、预装镜像计划、Team sandbox spec 构建。
- `apps/pwa/src/components/TeamAgentCreatePanel.vue`
  - 快捷创建表单：名称、模板、能力上限、Model Access Provider Route、是否设为 Coordinator；自动镜像构建/校验与进度日志。
- `apps/pwa/src/pages/TeamsPage.vue`
  - 概览与 Agents tab 增加 Coordinator 未就绪/不可用警告；
  - 首个 Agent 默认 Coordinator 语义；
  - 添加快捷创建面板、已有 Agent 添加保留为高级入口；
  - 未设置 Coordinator 时提示创建或指定。
- `apps/pwa/src/pages/SandboxesPage.vue`
  - team-managed sandbox 显示所属 Team label。
- `apps/pwa/src/pages/AgentsPage.vue`
  - Agent 列表直接显示所属 Team 与 Coordinator / Worker 角色。
- `apps/pwa/src/components/HelpPanel.vue`
  - 更新 Teams 与 Team Agent 创建说明。

### 8.3 测试与验证

```text
pnpm typecheck               ✓
pnpm test                    ✓ 200 files / 1000 tests
pnpm --filter @she/pwa build ✓
```

新增/更新的测试：

- `apps/control-plane/tests/agent-group-service.spec.ts`：单 TeamGroup 归属约束与 WorkerGroup 兼容。
- `apps/control-plane/tests/team-lead-grant-service.spec.ts`：reconcile 不静默晋升、Coordinator 事件。
- `apps/control-plane/tests/team-agent-provisioning-service.spec.ts`：创建/健康等待/Coordinator/失败回滚。
- `apps/pwa/tests/team-agent.spec.ts`：受控 recipe、镜像计划与 sandbox spec。
- `apps/control-plane/tests/team-tool-qoder.spec.ts`：按 `team_tool.invoked` 过滤工具审计事件。
- `apps/control-plane/tests/team-mutation-lock.spec.ts`：同 Team 串行化、不同 Team 不互相阻塞。
- `packages/protocol/tests/protocol.spec.ts`：无 profile 且无显式 legacy 角色时 Coordinator 能力 fail-closed。

### 8.4 第二轮加固（已实施）

1. **显式默认 TeamLeadGrant**
   - `setTeamCoordinator()` 成功后会物化一份显式默认 `TeamLeadGrant`（全权限、depth=1、fanout=3），不再依赖 `coordinatorPolicy()` 的隐式全量回退。
   - 首次 `TeamLeadGrantService.create()` 会替换掉形状匹配的默认 grant，再写入显式 scoped grant；非默认 grant 仍禁止静默覆盖。
   - `materializeDefaultGrant=false` 仅供显式 grant 创建路径使用。
2. **Sandbox 销毁与 Team 成员关系联动**
   - PWA 删除 team-managed sandbox 后，按 `she.team.groupId` label 调用成员移除，Coordinator 由后端统一清空并轮换会话。
   - 清理失败（例如存在活跃委派任务）会保留失败提示，团队状态继续 fail-closed。
   - Agent 被临时禁用时保留成员身份，但 Teams/Agents 页面展示不可用状态，后端拒绝其 Coordinator 操作；恢复启用后仍可继续使用。
3. **Coordinator 切换与任务委派串行化**
   - 新增 `TeamMutationLock`，以 TeamGroup 为粒度串行化 `setTeamCoordinator` / `clearTeamCoordinator` / `autoAssignCoordinator` / `reconcileCoordinator` 与 `TeamToolService.delegateTask`。
   - 同一进程内，委派任务与 Coordinator 切换不再交错；跨进程仍需依赖单 control-plane 部署约束与后续 SQLite 事务/epoch 校验。
4. **Coordinator 能力回退收紧**
   - 无 `capabilityProfile` 时，`isAgentCoordinatorCapable()` 只承认显式 `agentRole='secretary'`；无角色的 legacy Agent 不再默认具备协调能力。
   - 无 `teamToolsPolicy` 的 legacy sandbox 仅在显式 `agentRole='secretary'` 时保留 Coordinator 资格，其余一律按 worker-scoped Team 工具处理。

### 8.5 后续可选加固项

1. 将 `TeamMutationLock` 的串行化扩展到多 control-plane 实例（数据库 advisory lock / 单调协调 epoch 二次校验）。
2. 进一步移除协议层 legacy `agentRole` 字段与旧数据迁移清理。
3. 为 Sandboxes 页之外的 sandbox 删除路径提供控制面事件通知（当前由 PWA 显式清理成员关系）。
