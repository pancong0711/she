/** Task-line mapping between TaskProposal revisions and task_execution approvals. */

import type { ApprovalOption, ApprovalPrincipal, ApprovalRequest } from '@she/approval'
import { approvalSubjectMatches, taskExecutionApprovalSubject } from '@she/approval'
import { computeProposalPlanDigest, type ProposalBudget, type TaskProposal } from '@she/core'

export interface TaskExecutionApprovalPayload {
  readonly proposalId: string
  readonly planVersion: number
  readonly planDigest: string
  readonly goalSummary: string
  readonly scopeSummary: string
  readonly approvedBudget?: ProposalBudget
  readonly workTaskIds?: readonly string[]
}

export interface BuildTaskExecutionApprovalInput {
  readonly proposal: TaskProposal
  readonly approvalId: string
  readonly requestedBy: ApprovalPrincipal
  readonly requestedAt: number
  readonly expiresAt?: number
  readonly summary?: string
  readonly workTaskIds?: readonly string[]
  /** Routing context; topicId defaults to the proposal topic. */
  readonly taskId?: string
  readonly teamGroupId?: string
  readonly extensions?: Readonly<Record<string, string>>
  /**
   * Fail closed when the stored digest has drifted from the proposal fields.
   * Callers should recompute planDigest before requesting approval.
   */
  readonly verifyPlanDigest?: boolean
}

const DEFAULT_OPTIONS: readonly ApprovalOption[] = [
  { optionId: 'approve', effect: 'approve', scope: 'once', label: '批准执行' },
  { optionId: 'reject', effect: 'reject', scope: 'once', label: '拒绝' },
  { optionId: 'cancel', effect: 'cancel', scope: 'once', label: '取消' },
]

export class TaskExecutionApprovalMappingError extends Error {
  readonly code: 'invalid_request' | 'stale_plan_digest'

  constructor(code: 'invalid_request' | 'stale_plan_digest', message: string) {
    super(message)
    this.name = 'TaskExecutionApprovalMappingError'
    this.code = code
  }
}

function requiredText(value: string, field: string): string {
  const text = value.trim()
  if (text === '') throw new TaskExecutionApprovalMappingError('invalid_request', `${field} must not be empty`)
  return text
}

/**
 * Builds the Approval Kernel request for executing one immutable Proposal
 * revision. It does not resolve the approval and does not create WorkTasks.
 */
export function buildTaskExecutionApprovalRequest(
  input: BuildTaskExecutionApprovalInput,
): ApprovalRequest<'task_execution', TaskExecutionApprovalPayload> {
  const approvalId = requiredText(input.approvalId, 'approvalId')
  const proposal = input.proposal
  const currentDigest = computeProposalPlanDigest(proposal)
  if (input.verifyPlanDigest !== false && proposal.planDigest !== currentDigest) {
    throw new TaskExecutionApprovalMappingError(
      'stale_plan_digest',
      `proposal ${proposal.proposalId} planDigest is stale; expected ${currentDigest}`,
    )
  }
  const subject = taskExecutionApprovalSubject({
    proposalId: proposal.proposalId,
    planVersion: proposal.planVersion,
    planDigest: currentDigest,
  })
  const teamGroupId = input.teamGroupId?.trim() || proposal.teamGroupId
  return {
    approvalId,
    kind: 'task_execution',
    subject,
    context: {
      ...(proposal.topicId === undefined ? {} : { topicId: proposal.topicId }),
      ...(input.taskId === undefined || input.taskId.trim() === '' ? {} : { taskId: input.taskId.trim() }),
      ...(teamGroupId === undefined || teamGroupId === '' ? {} : { teamGroupId }),
      ...(input.extensions === undefined ? {} : { extensions: input.extensions }),
    },
    summary: input.summary?.trim() || `Approve TaskProposal plan v${String(proposal.planVersion)}: ${proposal.title}`,
    risk: proposal.risk,
    requestedBy: input.requestedBy,
    requestedAt: input.requestedAt,
    ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
    options: DEFAULT_OPTIONS,
    payload: {
      proposalId: proposal.proposalId,
      planVersion: proposal.planVersion,
      planDigest: currentDigest,
      goalSummary: proposal.goal,
      scopeSummary: proposal.scope,
      ...(proposal.budget === undefined ? {} : { approvedBudget: proposal.budget }),
      ...(input.workTaskIds === undefined ? {} : { workTaskIds: input.workTaskIds }),
    },
  }
}

/** True only while an approval still matches this exact proposal revision. */
export function isTaskExecutionApprovalCurrent(
  proposal: TaskProposal,
  approval: ApprovalRequest<'task_execution', unknown>,
): boolean {
  if (approval.kind !== 'task_execution') return false
  return approvalSubjectMatches(approval.subject, taskExecutionApprovalSubject({
    proposalId: proposal.proposalId,
    planVersion: proposal.planVersion,
    planDigest: computeProposalPlanDigest(proposal),
  }))
}
