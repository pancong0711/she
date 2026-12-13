# 动态 Team Coordinator（Flat Team）

> 日期：2026-12-09
> 状态：Slice 2 后端与 PWA 主路径已实现
> 关联：`docs/20261209-规划-真正FlatTeam与动态Agent管理.md`、`docs/20261204-设计-同组Secretary与Worker通信.md`

## 1. 目标

Flat Team 不再把 `secretary / worker / custom` 作为 sandbox Agent 的永久角色。
Agent 是通用执行体；协调权是 SHE 在明确作用域内授予、可撤销的权限。

```text
Agent           通用 sandbox runtime
Task.coordinatorAgentId  当前任务树的协调者
TeamLeadGrant   人类 owner 授予的 scoped 协调权限
```

## 2. Task 树字段

```ts
interface Task {
  parentTaskId?: string
  rootTaskId?: string           // 根任务指向自身
  coordinatorAgentId?: string  // 根任务默认等于执行 Agent；子任务继承
  createdByAgentId?: string    // 实际发起委派的 Agent
  teamGroupId?: string
  delegationDepth?: number
}
```

规则：

- 根 Task 的 `coordinatorAgentId` 默认等于当前执行 Agent；
- child Task 从 parent 继承 `rootTaskId` 和 `coordinatorAgentId`；
- `createdByAgentId` 保留实际委派者；
- 历史 Task 缺字段时通过 `parentTaskId + createdByAgentId + agentId` 兼容推导。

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

同一作用域同一时刻使用最新的 active grant。撤销或过期后立即失效。

## 4. 权限判定

Team MCP 工具不再读取 `Agent.agentRole`，而按以下顺序判断：

1. 当前调用是否来自某个 Task turn；
2. 该 Task 的 `coordinatorAgentId` 是否等于 actor；
3. actor 是否持有 active TeamLeadGrant；
4. 目标 Agent 是否属于同一 TeamGroup 且 enabled；
5. 是否满足 delegation depth / fanout / allowed action。

因此：

- 同一个 Agent 可以在任务 A 中协调、在任务 B 中执行；
- 任意 enabled Agent 都可以成为 Coordinator；
- Worker→Worker 直接通信仍默认禁止；
- 所有通信仍然经 SHE Communication Log 与 audit。

## 5. API

```http
GET  /v1/team-lead-grants?teamGroupId=team-alpha
GET  /v1/team-lead-grants?rootTaskId=task-root
POST /v1/team-lead-grants
POST /v1/team-lead-grants/:id/revoke
```

创建 Team 级 Coordinator：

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
- 当前 active grant 的 Agent 显示为 `Coordinator`，其余为 `Member`；
- 任一成员可“设为 Coordinator”；
- 可撤销当前 Coordinator；
- 任务列表显示 child Task 的 `coordinatorAgentId` / `rootTaskId`（后续可继续增强视图）。

## 7. 兼容边界

- `AgentInstanceView.agentRole` 保留为 deprecated 字段，供旧数据和旧 UI 读取；
- 新授权、TeamGroup 成员资格、WorkerGroup 路由、Federation 不再依赖该字段；
- 旧 TeamGroup 的历史通信/任务语义不改写。
