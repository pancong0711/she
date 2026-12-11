# 协议草案：消息/任务与 Approval wire schema

> 日期：2026-12-10 ｜ 状态：草案，待审批/授权线 review
> 分支：`feature/message-task-phase1`
> 关联：
> - `docs/20261210-设计-Agent回复任务与结果列表语义.md`
> - `docs/20261210-设计-双线并行与审批平台边界.md`
> - `docs/20261210-实现-消息任务线第一阶段.md`
> - `docs/20261210-实现-ApprovalKernel第一阶段.md`

## 1. 目的

在不破坏现有 gateway.v1 和 session transcript 的前提下，为以下对象提供第一批平台中立的 wire contract：

- `TaskProposal`；
- `ProposalTaskLink`；
- `WorkTask`；
- `AgentRun`；
- Proposal 进展投影；
- `task_execution` 与 `permission` 两类审批；
- transcript 中的 approval 消息字段。

本草案只定义结构，不改变真实 TaskRunner、Gateway 事件映射和 PWA 渲染。审批/授权线 review 后，再由 control-plane 和 connector 逐项接入。

## 2. 新增文件

```text
packages/protocol/src/approval.ts
packages/protocol/src/approval-fixtures.ts
packages/protocol/src/work.ts
packages/protocol/src/work-fixtures.ts
packages/protocol/tests/work-approval.spec.ts
```

## 3. Approval schema

### 3.1 通用字段

```ts
type ApprovalKindView = 'task_execution' | 'permission'
type ApprovalRiskView = 'low' | 'medium' | 'high' | 'critical'
type ApprovalStatusView =
  | 'pending'
  | 'approved'
  | 'denied'
  | 'expired'
  | 'cancelled'
  | 'reply_failed'
```

审批请求包含：

- `approvalId`；
- `kind`；
- `subject: { kind, id, version, digest? }`；
- `summary`；
- `risk`；
- `requestedBy: ApprovalPrincipalView`；
- `requestedAt` / `expiresAt?`；
- 可选 `context: { taskId?, topicId?, teamGroupId? }`，用于 Approvals inbox、Leader 路由和按任务过滤；
- canonical `options`，只依赖 `effect + scope`，不依赖上游 label；
- 领域 `payload`；
- 可选 `policy`。

### 3.2 subject 稳定性规则

- `permission`：`subject.id = permissionId`，`subject.version = requestHash`；
- `task_execution`：`subject.id = proposalId`，`subject.version` 绑定 plan version，`subject.digest = planDigest`；
- 任何影响决策的 action、计划或预算变化都必须改变 subject version/digest；
- 同一个 subject 可以产生多个 approval，Kernel 和 wire schema 均不假设 Proposal 与 WorkTask 一对一。

### 3.3 TaskExecutionApprovalPayloadView

```ts
interface TaskExecutionApprovalPayloadView {
  proposalId: string
  planVersion?: number       // 可选展示副本；canonical 值在 subject.version
  planDigest?: string        // 可选展示副本；canonical 值在 subject.digest
  goalSummary?: string
  scopeSummary?: string
  approvedBudget?: ApprovalBudgetView
  workTaskIds?: readonly string[]
}
```

`payload` 只承载审批展示和关联所需的摘要，不承载完整 Proposal 正文。canonical 的 plan version/digest 必须放在 `subject.version` / `subject.digest`。Proposal 正文仍由任务线保存，Approval Kernel 不应读取或修改它。

任务线已在 `packages/protocol/tests/work-approval.spec.ts` 中直接读取审批线的 `packages/approval/fixtures/approval-task-execution.json` 和 `approval-permission-high-user.json`，验证 wire 类型可以无损承载其关键字段。

权限请求的 `requestedBy` 必须是 runtime/system/agent，例如 `{ kind: 'system', id: 'qwen-code-0' }`；`policy` 只用于 `request.policy` 的策略评估结果。

### 3.4 PermissionApprovalPayloadView

```ts
interface PermissionApprovalPayloadView {
  permissionId: string
  requestHash: string
  agentId: string
  agentSessionId: string
  runtimeId: string
  toolName: string
  action: PermissionActionView
  actionPreview: string
}
```

`actionPreview` 是脱敏展示字段；原始 action 的审计和脱敏由审批线负责。

### 3.5 审批记录和 card

```ts
interface ApprovalView {
  request: ApprovalRequestView
  status: ApprovalStatusView
  updatedAt: number
  resolution?: ApprovalResolutionView
}
```

