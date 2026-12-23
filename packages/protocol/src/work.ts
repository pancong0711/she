/** TaskProposal, WorkTask, AgentRun and result-list wire views. */

import type { ApprovalRiskView, TaskExecutionApprovalView } from './approval.js'

export type ProposalOriginView = 'user' | 'agent' | 'schedule' | 'system'
export type ProposalRiskView = ApprovalRiskView

export type ProposalLifecycleStatusView =
  | 'draft'
  | 'proposed'
  | 'approved'
  | 'executing'
  | 'deferred'
  | 'completed'
  | 'rejected'
  | 'withdrawn'
  | 'merged'
  | 'superseded'

export interface ProposalAcceptanceCriterionView {
  readonly criterionId: string
  readonly description: string
  readonly status?: 'pending' | 'met' | 'waived'
}

export interface ProposalExpectedOutputView {
  readonly kind: 'answer' | 'artifact'
  readonly description: string
}

export interface ProposalPlanStepView {
  readonly step: string
  readonly assigneeAgentId?: string
  readonly dependsOn?: readonly string[]
}

export interface ProposalTaskNodeView {
  readonly nodeId: string
  readonly title: string
  readonly goal: string
  readonly assigneeAgentId?: string
  readonly dependsOn?: readonly string[]
}

export interface ProposalBudgetView {
  readonly maxChildTasks?: number
  readonly maxDelegationDepth?: number
  readonly maxTokens?: number
  readonly maxCost?: number
  readonly deadline?: number
}

export type ProposalWorkTaskMaterializationStatusView = 'pending' | 'succeeded' | 'failed'

export interface ProposalWorkTaskMaterializationView {
  readonly approvalId: string
  readonly workTaskIds: readonly string[]
  readonly status: ProposalWorkTaskMaterializationStatusView
  readonly attempts: number
  readonly updatedAt: number
  readonly lastError?: string
}

export interface TaskProposalView {
  readonly proposalId: string
  /** Optional Topic label; Workspace/Team/TaskTree are hard scopes. */
  readonly topicId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly parentTaskId?: string
  readonly rootTaskId?: string
  readonly title: string
  readonly motivation: string
  readonly goal: string
  readonly scope: string
  readonly acceptanceCriteria: readonly ProposalAcceptanceCriterionView[]
  readonly expectedOutputs: readonly ProposalExpectedOutputView[]
  readonly plan: readonly ProposalPlanStepView[]
  readonly taskTreeDraft?: readonly ProposalTaskNodeView[]
  readonly constraints?: readonly string[]
  readonly sideEffects?: readonly string[]
  readonly risk: ProposalRiskView
  readonly budget?: ProposalBudgetView
  readonly parentProposalId?: string
  readonly rootProposalId?: string
  readonly mergedFromProposalIds?: readonly string[]
  readonly splitFromProposalId?: string
  readonly supersedesProposalIds?: readonly string[]
  readonly mergedIntoProposalId?: string
  readonly origin: ProposalOriginView
  readonly createdByAgentId?: string
  readonly createdByAgentSessionId?: string
  readonly sourceSessionId?: string
  readonly sourceTurnIds: readonly string[]
  readonly planVersion: number
  readonly planDigest: string
  readonly status: ProposalLifecycleStatusView
  readonly approvalId?: string
  /** Durable WorkTask materialization intent/result for the current approval. */
  readonly workTaskMaterialization?: ProposalWorkTaskMaterializationView
  /** Compact approval state; present when the proposal is submitted or approved. */
  readonly latestApproval?: TaskExecutionApprovalView
  readonly createdAt: number
  readonly updatedAt: number
}

export type ProposalTaskRoleView = 'implements' | 'contributes' | 'supports' | 'tracks'

export interface ProposalTaskLinkView {
  readonly proposalId: string
  readonly taskId: string
  readonly role: ProposalTaskRoleView
  readonly weight?: number
  readonly createdAt: number
}

export type WorkTaskStatusView =
  | 'approved'
  | 'queued'
  | 'running'
  | 'needs_attention'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

export interface WorkTaskView {
  readonly taskId: string
  /** Optional Topic label; Workspace/Team/TaskTree are hard scopes. */
  readonly topicId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly title: string
  readonly status: WorkTaskStatusView
  readonly parentTaskId?: string
  readonly rootTaskId?: string
  readonly createdFromSessionId?: string
  readonly createdFromTurnIds: readonly string[]
  readonly approvedPlanVersion: number
  /** Agent Task currently executing this WorkTask commitment. */
  readonly executionTaskId?: string
  readonly proposalLinks?: readonly ProposalTaskLinkView[]
  readonly resultSummary?: string
  readonly artifactCount?: number
  readonly createdAt: number
  readonly updatedAt: number
}

export type AgentRunStatusView = 'running' | 'succeeded' | 'failed' | 'interrupted' | 'cancelled'

export interface AgentRunView {
  readonly runId: string
  readonly sessionId: string
  readonly turnId?: string
  readonly agentId: string
  readonly agentSessionId?: string
  readonly taskId?: string
  readonly status: AgentRunStatusView
  readonly inputMessageId: string
  readonly outputMessageIds: readonly string[]
  readonly startedAt: number
  readonly endedAt?: number
}

export interface ProposalProgressView {
  readonly proposalId: string
  readonly status: ProposalLifecycleStatusView
  readonly linkedTasks: {
    readonly total: number
    readonly running: number
    readonly succeeded: number
    readonly failed: number
    readonly needsAttention: number
  }
  readonly childProposals: {
    readonly total: number
    readonly active: number
    readonly completed: number
    readonly deferred: number
  }
  readonly acceptance: {
    readonly met: number
    readonly total: number
  }
}

/** A user-facing result list row. Proposals have a separate pending/deferred list. */
export interface WorkTaskResultItemView {
  readonly type: 'work_task'
  readonly task: WorkTaskView
  readonly proposalProgress: readonly ProposalProgressView[]
  readonly primaryProposalTitle?: string
}

export interface ProposalListItemView {
  readonly proposalId: string
  readonly topicId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly title: string
  readonly status: ProposalLifecycleStatusView
  readonly risk: ProposalRiskView
  readonly planVersion: number
  readonly updatedAt: number
  readonly approvalStatus?: TaskExecutionApprovalView['status']
}
