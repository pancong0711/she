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

export interface TaskExecutionAutoApprovalDecision {
  readonly allowed: boolean
  readonly reason?: string
  readonly grantId?: string
  /** Idempotently reserve the grant before the approval is persisted. */
  readonly consume?: () => Promise<void>
  /** Release the reservation if approval persistence fails. */
  readonly release?: () => Promise<void>
}

export interface TaskProposalApprovalServiceOptions {
  readonly approvals: ApprovalService
  readonly proposals: TaskProposalRepository
  readonly clock: Clock
  readonly ids: IdGenerator
  /** Idempotent side effect after a proposal is approved (e.g. WorkTask creation). */
  readonly onApproved?: (input: { readonly proposal: TaskProposal; readonly approval: ApprovalRecord }) => Promise<void>
  /** Optional TaskExecutionGrant-backed auto approval for leader requests. */
  readonly autoApprove?: (input: {
    readonly proposal: TaskProposal
    readonly requestedBy: ApprovalPrincipal
    readonly workTaskIds?: readonly string[]
  }) => Promise<TaskExecutionAutoApprovalDecision>
}

export interface RequestTaskExecutionInput {
  readonly requestedBy: ApprovalPrincipal
  readonly expiresAt?: number
  readonly summary?: string
  readonly workTaskIds?: readonly string[]
  readonly taskId?: string
  readonly teamGroupId?: string
  readonly extensions?: Readonly<Record<string, string>>
  /** Optional caller-provided id; useful for retries and deterministic tests. */
  readonly approvalId?: string
}

export interface TaskProposalApprovalResult {
  readonly proposal: TaskProposal
  readonly approval: ApprovalRecord
}

export class TaskProposalApprovalError extends Error {
  readonly code: 'invalid_request' | 'not_found' | 'conflict' | 'materialization_failed'

