/** Pure scope checks for TaskExecutionGrant auto-approval. */

import type { TaskExecutionGrant, TaskProposal } from '@she/core'

export type TaskExecutionGrantDenialCode =
  | 'grantee_mismatch'
  | 'different_workspace'
  | 'different_team'
  | 'different_task_tree'
  /** Legacy compatibility when the grant has no Workspace/Team/TaskTree scope. */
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
  // Workspace / TeamGroup / TaskTree are the hard grant scopes. Topic is only
  // a label and is consulted as a legacy fallback when the grant has no
  // migrated hard scope yet.
  const hasHardScope = grant.workspaceId !== undefined
    || grant.teamGroupId !== undefined
    || grant.rootTaskId !== undefined
  if (grant.workspaceId !== undefined && grant.workspaceId !== proposal.workspaceId) {
    return { allowed: false, code: 'different_workspace', reason: 'Proposal is outside the grant workspace.' }
  }
  if (grant.teamGroupId !== undefined && grant.teamGroupId !== proposal.teamGroupId) {
    return { allowed: false, code: 'different_team', reason: 'Proposal is outside the grant team.' }
  }
  if (grant.rootTaskId !== undefined && grant.rootTaskId !== proposal.rootTaskId) {
    return { allowed: false, code: 'different_task_tree', reason: 'Proposal is outside the grant task tree.' }
  }
  if (!hasHardScope && grant.topicId !== proposal.topicId) {
    return { allowed: false, code: 'different_topic', reason: 'Legacy grant has no workspace scope and the proposal is outside its Topic label.' }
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
