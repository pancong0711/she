/** Server-side authorization for public approval decisions. */

import type { ApprovalGrantRepository } from './approval-grant-store.js'
import { ApprovalError } from './errors.js'
import {
  checkLeaderApprovalGrant,
  type ApprovalGrant,
  type ApprovalGrantDenialCode,
} from './grants.js'
import type { PermissionApprovalPayload } from './qwen.js'
import type { ApprovalPrincipal, ApprovalRecord, ApprovalRequest } from './types.js'

export type ApprovalAuthorizationDenialCode =
  | ApprovalGrantDenialCode
  | 'grant_not_found'
  | 'task_execution_requires_user'
  | 'system_cannot_decide'
  | 'unsupported_actor'

export type ApprovalDecisionAuthority =
  | { readonly allowed: true; readonly grant?: ApprovalGrant }
  | { readonly allowed: false; readonly code: ApprovalAuthorizationDenialCode; readonly reason: string }

export interface ApprovalDecisionAuthorizerOptions {
  readonly grants: ApprovalGrantRepository
  readonly clock: { now(): number }
}

export interface AuthorizeApprovalDecisionInput {
  readonly record: ApprovalRecord
  readonly actor: ApprovalPrincipal
  readonly action: 'resolve' | 'cancel'
}

function grantUsageCount(grant: ApprovalGrant): number {
  return Math.max(grant.usedCount ?? 0, grant.usedApprovalIds?.length ?? 0)
}

/**
 * Public approval actions authorize explicit user principals directly. Leaders
 * are not trusted by role alone: they may only decide permission approvals that
 * are covered by a valid, unrevoked ApprovalGrant and a task delegated by that
 * exact leader. Task-execution decisions remain user-owned.
 */
export class ApprovalDecisionAuthorizer {
  private grantMutationTail: Promise<void> = Promise.resolve()

  constructor(private readonly options: ApprovalDecisionAuthorizerOptions) {}

  /**
   * Serialize grant usage mutations. A caller authorizes immediately before
   * charging, and consumeGrantUse re-reads the durable grant while holding this
   * mutex so two concurrent decisions cannot both spend the last maxUses slot.
   */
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

  async authorize(input: AuthorizeApprovalDecisionInput): Promise<ApprovalDecisionAuthority> {
    const { record, actor } = input
    if (actor.kind === 'user') return { allowed: true }
    if (actor.kind === 'system' || actor.kind === 'policy') {
      return { allowed: false, code: 'system_cannot_decide', reason: 'system/policy actors cannot use the public decision API' }
    }
    if (record.request.kind !== 'permission') {
      return {
        allowed: false,
        code: 'task_execution_requires_user',
        reason: 'task_execution approvals require a user principal; TaskExecutionGrant support is separate',
      }
    }
    const grant = await this.options.grants.get(actor.grantId)
    if (grant === undefined) {
      return { allowed: false, code: 'grant_not_found', reason: `ApprovalGrant not found: ${actor.grantId}` }
    }
    const payload = record.request.payload as PermissionApprovalPayload
    const request = record.request as ApprovalRequest<'permission', PermissionApprovalPayload>
    const context = request.context
    const check = checkLeaderApprovalGrant({
      request,
      grant,
      leaderAgentId: actor.id,
      requesterAgentId: payload.agentId,
      sameTeam: context?.teamGroupId !== undefined && context.teamGroupId === grant.teamGroupId,
      delegatedByLeader: context?.delegatedByAgentId !== undefined && context.delegatedByAgentId === actor.id,
      usedCount: grantUsageCount(grant),
      now: this.options.clock.now(),
    })
    return check.allowed
      ? { allowed: true, grant }
      : { allowed: false, code: check.code, reason: check.reason }
  }

  /**
   * Reserve one grant use exactly once. The latest durable grant is re-read
   * under an in-process mutex, so concurrent decisions cannot race past
   * maxUses. Callers must release the reservation if approval resolution fails
   * before committing.
   */
  async consumeGrantUse(grant: ApprovalGrant, approvalId: string): Promise<ApprovalGrant> {
    return await this.withGrantMutation(async () => {
      const current = await this.options.grants.get(grant.grantId)
      if (current === undefined) {
        throw new ApprovalError('not_found', `ApprovalGrant not found: ${grant.grantId}`)
      }
      const usedApprovalIds = current.usedApprovalIds ?? []
      if (usedApprovalIds.includes(approvalId)) return current
      if (current.revokedAt !== undefined) {
        throw new ApprovalError('forbidden', `ApprovalGrant is revoked: ${current.grantId}`)
      }
      if (current.expiresAt <= this.options.clock.now()) {
        throw new ApprovalError('expired', `ApprovalGrant expired: ${current.grantId}`)
      }
      if (current.maxUses !== undefined && grantUsageCount(current) >= current.maxUses) {
        throw new ApprovalError('forbidden', `ApprovalGrant use limit reached: ${current.grantId}`)
      }
      const next: ApprovalGrant = {
        ...current,
        usedCount: grantUsageCount(current) + 1,
        usedApprovalIds: [...usedApprovalIds, approvalId],
      }
      await this.options.grants.save(next)
      return next
    })
  }

  /**
   * Undo a reservation that was charged before a failed approval resolution.
   * The approval id makes this idempotent and avoids releasing an unrelated use.
   */
  async releaseGrantUse(grantId: string, approvalId: string): Promise<ApprovalGrant | undefined> {
    return await this.withGrantMutation(async () => {
      const current = await this.options.grants.get(grantId)
      if (current === undefined) return undefined
      const usedApprovalIds = current.usedApprovalIds ?? []
      if (!usedApprovalIds.includes(approvalId)) return current
      const next: ApprovalGrant = {
        ...current,
        usedCount: Math.max(0, grantUsageCount(current) - 1),
        usedApprovalIds: usedApprovalIds.filter(id => id !== approvalId),
      }
      await this.options.grants.save(next)
      return next
    })
  }
}
