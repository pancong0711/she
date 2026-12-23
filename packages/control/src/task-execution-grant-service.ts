/** Lifecycle management for TaskExecutionGrants. */

import type {
  TaskExecutionGrant,
  TaskExecutionGrantRepository,
  TaskProposalRepository,
} from '@she/core'
import type { ApprovalPrincipal } from '@she/approval'
import {
  checkTaskExecutionGrant,
  type TaskExecutionGrantCheck,
} from './task-execution-grant-authorizer.js'

export interface TaskExecutionGrantAuditInput {
  readonly type: 'created' | 'revoked'
  readonly grant: TaskExecutionGrant
  readonly at: number
}

export interface TaskExecutionGrantServiceOptions {
  readonly grants: TaskExecutionGrantRepository
  readonly proposals: TaskProposalRepository
  readonly clock: { now(): number }
  readonly ids: { next(prefix: string): string }
  readonly onAudit?: (input: TaskExecutionGrantAuditInput) => Promise<void> | void
  /** Optional host-level entity/membership validation before persistence. */
  readonly validateGrant?: (input: CreateTaskExecutionGrantInput) => Promise<void> | void
  /** Optional dual-write resolver for additive TaskExecutionGrant.workspaceId. */
  readonly resolveWorkspaceId?: (topicId: string) => Promise<string | undefined> | string | undefined
  /** Resolve the reserved unfiled Topic while topic_id remains NOT NULL. */
  readonly ensureUnfiledTopicId?: () => Promise<string | undefined> | string | undefined
}

export interface CreateTaskExecutionGrantInput {
  readonly granteeAgentId: string
  /** Optional legacy Topic label; omit when scoping by Workspace/Team/TaskTree. */
  readonly topicId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly rootTaskId?: string
  readonly allowedRisk: 'low' | 'medium'
  readonly maxBudget?: number
  readonly maxChildTasks?: number
  readonly maxDelegationDepth?: number
  readonly maxUses?: number
  readonly expiresAt: number
}

export interface ListTaskExecutionGrantsInput {
  readonly topicId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly rootTaskId?: string
  readonly granteeAgentId?: string
  readonly includeRevoked?: boolean
}

export interface AutoApproveProposalInput {
  readonly proposalId: string
  readonly leader: ApprovalPrincipal
  readonly requestedWorkTaskIds?: readonly string[]
}

export type AutoApproveProposalResult =
  | { readonly allowed: true; readonly grant: TaskExecutionGrant; readonly check: TaskExecutionGrantCheck }
  | { readonly allowed: false; readonly reason: string; readonly code?: string }

function requiredText(value: string | undefined, field: string): string {
  const text = value?.trim() ?? ''
  if (text === '') throw Object.assign(new Error(`${field} must not be empty`), { code: 'invalid_request' })
  return text
}

function optionalPositiveInteger(value: number | undefined, field: string): number | undefined {
  if (value === undefined) return undefined
  if (!Number.isSafeInteger(value) || value < 1) {
    throw Object.assign(new Error(`${field} must be a positive integer when provided`), { code: 'invalid_request' })
  }
  return value
}

export class TaskExecutionGrantService {
  private grantMutationTail: Promise<void> = Promise.resolve()

  constructor(private readonly options: TaskExecutionGrantServiceOptions) {}

