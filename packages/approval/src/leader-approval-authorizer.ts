/** Server-side authorization for public approval decisions. */

import type { ApprovalGrantRepository } from './approval-grant-store.js'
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
  constructor(private readonly options: ApprovalDecisionAuthorizerOptions) {}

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
   * Charge a successful leader decision exactly once. Called after the approval
   * kernel has committed its resolution, so retries do not consume extra uses.
   */
  async consumeGrantUse(grant: ApprovalGrant, approvalId: string): Promise<ApprovalGrant> {
    const usedApprovalIds = grant.usedApprovalIds ?? []
    if (usedApprovalIds.includes(approvalId)) return grant
    const next: ApprovalGrant = {
      ...grant,
      usedCount: grantUsageCount(grant) + 1,
      usedApprovalIds: [...usedApprovalIds, approvalId],
    }
    await this.options.grants.save(next)
    return next
  }
}
