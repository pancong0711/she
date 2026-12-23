/** HTTP/CLI API contracts for TaskProposal design and execution approval. */

import type { AnyApprovalView } from './approval.js'
import type { SubmitTaskResponse } from './management.js'
import type {
  ProposalAcceptanceCriterionView,
  ProposalBudgetView,
  ProposalExpectedOutputView,
  ProposalPlanStepView,
  ProposalRiskView,
  ProposalTaskLinkView,
  ProposalTaskNodeView,
  ProposalTaskRoleView,
  TaskProposalView,
  WorkTaskView,
} from './work.js'

export interface CreateTaskProposalRequest {
  /** Optional Topic label. Omit when creating by Workspace/Team/TaskTree scope. */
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
  readonly createdByAgentId?: string
  readonly createdByAgentSessionId?: string
  readonly sourceSessionId?: string
  readonly sourceTurnIds?: readonly string[]
}

export interface RequestTaskExecutionApprovalRequest {
  readonly expiresAt?: number
  readonly summary?: string
  readonly workTaskIds?: readonly string[]
  readonly taskId?: string
  readonly teamGroupId?: string
  /** Connector/channel routing hints preserved in approval context. */
  readonly extensions?: Readonly<Record<string, string>>
}

export interface TaskProposalApprovalResultView {
  readonly proposal: TaskProposalView
  readonly approval: AnyApprovalView
}

export interface ResolveApprovalApiRequest {
  readonly decision: 'approve' | 'reject'
  readonly optionId?: string
  readonly reason?: string
}

export interface CancelApprovalApiRequest {
  readonly reason?: string
}

export interface ApprovalListQuery {
  readonly kind?: 'task_execution' | 'permission'
  readonly status?: 'pending' | 'approved' | 'denied' | 'expired' | 'cancelled' | 'reply_failed'
  readonly taskId?: string
  readonly topicId?: string
  readonly teamGroupId?: string
}


export interface CreateWorkTasksFromProposalRequest {
  readonly workTaskIds?: readonly string[]
  readonly title?: string
  readonly role?: ProposalTaskRoleView
}

export interface WorkTaskMaterializationView {
  readonly tasks: readonly WorkTaskView[]
  readonly links: readonly ProposalTaskLinkView[]
}

export interface ExecuteWorkTaskRequest {
  readonly request?: string
  readonly agentId?: string
  readonly sessionMode?: 'new' | 'reuse' | 'resume'
  readonly idempotencyKey?: string
}

export interface ExecuteWorkTaskResponse {
  readonly task: WorkTaskView
  readonly execution: SubmitTaskResponse
}
