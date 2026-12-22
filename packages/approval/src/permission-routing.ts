/** Decide whether a permission approval is auto-resolved, coordinator-owned, or owner-owned. */

import { checkLeaderApprovalGrant, type ApprovalGrant } from './grants.js'
import type { PermissionApprovalPayload } from './qwen.js'
import type { ApprovalRequest, ApprovalRouting } from './types.js'

export interface RoutePermissionApprovalInput {
  readonly request: ApprovalRequest<'permission', PermissionApprovalPayload>
  readonly grants: readonly ApprovalGrant[]
  readonly coordinatorAgentId?: string
  readonly now: number
}

function grantUsageCount(grant: ApprovalGrant): number {
  return Math.max(grant.usedCount ?? 0, grant.usedApprovalIds?.length ?? 0)
}

function owner(reason: string, detail: string): ApprovalRouting {
  return { target: 'owner', reason, detail }
}

function denialPriority(code: string): number {
  switch (code) {
    case 'self_approval': return 1
    case 'different_team': return 2
    case 'not_delegated_by_leader': return 3
    case 'revoked': return 4
    case 'expired': return 5
    case 'use_limit_reached': return 6
    case 'scope_missing': return 7
    case 'risk_not_allowed': return 8
    case 'tool_not_allowed': return 9
    case 'path_not_allowed': return 10
    case 'network_not_allowed': return 11
    default: return 20
  }
}

/**
 * Pure routing decision for one permission approval request.
 *
 * - policy allow/deny is already resolved by PermissionApprovalService and is
 *   represented as `target: 'policy'`;
 * - `ask` requests go to the current Coordinator only when the task was
 *   delegated by that Coordinator and a matching ApprovalGrant covers the
 *   request;
 * - everything else goes directly to Owner with an explainable reason.
 */
export function routePermissionApproval(input: RoutePermissionApprovalInput): ApprovalRouting {
  const { request, now } = input
  const decision = request.policy?.decision
  if (decision === 'allow' || decision === 'deny') {
    return {
      target: 'policy',
      reason: request.policy?.ruleId ?? `policy_${decision}`,
      ...(request.policy?.reason === undefined ? {} : { detail: request.policy.reason }),
    }
  }

  const context = request.context
  const teamGroupId = context?.teamGroupId?.trim() || undefined
  const delegatedByAgentId = context?.delegatedByAgentId?.trim() || undefined
  const requesterAgentId = request.payload.agentId.trim()
  const coordinatorAgentId = input.coordinatorAgentId?.trim() || undefined

  if (teamGroupId === undefined) {
    return owner('owner_required', 'Permission request is not scoped to a TeamGroup; Owner approval is required.')
  }
  if (delegatedByAgentId === undefined) {
    return owner('not_coordinator_delegated', 'Task was not delegated by a Team Coordinator; Owner approval is required.')
  }
  if (coordinatorAgentId === undefined) {
    return owner('coordinator_unavailable', 'Team has no active Coordinator; Owner approval is required.')
  }
  if (delegatedByAgentId !== coordinatorAgentId) {
    return owner(
      'not_delegated_by_current_coordinator',
      `Task was delegated by ${delegatedByAgentId}, but the current Coordinator is ${coordinatorAgentId}; Owner approval is required.`,
    )
  }
  if (requesterAgentId === coordinatorAgentId) {
    return owner('self_approval', 'Coordinator cannot approve its own permission request; Owner approval is required.')
  }

  const candidates = input.grants.filter(grant =>
    grant.granteeAgentId === coordinatorAgentId
    && grant.teamGroupId === teamGroupId)
  if (candidates.length === 0) {
    return owner(
      'no_approval_grant',
      `Coordinator ${coordinatorAgentId} has no ApprovalGrant for Team ${teamGroupId}; approve directly as Owner or configure a grant in Authorizations.`,
    )
  }

  const denials: Array<{ readonly code: string; readonly reason: string; readonly grantId: string }> = []
  for (const grant of candidates) {
    const check = checkLeaderApprovalGrant({
      request,
      grant,
      leaderAgentId: coordinatorAgentId,
      requesterAgentId,
      sameTeam: true,
      delegatedByLeader: true,
      usedCount: grantUsageCount(grant),
      now,
    })
    if (check.allowed) {
      return {
        target: 'coordinator',
        reason: 'approval_grant_matched',
        coordinatorAgentId,
        grantId: grant.grantId,
        detail: `ApprovalGrant ${grant.grantId} covers this request (maxRisk=${grant.scope.maxRisk}).`,
      }
    }
    denials.push({ code: check.code, reason: check.reason, grantId: grant.grantId })
  }

  denials.sort((left, right) => denialPriority(left.code) - denialPriority(right.code))
  const best = denials[0]
  return owner(
    best?.code ?? 'grant_denied',
    best === undefined
      ? 'No ApprovalGrant covers this permission request; Owner approval is required.'
      : `${best.reason} (grant ${best.grantId}; request risk=${request.risk}). Approve directly as Owner or update the Coordinator ApprovalGrant.`,
  )
}