  /** Serialize read-modify-write grant consumption inside this process. */
  private async withGrantMutation<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.grantMutationTail
    let release!: () => void
    this.grantMutationTail = new Promise(resolve => { release = resolve })
    await previous
    try {
      return await fn()
    } finally {
      release()
    }
  }

  async list(input: ListTaskExecutionGrantsInput = {}): Promise<readonly TaskExecutionGrant[]> {
    const topicId = input.topicId?.trim()
    const workspaceId = input.workspaceId?.trim()
    const teamGroupId = input.teamGroupId?.trim()
    const rootTaskId = input.rootTaskId?.trim()
    const granteeAgentId = input.granteeAgentId?.trim()
    return (await this.options.grants.listAll())
      .filter(grant => topicId === undefined || topicId === '' || grant.topicId === topicId)
      .filter(grant => workspaceId === undefined || workspaceId === '' || grant.workspaceId === workspaceId)
      .filter(grant => teamGroupId === undefined || teamGroupId === '' || grant.teamGroupId === teamGroupId)
      .filter(grant => rootTaskId === undefined || rootTaskId === '' || grant.rootTaskId === rootTaskId)
      .filter(grant => granteeAgentId === undefined || granteeAgentId === '' || grant.granteeAgentId === granteeAgentId)
      .filter(grant => input.includeRevoked === true || grant.revokedAt === undefined)
      .sort((left, right) =>
        (right.createdAt ?? 0) - (left.createdAt ?? 0)
        || left.grantId.localeCompare(right.grantId))
  }

  async create(input: CreateTaskExecutionGrantInput, principal: ApprovalPrincipal): Promise<TaskExecutionGrant> {
    if (principal.kind !== 'user') {
      throw Object.assign(new Error('only a user principal may create a TaskExecutionGrant'), { code: 'forbidden' })
    }
    const now = this.options.clock.now()
    if (!Number.isSafeInteger(input.expiresAt) || input.expiresAt <= now) {
      throw Object.assign(new Error('expiresAt must be a future unix epoch millisecond value'), { code: 'invalid_request' })
    }
    if (input.allowedRisk !== 'low' && input.allowedRisk !== 'medium') {
      throw Object.assign(new Error('allowedRisk must be low or medium'), { code: 'invalid_request' })
    }
    const explicitTopicId = input.topicId?.trim() || undefined
    const explicitWorkspaceId = input.workspaceId?.trim() || undefined
    const teamGroupId = input.teamGroupId?.trim() || undefined
    const rootTaskId = input.rootTaskId?.trim() || undefined
    if (explicitTopicId === undefined && explicitWorkspaceId === undefined
      && teamGroupId === undefined && rootTaskId === undefined) {
      throw Object.assign(new Error('topicId, workspaceId, teamGroupId or rootTaskId is required'), { code: 'invalid_request' })
    }
    // topic_id is still NOT NULL in the Expand phase; use the hidden unfiled
    // placeholder when the grant is scoped only by Workspace/Team/TaskTree.
    const topicId = explicitTopicId ?? await this.options.ensureUnfiledTopicId?.()
    if (topicId === undefined || topicId === '') {
      throw Object.assign(new Error('topicId is required until the unfiled Topic is available'), { code: 'invalid_request' })
    }
    const workspaceId = explicitWorkspaceId ?? await this.options.resolveWorkspaceId?.(topicId)
    const resolvedInput: CreateTaskExecutionGrantInput = {
      ...input,
      topicId,
      ...(workspaceId === undefined ? {} : { workspaceId }),
      ...(teamGroupId === undefined ? {} : { teamGroupId }),
      ...(rootTaskId === undefined ? {} : { rootTaskId }),
    }
    await this.options.validateGrant?.(resolvedInput)
    const grant: TaskExecutionGrant = {
      grantId: this.options.ids.next('task-execution-grant'),
      granteeAgentId: requiredText(input.granteeAgentId, 'granteeAgentId'),
      topicId,
      ...(workspaceId === undefined || workspaceId === '' ? {} : { workspaceId }),
      ...(teamGroupId === undefined ? {} : { teamGroupId }),
      ...(rootTaskId === undefined ? {} : { rootTaskId }),
      allowedRisk: input.allowedRisk,
      ...(input.maxBudget === undefined ? {} : { maxBudget: optionalPositiveInteger(input.maxBudget, 'maxBudget')! }),
      ...(input.maxChildTasks === undefined ? {} : { maxChildTasks: optionalPositiveInteger(input.maxChildTasks, 'maxChildTasks')! }),
      ...(input.maxDelegationDepth === undefined ? {} : { maxDelegationDepth: optionalPositiveInteger(input.maxDelegationDepth, 'maxDelegationDepth')! }),
      ...(input.maxUses === undefined ? {} : { maxUses: optionalPositiveInteger(input.maxUses, 'maxUses')! }),
      usedCount: 0,
      expiresAt: input.expiresAt,
      createdBy: principal.id,
      createdAt: now,
    }
    await this.options.grants.save(grant)
    await this.options.onAudit?.({ type: 'created', grant, at: now })
    return grant
  }

  async revoke(
    grantId: string,
    principal: ApprovalPrincipal,
    reason?: string,
  ): Promise<TaskExecutionGrant> {
    if (principal.kind !== 'user') {
      throw Object.assign(new Error('only a user principal may revoke a TaskExecutionGrant'), { code: 'forbidden' })
    }
    const id = requiredText(grantId, 'grantId')
    const current = await this.options.grants.get(id)
    if (current === undefined) throw Object.assign(new Error(`TaskExecutionGrant not found: ${id}`), { code: 'not_found' })
    if (current.revokedAt !== undefined) return current
    const now = this.options.clock.now()
    const next: TaskExecutionGrant = {
      ...current,
      revokedAt: now,
      revokedBy: principal.id,
      ...(reason?.trim() === undefined || reason.trim() === '' ? {} : { revokeReason: reason.trim().slice(0, 1_000) }),
    }
    await this.options.grants.save(next)
    await this.options.onAudit?.({ type: 'revoked', grant: next, at: now })
    return next
  }

  async authorizeProposal(input: AutoApproveProposalInput): Promise<AutoApproveProposalResult> {
    if (input.leader.kind !== 'leader') {
      return { allowed: false, code: 'forbidden', reason: 'auto approval requires a leader principal with a TaskExecutionGrant' }
    }
    const proposal = await this.options.proposals.get(requiredText(input.proposalId, 'proposalId'))
    if (proposal === undefined) {
      return { allowed: false, code: 'not_found', reason: `proposal not found: ${input.proposalId}` }
    }
    const grants = (await this.options.grants.listAll())
      .filter(grant => grant.granteeAgentId === input.leader.id)
    let lastReason = 'no active TaskExecutionGrant for this leader in scope'
    for (const grant of grants) {
      const check = checkTaskExecutionGrant({
        proposal,
        grant,
        leaderAgentId: input.leader.id,
        ...(input.requestedWorkTaskIds === undefined ? {} : { requestedWorkTaskIds: input.requestedWorkTaskIds }),
        now: this.options.clock.now(),
      })
      if (check.allowed) return { allowed: true, grant, check }
      lastReason = `${check.code}: ${check.reason}`
    }
    return { allowed: false, code: 'grant_denied', reason: lastReason }
  }

  /**
   * Charge one successful auto-approval idempotently per proposal revision.
   *
   * The durable grant is re-read under a process mutex before incrementing so
   * concurrent auto-approvals cannot both spend the final maxUses slot from a
   * stale caller snapshot.
   */
  async consume(grant: TaskExecutionGrant, proposalId: string): Promise<TaskExecutionGrant> {
    const id = requiredText(proposalId, 'proposalId')
    return await this.withGrantMutation(async () => {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const current = await this.options.grants.get(grant.grantId) ?? grant
        if (current.revokedAt !== undefined) {
          throw Object.assign(new Error('TaskExecutionGrant has been revoked'), { code: 'conflict' })
        }
        if (current.expiresAt <= this.options.clock.now()) {
          throw Object.assign(new Error('TaskExecutionGrant has expired'), { code: 'conflict' })
        }
        const used = current.usedProposalIds ?? []
        if (used.includes(id)) return current
        const usedCount = Math.max(current.usedCount ?? 0, used.length)
        if (current.maxUses !== undefined && usedCount >= current.maxUses) {
          throw Object.assign(new Error('TaskExecutionGrant use limit reached'), { code: 'conflict' })
        }
        const next: TaskExecutionGrant = {
          ...current,
          usedCount: usedCount + 1,
          usedProposalIds: [...used, id],
        }
        if (this.options.grants.compareAndSave !== undefined) {
          if (await this.options.grants.compareAndSave(current, next)) return next
          continue
        }
        await this.options.grants.save(next)
        return next
      }
      throw Object.assign(new Error('TaskExecutionGrant changed concurrently; retry'), { code: 'conflict' })
    })
  }

  /** Undo a consumption reservation when approval persistence failed. */
  async releaseConsumption(grantId: string, proposalId: string): Promise<TaskExecutionGrant | undefined> {
    const id = requiredText(proposalId, 'proposalId')
    return await this.withGrantMutation(async () => {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const current = await this.options.grants.get(grantId)
        if (current === undefined) return undefined
        const used = current.usedProposalIds ?? []
        if (!used.includes(id)) return current
        const next: TaskExecutionGrant = {
          ...current,
          usedCount: Math.max(0, Math.max(current.usedCount ?? 0, used.length) - 1),
          usedProposalIds: used.filter(item => item !== id),
        }
        if (this.options.grants.compareAndSave !== undefined) {
          if (await this.options.grants.compareAndSave(current, next)) return next
          continue
        }
        await this.options.grants.save(next)
        return next
      }
      return undefined
    })
  }
}
