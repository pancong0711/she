/** Proposal-side orchestration around the shared Approval Service. */

import type {
  ApprovalPrincipal,
  ApprovalRecord,
  ApprovalService,
  ResolveApprovalInput,
} from '@she/approval'
import {
  computeProposalPlanDigest,
  type Clock,
  type IdGenerator,
  type TaskProposal,
  type TaskProposalRepository,
} from '@she/core'
import {
  buildTaskExecutionApprovalRequest,
  type TaskExecutionApprovalPayload,
} from './task-execution-approval.js'

export interface TaskProposalApprovalServiceOptions {
  readonly approvals: ApprovalService
  readonly proposals: TaskProposalRepository
  readonly clock: Clock
  readonly ids: IdGenerator
  /** Idempotent side effect after a proposal is approved (e.g. WorkTask creation). */
  readonly onApproved?: (input: { readonly proposal: TaskProposal; readonly approval: ApprovalRecord }) => Promise<void>
}

export interface RequestTaskExecutionInput {
  readonly requestedBy: ApprovalPrincipal
  readonly expiresAt?: number
  readonly summary?: string
  readonly workTaskIds?: readonly string[]
  readonly taskId?: string
  readonly teamGroupId?: string
  /** Optional caller-provided id; useful for retries and deterministic tests. */
  readonly approvalId?: string
}

export interface TaskProposalApprovalResult {
  readonly proposal: TaskProposal
  readonly approval: ApprovalRecord
}

export class TaskProposalApprovalError extends Error {
  readonly code: 'invalid_request' | 'not_found' | 'conflict'

  constructor(code: 'invalid_request' | 'not_found' | 'conflict', message: string) {
    super(message)
    this.name = 'TaskProposalApprovalError'
    this.code = code
  }
}

function requireText(value: string, field: string): string {
  const text = value.trim()
  if (text === '') throw new TaskProposalApprovalError('invalid_request', `${field} must not be empty`)
  return text
}

function isRequestableProposalStatus(status: TaskProposal['status']): boolean {
  return status === 'draft' || status === 'proposed' || status === 'deferred'
}

function sameApprovalSubject(
  left: ApprovalRecord['request']['subject'],
  right: ReturnType<typeof buildTaskExecutionApprovalRequest>['subject'],
): boolean {
  return left.kind === right.kind
    && left.id === right.id
    && left.version === right.version
    && left.digest === right.digest
}

/**
 * Creates and resolves task_execution approvals for TaskProposal revisions.
 * Proposal persistence stays owned by this line; approval lifecycle stays owned
 * by the shared Approval Service/Kernel.
 */
export class TaskProposalApprovalService {
  constructor(private readonly options: TaskProposalApprovalServiceOptions) {}

  private async requireProposal(proposalId: string): Promise<TaskProposal> {
    const id = requireText(proposalId, 'proposalId')
    const proposal = await this.options.proposals.get(id)
    if (proposal === undefined) {
      throw new TaskProposalApprovalError('not_found', `proposal not found: ${id}`)
    }
    return proposal
  }

  async requestExecution(proposalId: string, input: RequestTaskExecutionInput): Promise<TaskProposalApprovalResult> {
    const proposal = await this.requireProposal(proposalId)
    if (!isRequestableProposalStatus(proposal.status)) {
      throw new TaskProposalApprovalError('conflict', `proposal ${proposal.proposalId} cannot request execution from status ${proposal.status}`)
    }
    const now = this.options.clock.now()
    const request = buildTaskExecutionApprovalRequest({
      proposal,
      approvalId: input.approvalId?.trim() || this.options.ids.next('approval'),
      requestedBy: input.requestedBy,
      requestedAt: now,
      ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
      ...(input.summary === undefined ? {} : { summary: input.summary }),
      ...(input.workTaskIds === undefined ? {} : { workTaskIds: input.workTaskIds }),
      ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
      ...(input.teamGroupId === undefined ? {} : { teamGroupId: input.teamGroupId }),
    })
    const pending = await this.options.approvals.list({
      kind: 'task_execution',
      status: 'pending',
      topicId: proposal.topicId,
    })
    const existing = pending.find(record => sameApprovalSubject(record.request.subject, request.subject))
    if (existing !== undefined) {
      return { proposal, approval: existing }
    }
    const approval = await this.options.approvals.create(request)
    const next: TaskProposal = {
      ...proposal,
      planDigest: computeProposalPlanDigest(proposal),
      approvalId: approval.request.approvalId,
      status: 'proposed',
      updatedAt: now,
    }
    await this.options.proposals.save(next)
    return { proposal: next, approval }
  }

