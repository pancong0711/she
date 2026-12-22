/** Platform-neutral approval wire contract shared by task and permission domains. */

export type ApprovalKindView = 'task_execution' | 'permission'
export type ApprovalRiskView = 'low' | 'medium' | 'high' | 'critical'
export type ApprovalStatusView =
  | 'pending'
  | 'approved'
  | 'denied'
  | 'expired'
  | 'cancelled'
  | 'reply_failed'

export type ApprovalOptionEffectView = 'approve' | 'reject' | 'cancel' | 'unknown'
export type ApprovalOptionScopeView = 'once' | 'session'
export type ApprovalDecisionView = 'approve' | 'reject'

export interface ApprovalOptionView {
  /** Runtime-provided option id. Policy decisions must not depend on `label`. */
  readonly optionId: string
  readonly effect: ApprovalOptionEffectView
  readonly scope: ApprovalOptionScopeView
  readonly label: string
}

export type ApprovalPrincipalView =
  | { readonly kind: 'user'; readonly id: string }
  | { readonly kind: 'leader'; readonly id: string; readonly grantId: string }
  | { readonly kind: 'policy'; readonly id: string; readonly ruleId: string }
  | { readonly kind: 'system'; readonly id: string }

/** Immutable approval subject version. A changed digest/version invalidates the approval. */
export interface ApprovalSubjectRefView {
  readonly kind: string
  readonly id: string
  readonly version: string
  readonly digest?: string
}

/** Routing/display context for Approvals inbox and leader delegation. */
export interface ApprovalContextView {
  readonly taskId?: string
  readonly topicId?: string
  readonly teamGroupId?: string
  /** Agent that delegated the task; used for leader grant authorization. */
  readonly delegatedByAgentId?: string
  /** Channel-specific routing hints for connector card delivery. */
  readonly extensions?: Readonly<Record<string, string>>
}

export interface ApprovalPolicyEvaluationView {
  readonly decision: 'allow' | 'deny' | 'ask'
  readonly ruleId: string
  readonly reason: string
  readonly version?: string
}

export interface ApprovalBudgetView {
  readonly maxChildTasks?: number
  readonly maxDelegationDepth?: number
  readonly maxTokens?: number
  readonly maxCost?: number
  readonly deadline?: number
}

/** TaskProposal execution approval payload. It must not carry mutable proposal prose. */
export interface TaskExecutionApprovalPayloadView {
  readonly proposalId: string
  /** Optional display copies; canonical version/digest live in subject. */
  readonly planVersion?: number
  readonly planDigest?: string
  readonly goalSummary?: string
  readonly scopeSummary?: string
  readonly approvedBudget?: ApprovalBudgetView
  /** WorkTasks expected to be created by this approval. */
  readonly workTaskIds?: readonly string[]
}

export type PermissionActionKindView =
  | 'shell'
  | 'file-read'
  | 'file-write'
  | 'network'
  | 'mcp-tool'
  | 'unknown'

export interface PermissionActionView {
  readonly kind: PermissionActionKindView
  readonly toolName: string
  readonly command?: string
  readonly path?: string
  readonly hosts?: readonly string[]
  readonly detail?: string
  readonly mcpServer?: string
  readonly mcpTool?: string
}

/** Runtime tool-permission approval payload. */
export interface PermissionApprovalPayloadView {
  readonly permissionId: string
  readonly requestHash: string
  readonly agentId: string
  readonly agentSessionId: string
  readonly runtimeId: string
  readonly toolName: string
  readonly action: PermissionActionView
  readonly actionPreview: string
}

export type ApprovalPayloadView =
  | TaskExecutionApprovalPayloadView
  | PermissionApprovalPayloadView

export type ApprovalRoutingTargetView = 'policy' | 'coordinator' | 'owner'

/** Durable routing decision for one approval request. */
export interface ApprovalRoutingView {
  readonly target: ApprovalRoutingTargetView
  /** Stable reason code (for example `approval_grant_matched` or `no_approval_grant`). */
  readonly reason: string
  /** Current Team Coordinator when routed to the coordinator. */
  readonly coordinatorAgentId?: string
  /** Matching ApprovalGrant when the coordinator is authorized to decide. */
  readonly grantId?: string
  /** Human-readable explanation for PWA/Connector guidance. */
  readonly detail?: string
}

export interface ApprovalRequestView<
  TKind extends ApprovalKindView = ApprovalKindView,
  TPayload extends ApprovalPayloadView = ApprovalPayloadView,
> {
  readonly approvalId: string
  readonly kind: TKind
  readonly subject: ApprovalSubjectRefView
  readonly context?: ApprovalContextView
  readonly summary: string
  readonly risk: ApprovalRiskView
  readonly requestedBy: ApprovalPrincipalView
  readonly requestedAt: number
  readonly expiresAt?: number
  readonly options: readonly ApprovalOptionView[]
  readonly payload: TPayload
  readonly policy?: ApprovalPolicyEvaluationView
  readonly routing?: ApprovalRoutingView
}

export interface ApprovalResolutionView {
  readonly approvalId: string
  readonly decision: ApprovalDecisionView
  readonly optionId: string
  readonly resolvedBy: ApprovalPrincipalView
  readonly resolvedAt: number
  readonly reason?: string
}

export interface ApprovalView<
  TKind extends ApprovalKindView = ApprovalKindView,
  TPayload extends ApprovalPayloadView = ApprovalPayloadView,
> {
  readonly request: ApprovalRequestView<TKind, TPayload>
  readonly status: ApprovalStatusView
  readonly updatedAt: number
  readonly resolution?: ApprovalResolutionView
}

export type TaskExecutionApprovalView = ApprovalView<'task_execution', TaskExecutionApprovalPayloadView>
export type PermissionApprovalView = ApprovalView<'permission', PermissionApprovalPayloadView>

export type AnyApprovalView = TaskExecutionApprovalView | PermissionApprovalView

/** Render hint for connectors that can distinguish approval cards from questions/artifacts. */
export interface ApprovalCardContentView {
  readonly type: 'approval'
  readonly approval: AnyApprovalView
}