  constructor(code: 'invalid_request' | 'not_found' | 'conflict' | 'materialization_failed', message: string) {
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

function approvalWorkTaskIds(approval: ApprovalRecord): readonly string[] {
  const payload = approval.request.payload as Partial<TaskExecutionApprovalPayload>
  return [...new Set((payload.workTaskIds ?? []).map(value => value.trim()).filter(value => value !== ''))]
}

function withoutMaterialization(proposal: TaskProposal): TaskProposal {
  const { workTaskMaterialization: _materialization, ...without } = proposal
  return without
}

function materializationFailureMessage(cause: unknown): string {
  return (cause instanceof Error ? cause.message : String(cause)).slice(0, 1_000)
}

/**
 * Creates and resolves task_execution approvals for TaskProposal revisions.
 * Proposal persistence stays owned by this line; approval lifecycle stays owned
 * by the shared Approval Service/Kernel.
 */
export class TaskProposalApprovalService {
  private readonly requestLocks = new Map<string, Promise<void>>()

  constructor(private readonly options: TaskProposalApprovalServiceOptions) {}

  /**
   * Serialize requestExecution per proposal so concurrent requests observe
   * the pending approval created by the first caller instead of creating
   * duplicate approvals.
   */
  private async withProposalLock<T>(proposalId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.requestLocks.get(proposalId) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>(resolve => { release = resolve })
    const tail = previous.then(() => current)
    this.requestLocks.set(proposalId, tail)
    await previous
    try {
      return await fn()
    } finally {
      release()
      if (this.requestLocks.get(proposalId) === tail) this.requestLocks.delete(proposalId)
    }
  }

  private async requireProposal(proposalId: string): Promise<TaskProposal> {
    const id = requireText(proposalId, 'proposalId')
    const proposal = await this.options.proposals.get(id)
    if (proposal === undefined) {
      throw new TaskProposalApprovalError('not_found', `proposal not found: ${id}`)
    }
    return proposal
  }

  async requestExecution(proposalId: string, input: RequestTaskExecutionInput): Promise<TaskProposalApprovalResult> {
    const id = requireText(proposalId, 'proposalId')
    return await this.withProposalLock(id, async () => await this.requestExecutionLocked(id, input))
  }

  private async requestExecutionLocked(proposalId: string, input: RequestTaskExecutionInput): Promise<TaskProposalApprovalResult> {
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
      ...(input.extensions === undefined ? {} : { extensions: input.extensions }),
    })
    const pending = await this.options.approvals.list({
      kind: 'task_execution',
      status: 'pending',
      ...(proposal.topicId === undefined ? {} : { topicId: proposal.topicId }),
    })
    const existing = pending.find(record => sameApprovalSubject(record.request.subject, request.subject))
    if (existing !== undefined) {
      return { proposal, approval: existing }
    }
    let approval: ApprovalRecord
    try {
      approval = await this.options.approvals.create(request)
    } catch (error) {
      // A concurrent process may have inserted the same pending subject. Use
      // the durable pending approval instead of surfacing a retryable conflict.
      if ((error as { readonly code?: unknown }).code !== 'conflict') throw error
      const concurrent = (await this.options.approvals.list({
        kind: 'task_execution',
        status: 'pending',
        ...(proposal.topicId === undefined ? {} : { topicId: proposal.topicId }),
      })).find(record => sameApprovalSubject(record.request.subject, request.subject))
      if (concurrent === undefined) throw error
      return { proposal, approval: concurrent }
    }
    const next: TaskProposal = {
      ...withoutMaterialization(proposal),
      planDigest: computeProposalPlanDigest(proposal),
      approvalId: approval.request.approvalId,
      status: 'proposed',
      updatedAt: now,
    }
    await this.options.proposals.save(next)
    if (input.requestedBy.kind === 'leader' && this.options.autoApprove !== undefined) {
      const decision = await this.options.autoApprove({
        proposal: next,
        requestedBy: input.requestedBy,
        ...(input.workTaskIds === undefined ? {} : { workTaskIds: input.workTaskIds }),
      })
      if (decision.allowed) {
        // Reserve the grant use atomically before committing approval state,
        // and release it if persistence fails.
        await decision.consume?.()
        try {
          return await this.resolveExecution(approval.request.approvalId, {
            decision: 'approve',
            resolvedBy: input.requestedBy,
            reason: decision.grantId === undefined
              ? decision.reason ?? 'auto-approved by TaskExecutionGrant'
              : `auto-approved by TaskExecutionGrant ${decision.grantId}`,
          })
        } catch (error) {
          // Release only when the approval itself did not commit. A
          // materialization failure happens after approval persistence and
          // must keep the grant use charged.
          const latest = await this.options.approvals.get(approval.request.approvalId).catch(() => undefined)
          if (latest === undefined || latest.status === 'pending') {
            await decision.release?.().catch(() => undefined)
          }
          throw error
        }
      }
    }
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
      ...withoutMaterialization(proposal),
      status: resolved.status === 'approved' ? 'approved' : 'rejected',
      approvalId: resolved.request.approvalId,
      updatedAt: this.options.clock.now(),
    }
    const workTaskIds = approvalWorkTaskIds(resolved)
    if (next.status === 'approved' && this.options.onApproved !== undefined && workTaskIds.length > 0) {
      const materialized = await this.runMaterialization(next, resolved, workTaskIds)
      return { proposal: materialized, approval: resolved }
    }
    await this.options.proposals.save(next)
    return { proposal: next, approval: resolved }
  }

  /**
   * Retry the approved proposal's durable WorkTask materialization intent.
   * WorkTask creation is idempotent, so repeated attempts are safe.
   */
  async retryMaterialization(proposalId: string): Promise<TaskProposalApprovalResult> {
    const proposal = await this.requireProposal(proposalId)
    if (proposal.status !== 'approved') {
      throw new TaskProposalApprovalError('conflict', `proposal ${proposal.proposalId} is not approved: ${proposal.status}`)
    }
    const approvalId = proposal.approvalId ?? proposal.workTaskMaterialization?.approvalId
    if (approvalId === undefined) {
      throw new TaskProposalApprovalError('conflict', `proposal ${proposal.proposalId} has no task_execution approval to materialize`)
    }
    const approval = await this.options.approvals.get(approvalId)
    if (approval === undefined) throw new TaskProposalApprovalError('not_found', `approval not found: ${approvalId}`)
    if (approval.request.kind !== 'task_execution') {
      throw new TaskProposalApprovalError('invalid_request', `approval ${approvalId} is not a task_execution approval`)
    }
    if (approval.status !== 'approved') {
      throw new TaskProposalApprovalError('conflict', `approval ${approvalId} is not approved: ${approval.status}`)
    }
    if (this.options.onApproved === undefined) {
      throw new TaskProposalApprovalError('conflict', 'work task materialization is not configured')
    }
    const current = buildTaskExecutionApprovalRequest({
      proposal,
      approvalId,
      requestedBy: approval.request.requestedBy,
      requestedAt: approval.request.requestedAt,
      verifyPlanDigest: true,
    })
    if (!sameApprovalSubject(approval.request.subject, current.subject)) {
      throw new TaskProposalApprovalError('conflict', `proposal ${proposal.proposalId} changed after approval`)
    }
    const workTaskIds = approvalWorkTaskIds(approval)
    if (workTaskIds.length === 0) {
      throw new TaskProposalApprovalError('invalid_request', `approval ${approvalId} has no WorkTask ids to materialize`)
    }
    const materialized = await this.runMaterialization(proposal, approval, workTaskIds)
    return { proposal: materialized, approval }
  }

  private async runMaterialization(
    proposal: TaskProposal,
    approval: ApprovalRecord,
    workTaskIds: readonly string[],
  ): Promise<TaskProposal> {
    const onApproved = this.options.onApproved
    if (onApproved === undefined) {
      throw new TaskProposalApprovalError('conflict', 'work task materialization is not configured')
    }
    const previousAttempts = proposal.workTaskMaterialization?.approvalId === approval.request.approvalId
      ? proposal.workTaskMaterialization.attempts
      : 0
    const requestedAt = this.options.clock.now()
    const pending: TaskProposal = {
      ...proposal,
      updatedAt: requestedAt,
      workTaskMaterialization: {
        approvalId: approval.request.approvalId,
        workTaskIds,
        status: 'pending',
        attempts: previousAttempts + 1,
        updatedAt: requestedAt,
      },
    }
    // Persist the intent before touching WorkTask storage. A crash or write
    // failure now leaves enough information for retryMaterialization().
    await this.options.proposals.save(pending)
    try {
      await onApproved({ proposal: pending, approval })
      const completedAt = this.options.clock.now()
      const completed: TaskProposal = {
        ...pending,
        updatedAt: completedAt,
        workTaskMaterialization: {
          approvalId: approval.request.approvalId,
          workTaskIds,
          status: 'succeeded',
          attempts: pending.workTaskMaterialization?.attempts ?? previousAttempts + 1,
          updatedAt: completedAt,
        },
      }
      await this.options.proposals.save(completed)
      return completed
    } catch (cause) {
      const failedAt = this.options.clock.now()
      const message = materializationFailureMessage(cause)
      const failed: TaskProposal = {
        ...pending,
        updatedAt: failedAt,
        workTaskMaterialization: {
          approvalId: approval.request.approvalId,
          workTaskIds,
          status: 'failed',
          attempts: pending.workTaskMaterialization?.attempts ?? previousAttempts + 1,
          updatedAt: failedAt,
          lastError: message,
        },
      }
      await this.options.proposals.save(failed)
      throw new TaskProposalApprovalError(
        'materialization_failed',
        `approval ${approval.request.approvalId} was approved but WorkTask materialization failed: ${message}`,
      )
    }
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
    const { approvalId: _approvalId, workTaskMaterialization: _materialization, ...withoutPointer } = proposal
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