  async resolveExecution(
    approvalId: string,
    input: Pick<ResolveApprovalInput, 'decision' | 'resolvedBy' | 'optionId' | 'reason'>,
  ): Promise<TaskProposalApprovalResult> {
    const id = requireText(approvalId, 'approvalId')
    const approval = await this.options.approvals.get(id)
    if (approval === undefined) throw new TaskProposalApprovalError('not_found', `approval not found: ${id}`)
    if (approval.request.kind !== 'task_execution') {
      throw new TaskProposalApprovalError('invalid_request', `approval ${id} is not a task_execution approval`)
    }
    const payload = approval.request.payload as TaskExecutionApprovalPayload
    const proposal = await this.requireProposal(payload.proposalId)
    const current = buildTaskExecutionApprovalRequest({
      proposal,
      approvalId: id,
      requestedBy: approval.request.requestedBy,
      requestedAt: approval.request.requestedAt,
      verifyPlanDigest: true,
    })
    const resolved = await this.options.approvals.resolve(id, {
      decision: input.decision,
      resolvedBy: input.resolvedBy,
      ...(input.optionId === undefined ? {} : { optionId: input.optionId }),
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      expectedSubjectVersion: current.subject.version,
      ...(current.subject.digest === undefined ? {} : { expectedSubjectDigest: current.subject.digest }),
    })
    const next: TaskProposal = {
      ...proposal,
      status: resolved.status === 'approved' ? 'approved' : 'rejected',
      approvalId: resolved.request.approvalId,
      updatedAt: this.options.clock.now(),
    }
    await this.options.proposals.save(next)
    if (next.status === 'approved' && this.options.onApproved !== undefined) {
      await this.options.onApproved({ proposal: next, approval: resolved })
    }
    return { proposal: next, approval: resolved }
  }

  async cancelExecution(
    approvalId: string,
    by: ApprovalPrincipal,
    reason?: string,
  ): Promise<TaskProposalApprovalResult> {
    const id = requireText(approvalId, 'approvalId')
    const approval = await this.options.approvals.get(id)
    if (approval === undefined) throw new TaskProposalApprovalError('not_found', `approval not found: ${id}`)
    if (approval.request.kind !== 'task_execution') {
      throw new TaskProposalApprovalError('invalid_request', `approval ${id} is not a task_execution approval`)
    }
    const payload = approval.request.payload as TaskExecutionApprovalPayload
    const proposal = await this.requireProposal(payload.proposalId)
    const cancelled = await this.options.approvals.cancel(id, {
      by,
      ...(reason === undefined ? {} : { reason }),
    })
    const { approvalId: _approvalId, ...withoutPointer } = proposal
    const next: TaskProposal = {
      ...withoutPointer,
      status: 'draft',
      updatedAt: this.options.clock.now(),
    }
    await this.options.proposals.save(next)
    return { proposal: next, approval: cancelled }
  }

  async listPendingForTopic(topicId: string): Promise<readonly ApprovalRecord[]> {
    return await this.options.approvals.list({
      kind: 'task_execution',
      status: 'pending',
      topicId: requireText(topicId, 'topicId'),
    })
  }
}
