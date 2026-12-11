/** Pure scope checks for TaskExecutionGrant auto-approval. */

import type { TaskExecutionGrant, TaskProposal } from '@she/core'

export type TaskExecutionGrantDenialCode =
  | 'grantee_mismatch'
  | 'different_topic'
  | 'revoked'
  | 'expired'
  | 'use_limit_reached'
  | 'risk_not_allowed'
  | 'budget_not_allowed'
  | 'child_task_limit'
  | 'delegation_depth_limit'

export type TaskExecutionGrantCheck =
  | { readonly allowed: true; readonly grantId: string }
  | { readonly allowed: false; readonly code: TaskExecutionGrantDenialCode; readonly reason: string }

export interface CheckTaskExecutionGrantInput {
  readonly proposal: TaskProposal
  readonly grant: TaskExecutionGrant
  readonly leaderAgentId: string
  readonly requestedWorkTaskIds?: readonly string[]
  readonly now: number
}

function allowedRisk(risk: TaskProposal['risk'], maxRisk: TaskExecutionGrant['allowedRisk']): boolean {
  if (risk === 'low') return true
  return risk === 'medium' && maxRisk === 'medium'
}

/**
 * Checks whether a leader can auto-approve one proposal revision under a
 * user-created TaskExecutionGrant. It never grants permission-tool approval.
 */
export function checkTaskExecutionGrant(input: CheckTaskExecutionGrantInput): TaskExecutionGrantCheck {
  const { proposal, grant } = input
  if (grant.granteeAgentId !== input.leaderAgentId) {
    return { allowed: false, code: 'grantee_mismatch', reason: 'Grant is issued to another leader.' }
  }
  if (grant.topicId !== proposal.topicId) {
    return { allowed: false, code: 'different_topic', reason: 'Proposal is outside the grant topic.' }
  }
  if (grant.revokedAt !== undefined) {
    return { allowed: false, code: 'revoked', reason: 'Grant has been revoked.' }
  }
  if (grant.expiresAt <= input.now) {
    return { allowed: false, code: 'expired', reason: 'Grant has expired.' }
  }
  if (grant.maxUses !== undefined && (grant.usedCount ?? 0) >= grant.maxUses) {
    return { allowed: false, code: 'use_limit_reached', reason: 'Grant use limit has been reached.' }
  }
  if (!allowedRisk(proposal.risk, grant.allowedRisk)) {
    return { allowed: false, code: 'risk_not_allowed', reason: `Proposal risk ${proposal.risk} exceeds grant maximum ${grant.allowedRisk}.` }
  }
  if (grant.maxBudget !== undefined) {
    const maxCost = proposal.budget?.maxCost
    if (maxCost === undefined || maxCost > grant.maxBudget) {
      return { allowed: false, code: 'budget_not_allowed', reason: 'Proposal budget exceeds the grant budget or is unspecified.' }
    }
  }
  if (grant.maxChildTasks !== undefined) {
    const childTasks = Math.max(input.requestedWorkTaskIds?.length ?? 0, proposal.budget?.maxChildTasks ?? 0)
    if (childTasks > grant.maxChildTasks) {
      return { allowed: false, code: 'child_task_limit', reason: 'Requested task count exceeds the grant child-task limit.' }
    }
  }
  if (grant.maxDelegationDepth !== undefined) {
    const depth = proposal.budget?.maxDelegationDepth
    if (depth !== undefined && depth > grant.maxDelegationDepth) {
      return { allowed: false, code: 'delegation_depth_limit', reason: 'Proposal delegation depth exceeds the grant limit.' }
    }
  }
  return { allowed: true, grantId: grant.grantId }
}
