/** Shared approval-kernel types. Domain-specific payloads are owned by their domain lines. */

export type ApprovalKind = 'task_execution' | 'permission'

export type ApprovalRisk = 'low' | 'medium' | 'high' | 'critical'

export type ApprovalStatus =
  | 'pending'
  | 'approved'
  | 'denied'
  | 'expired'
  | 'cancelled'
  | 'reply_failed'

export type ApprovalOptionEffect = 'approve' | 'reject' | 'cancel' | 'unknown'

export type ApprovalOptionScope = 'once' | 'session'

export interface ApprovalOption {
  /** Runtime-provided option id. Only used when replying to the runtime. */
  readonly optionId: string
  /** Canonical effect; policy must never infer this from a display label alone. */
  readonly effect: ApprovalOptionEffect
  readonly scope: ApprovalOptionScope
  readonly label: string
}

export type ApprovalDecision = 'approve' | 'reject'

export type ApprovalPrincipal =
  | { readonly kind: 'user'; readonly id: string }
  | { readonly kind: 'leader'; readonly id: string; readonly grantId: string }
  | { readonly kind: 'policy'; readonly id: string; readonly ruleId: string }
  | { readonly kind: 'system'; readonly id: string }

export interface ApprovalSubjectRef {
  readonly kind: string
  readonly id: string
  /** Request hash, plan version or other immutable subject version. */
  readonly version: string
  /** Optional content digest for payloads whose version alone is not enough. */
  readonly digest?: string
}

export interface ApprovalPolicyView {
  readonly decision: 'allow' | 'deny' | 'ask'
  readonly ruleId: string
  readonly reason: string
  readonly version?: string
}

export type ApprovalRoutingTarget = 'policy' | 'coordinator' | 'owner'

export interface ApprovalRouting {
  readonly target: ApprovalRoutingTarget
  /** Stable reason code for policy/audit and UI hints. */
  readonly reason: string
  readonly coordinatorAgentId?: string
  readonly grantId?: string
  /** Human-readable routing explanation for Owner/Coordinator guidance. */
  readonly detail?: string
}

export interface ApprovalContext {
  readonly taskId?: string
  readonly topicId?: string
  readonly teamGroupId?: string
  /** Agent that delegated the task; required for leader ApprovalGrant checks. */
  readonly delegatedByAgentId?: string
  /** Channel-specific routing hints; values must be strings and are never trusted as policy. */
  readonly extensions?: Readonly<Record<string, string>>
}

export interface ApprovalRequest<TKind extends string = ApprovalKind, TPayload = unknown> {
  readonly approvalId: string
  readonly kind: TKind
  readonly subject: ApprovalSubjectRef
  /** Routing/display context for Approvals inbox and leader delegation. */
  readonly context?: ApprovalContext
  readonly summary: string
  readonly risk: ApprovalRisk
  readonly requestedBy: ApprovalPrincipal
  readonly requestedAt: number
  readonly expiresAt?: number
  readonly options: readonly ApprovalOption[]
  readonly payload: TPayload
  readonly policy?: ApprovalPolicyView
  readonly routing?: ApprovalRouting
}

export interface ApprovalResolution {
  readonly approvalId: string
  readonly decision: ApprovalDecision
  readonly optionId: string
  readonly resolvedBy: ApprovalPrincipal
  readonly resolvedAt: number
  readonly reason?: string
}

export interface ApprovalRecord<TKind extends string = ApprovalKind, TPayload = unknown> {
  readonly request: ApprovalRequest<TKind, TPayload>
  readonly status: ApprovalStatus
  readonly updatedAt: number
  readonly resolution?: ApprovalResolution
}

export type ApprovalEvent =
  | {
      readonly type: 'approval.requested'
      readonly approvalId: string
      readonly kind: ApprovalKind
      readonly subject: ApprovalSubjectRef
      readonly at: number
    }
  | {
      readonly type: 'approval.evaluated'
      readonly approvalId: string
      readonly policy: ApprovalPolicyView
      readonly at: number
    }
  | {
      readonly type: 'approval.resolved'
      readonly approvalId: string
      readonly resolution: ApprovalResolution
      readonly at: number
    }
  | {
      readonly type: 'approval.cancelled'
      readonly approvalId: string
      readonly by: ApprovalPrincipal
      readonly reason?: string
      readonly at: number
    }
  | {
      readonly type: 'approval.expired'
      readonly approvalId: string
      readonly at: number
    }
  | {
      readonly type: 'approval.reply_failed'
      readonly approvalId: string
      readonly detail: string
      readonly at: number
    }
