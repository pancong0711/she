# 动态 Team Coordinator（Flat Team）

> 日期：2026-12-09
> 状态：Slice 2 主路径已实现；2026-12-16 第一阶段模型更新
> 更新说明：Team Coordinator 身份已收敛为 `AgentGroup.coordinatorAgentId`；Task 级 `coordinatorAgentId` 仅作审计，不再作为授权来源。最新口径见 `docs/20261216-任务-AgentRole收敛与Team协调权限统一.md`。
> 关联：`docs/20261209-规划-真正FlatTeam与动态Agent管理.md`、`docs/20261204-设计-同组Secretary与Worker通信.md`

## 1. 目标

Flat Team 不再把 `secretary / worker / custom` 作为 sandbox Agent 的永久角色。
Agent 是通用执行体；协调权是 SHE 在明确作用域内授予、可撤销的权限。

```text
Agent                         通用 sandbox runtime
AgentGroup.coordinatorAgentId Team 当前唯一 Coordinator（身份权威）
TeamLeadGrant                 人类 owner 授予的 Coordinator 权限/深度/fanout 上限
Task.coordinatorAgentId       任务树审计归属（不参与授权）
```

## 2. Task 树字段

```ts
interface Task {
  parentTaskId?: string
  rootTaskId?: string           // 根任务指向自身
  coordinatorAgentId?: string  // 仅审计归属；不再默认等于执行 Agent，也不授权
  createdByAgentId?: string    // 实际发起委派的 Agent
  teamGroupId?: string
  delegationDepth?: number
}
```

规则：

- 根 Task 的 `coordinatorAgentId` 不再默认等于执行 Agent；
- Coordinator 通过 `team_delegate_task` 委派时显式写入当前 Team Coordinator 作为审计归属；child Task 继承 `rootTaskId` 与 parent 的 `coordinatorAgentId`；
- `createdByAgentId` 保留实际委派者；
- 历史 Task 的 task 级 coordinator 字段只用于审计/展示推导，不再作为授权来源。

## 3. TeamLeadGrant

```ts
type TeamLeadGrantScope =
  | { kind: 'conversation'; conversationKey: string }
  | { kind: 'team'; teamGroupId: string }
  | { kind: 'task'; rootTaskId: string }

interface TeamLeadGrant {
  id: string
  scope: TeamLeadGrantScope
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

Team Coordinator 身份以 `AgentGroup.coordinatorAgentId` 为准；Team-scoped TeamLeadGrant 只提供权限与上限。权限 grant 过期/撤销后动作 fail-closed，但不会自动把权限恢复为全量默认值。

## 4. 权限判定

Team MCP 工具不再读取 `Agent.agentRole`，而按以下事实判断：

1. actor 是否为当前 `TeamGroup.coordinatorAgentId` 且具备 `canCoordinate=true + teamTools=full` 的有效能力 profile；
2. 目标 Agent 是否属于同一 TeamGroup 且 enabled；
3. 是否满足 LeadGrant permissions / delegation depth / fanout / allowed action。

因此：

- 只有 Owner 显式选定的当前 Team Coordinator 可以协调；其余成员一律按 Worker 处理；
- 任意 `coordinator-capable` 且 enabled 的成员都可被 Owner 选为 Coordinator，切换后权限立即生效；
- Task 级 `coordinatorAgentId` 不会让执行该任务的 Worker 自动获得协调权；
- Worker→Worker 直接通信仍默认禁止；
- 所有通信仍然经 SHE Communication Log 与 audit。

## 4.1 Coordinator 切换与会话轮换

- 每次 Coordinator 切换/清除都会递增 `AgentGroup.coordinatorEpoch`；
- 切换前检查活跃 Team 任务、活跃 Agent turn 与 busy session，存在则拒绝；
- 切换后该 Team Topic 下现有成员协作 AgentSession 被标记 `teamRoleStale:<teamId>=true`；
- 旧会话保留用于 transcript/审计，但下一次任务或 mailbox 投递不会复用，而是懒创建新 AgentSession；
- 新 AgentSession 与每次 prompt context 都会注入当前 Coordinator 与当前 Agent 的 Team 角色；
- `team_send_message` 支持 `recipient: { kind: 'coordinator' }`，服务端实时解析当前 Coordinator；
- 旧 Coordinator 消息线程回复会 fail-closed，提示使用当前 Coordinator 重新发送。

## 5. API

```http
GET  /v1/team-lead-grants?teamGroupId=team-alpha
GET  /v1/team-lead-grants?rootTaskId=task-root
POST /v1/team-lead-grants
POST /v1/team-lead-grants/:id/revoke
PUT  /v1/agent-groups/:groupId/coordinator
DELETE /v1/agent-groups/:groupId/coordinator
```

切换/清除 Team Coordinator 使用 `PUT/DELETE /v1/agent-groups/:groupId/coordinator`；存在活跃委派子任务时会拒绝切换。TeamLeadGrant 创建接口保留兼容，但新 PWA 不再用它表达 Team Coordinator 身份。

历史兼容示例：

```json
{
  "scope": { "kind": "team", "teamGroupId": "team-alpha" },
  "leaderAgentId": "sandbox:sbx-a:opencode",
  "permissions": ["team.delegate_task", "team.message_workers"],
  "maxDelegationDepth": 1,
  "maxFanout": 3
}
```

## 6. PWA

Teams 页面：

- 成员不再按全局 Secretary/Worker 标签展示；
- `AgentGroup.coordinatorAgentId` 指向的成员显示为 `Coordinator`，其余按能力显示 `Worker（可晋升）` 或 `Worker-only`；
- 只有 `canCoordinate=true + teamTools=full` 的成员可被“设为 Coordinator”；
- 可切换或撤销当前 Coordinator；活跃委派任务进行中会提示/阻止；
- 任务列表显示 child Task 的 `coordinatorAgentId` / `rootTaskId`（仅审计/展示）。

## 7. 兼容边界

- `AgentInstanceView.agentRole` 保留为 deprecated 字段，仅作无 capability profile 旧数据兼容；新 Sandbox 创建不再提供该选择；
- 新授权、TeamGroup 成员资格、WorkerGroup 路由、Federation、Coordination 与 Team MCP 均不再依赖该字段；
- 旧 TeamGroup 的历史通信/任务语义不改写。