`ApprovalView` 是可嵌入 transcript/gateway 的稳定渲染对象，分化为：

- `TaskExecutionApprovalView`；
- `PermissionApprovalView`；
- `AnyApprovalView`。

## 4. Transcript 约定

`SessionMessageView.role` 增加 `'approval'`，并增加可选字段：

```ts
approval?: ApprovalView
```

规则：

- `role='approval'` 时必须有 `approval`；
- 普通 question 继续使用 `role='interaction'` + `interaction`；
- artifact 仍使用 artifact 引用，不使用 approval role；
- approval 消息可以出现在对话或 Task 详情中，但默认不进入结果列表；
- 现有的 `GatewayApprovalRequestedEvent` 暂不删除；后续在 gateway 映射层增加 additive 字段或新事件变体，不在本阶段直接替换旧字段。

## 5. Proposal / WorkTask schema

### 5.1 TaskProposalView

字段与 `packages/core/src/proposal.ts` 对齐，但属于发布协议视图：

- 目标和起因；
- scope、acceptanceCriteria、expectedOutputs；
- plan、taskTreeDraft；
- risk、budget、constraints、sideEffects；
- 拆分/合并/替代关系；
- origin、sourceSession/Turn；
- planVersion、planDigest、status、approvalId、latestApproval。

### 5.2 ProposalTaskLinkView

```ts
interface ProposalTaskLinkView {
  proposalId: string
  taskId: string
  role: 'implements' | 'contributes' | 'supports' | 'tracks'
  weight?: number
  createdAt: number
}
```

### 5.3 WorkTaskView

- `taskId`、`topicId`、`title`、`status`；
- `parentTaskId` / `rootTaskId`；
- 来源 session/turn；
- `approvedPlanVersion`；
- `proposalLinks`；
- `resultSummary`、`artifactCount`；
- 时间戳。

`WorkTaskView` 是结果列表的一级条目；`TaskProposalView` 默认进入待确认/设计列表。

### 5.4 AgentRunView

- run/session/turn/agent/session/task 关联；
- 输入/输出 message id；
- 状态和起止时间。

AgentRun 是执行记录，不是结果列表条目。

### 5.5 Artifact delivery

`GatewayArtifactRef` 增加可选字段：

```ts
type ArtifactDeliveryView = 'auto' | 'on-demand' | 'inline'
interface GatewayArtifactRef {
  // ...existing fields
  final?: boolean
  delivery?: ArtifactDeliveryView
}
```

- `auto`：连接器可按策略自动发送；
- `on-demand`：只在用户查看/下载时发送，不进入默认聊天流；
- `inline`：可由连接器尝试内联展示；
- report artifact 默认使用 `on-demand`，AgentAnswer 正文仍由 session/task 消息承载。

### 5.6 ProposalProgressView

只暴露分组计数：

- linkedTasks：total/running/succeeded/failed/needsAttention；
- childProposals：total/active/completed/deferred；
- acceptance：met/total。

不计算单一百分比，避免把 Task 数量错误等同于 Proposal 完成度。

## 6. Fixtures

新增 wire-level canonical fixtures：

### Approval

- `approval-task-execution`：TaskProposal 执行审批，包含 planVersion/digest；
- `approval-permission-high-user`：高风险工具权限审批；
- 测试覆盖同一 Proposal 多个 approval 的情况。

### Work

- `task-proposal-draft`；
- `task-proposal-split-parent` / `task-proposal-split-child`；
- `task-proposal-merge`；
- `task-proposal-deferred`；
- `task-proposal-plan-revision`；
- `work-task-multi-proposal`；
- `agent-run-without-work-task`；
- `proposal-progress`。

## 7. 兼容性与 Gateway 映射

- 新增文件，不删除或重命名现有 protocol 类型；
- `SessionMessageView.role` 只增加新成员，`approval` 为可选字段；
- 现有 `GatewayApprovalRequestedEvent` 保持可用，并 additive 增加：
  - `approvalKind?: 'permission' | 'task_execution'`；
  - `approval?: AnyApprovalView`；
  - `interactionId` 作为 `approval.request.approvalId` 兼容别名。
- 新增 `approval.resolved` gateway task event：
  - 至少包含 `approvalId`、`approvalKind`、`decision`、`resolvedBy`、`resolvedAt`；
  - 可选携带完整 `approval` view。
- 所有新增字段为 additive，旧连接器可忽略未知字段；
- 不改 `packages/approval` 的 Kernel 类型，避免循环依赖。

