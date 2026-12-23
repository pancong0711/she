/** Project TaskExecutionGrant records into the PWA/connector wire view. */

import type { TaskExecutionGrant } from '@she/core'
import type { TaskExecutionGrantView } from '@she/protocol'

export function taskExecutionGrantView(grant: TaskExecutionGrant): TaskExecutionGrantView {
  return {
    grantId: grant.grantId,
    granteeAgentId: grant.granteeAgentId,
    ...(grant.topicId === undefined ? {} : { topicId: grant.topicId }),
    ...(grant.workspaceId === undefined ? {} : { workspaceId: grant.workspaceId }),
    ...(grant.teamGroupId === undefined ? {} : { teamGroupId: grant.teamGroupId }),
    ...(grant.rootTaskId === undefined ? {} : { rootTaskId: grant.rootTaskId }),
    allowedRisk: grant.allowedRisk,
    ...(grant.maxBudget === undefined ? {} : { maxBudget: grant.maxBudget }),
    ...(grant.maxChildTasks === undefined ? {} : { maxChildTasks: grant.maxChildTasks }),
    ...(grant.maxDelegationDepth === undefined ? {} : { maxDelegationDepth: grant.maxDelegationDepth }),
    ...(grant.maxUses === undefined ? {} : { maxUses: grant.maxUses }),
    usedCount: grant.usedCount ?? grant.usedProposalIds?.length ?? 0,
    expiresAt: grant.expiresAt,
    createdBy: grant.createdBy,
    createdAt: grant.createdAt ?? 0,
    ...(grant.revokedAt === undefined ? {} : { revokedAt: grant.revokedAt }),
    ...(grant.revokedBy === undefined ? {} : { revokedBy: grant.revokedBy }),
    ...(grant.revokeReason === undefined ? {} : { revokeReason: grant.revokeReason }),
  }
}