## 8. 需要审批线 review 的点

1. `PermissionApprovalPayloadView` 与 `PermissionApprovalPayload` 是否字段完全可映射；
2. `ApprovalPrincipalView` 是否覆盖 user/leader/policy/system；
3. `subject.version/digest` 的绑定规则是否足够；
4. `ApprovalView` 是否满足 PWA permission card 和 TaskProposal card 的共同数据需求；
5. `approval` transcript role 是否符合审批线的 UI 规划；
6. 后续 gateway event 映射采用 additive fields 还是新事件类型。

## 9. 尚未完成

- control-plane 的 Proposal/WorkTask 查询服务；
- Approval Kernel → protocol `ApprovalView` 映射；
- Gateway event 映射；
- PWA 渲染；
- TaskRunner 的 AgentRun/WorkTask 拆分；
- 持久化与迁移。


## 10. 运行时 invariant

TypeScript 泛型不能保证 `kind / subject / payload / options / resolution` 一致，因此 wire v0 在跨域投影前必须经过审批线 validator：

```text
validateApprovalRequest
validateApprovalRecordForWire
assertApprovalRequestWireCompatible
assertApprovalRecordWireCompatible
```

任务线已新增 `packages/control/tests/approval-wire-contract.spec.ts`，验证：

- permission：`subject.version === payload.requestHash`；
- task_execution：`subject.version === "plan-v<N>"`，`subject.digest` 必填，payload 副本存在时必须一致；
- options 至少包含 approve 与 reject/cancel，optionId 唯一；
- pending 不得有 resolution；approved/denied 必须匹配对应 option；
- context 可携带 taskId/topicId/teamGroupId。


## 11. HTTP API（Additive）

Proposal：

```text
GET    /v1/proposals?topicId=...&query=...&status=...
POST   /v1/proposals
GET    /v1/proposals/:id
POST   /v1/proposals/:id/request-approval
POST   /v1/proposals/:id/work-tasks
```

Approval：

```text
GET    /v1/approvals?kind=&status=&taskId=&topicId=&teamGroupId=
GET    /v1/approvals/:id
POST   /v1/approvals/:id/resolve
POST   /v1/approvals/:id/cancel
```

返回体：

- Proposal 使用 `TaskProposalView` / `ProposalListItemView`；
- Approval 使用 `AnyApprovalView`；
- request-approval 使用 `TaskProposalApprovalResultView`；
- work-tasks 使用 `WorkTaskMaterializationView`；
- 所有接口通过 `{ ok, value }` / `{ ok, error }` 包装；
- 错误码复用 `invalid_request`、`not_found`、`conflict`。


## 12. Agent permission event（Additive）

Agent 协议新增：

```ts
interface AgentPermissionRequestEvent {
  kind: 'permission-request'
  requestId: string
  toolName: string
  toolKind?: string
  runtimeId?: string
  action?: {
    kind: 'shell' | 'file-read' | 'file-write' | 'network' | 'mcp-tool' | 'unknown'
    toolName: string
    command?: string
    path?: string
    hosts?: readonly string[]
    detail?: string
  }
  options: readonly {
    optionId: string
    effect: 'approve' | 'reject' | 'cancel' | 'unknown'
    scope: 'once' | 'session'
    label: string
  }[]
  rawInputDigest?: string
}
```

规则：

- adapter 只发送它真实知道的 requestId/toolCall/options；
- control-plane 补全 agentId/agentSessionId/taskId/topicId/teamGroupId；
- runtimeSessionId 不进入 approval wire payload；
- permission-request 不映射为 `interaction-request`；
- question 继续使用 `interaction-request`。


## 13. Gateway approval realtime events

新增顶层审批事件流，避免为了 approval 伪造 taskId/topicId：

```ts
interface GatewayApprovalServerEvent {
  type: 'approval'
  event: GatewayApprovalEvent
}
```

事件类型：

- `approval.requested`
- `approval.evaluated`
- `approval.resolved`
- `approval.cancelled`
- `approval.expired`
- `approval.reply_failed`

共同字段：

```ts
eventId, sequence, cursor, emittedAt
approvalId
approvalKind
taskId?
topicId?
teamGroupId?
approval: AnyApprovalView
```

`approval.resolved` 额外包含 `decision`。

Gateway SDK 新增可选：

```ts
GatewayAdapter.onApprovalEvent?(event: GatewayApprovalEvent): Promise<void>
```

与 `onTaskEvent` 分离，避免把 permission/task_execution 审批塞入 task 生命周期。
