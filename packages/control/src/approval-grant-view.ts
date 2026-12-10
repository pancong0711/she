/** Project ApprovalGrant records into the connector/PWA wire view. */

import type { ApprovalGrant } from '@she/approval'
import type { ApprovalGrantView } from '@she/protocol'

export function approvalGrantView(grant: ApprovalGrant): ApprovalGrantView {
  return {
    grantId: grant.grantId,
    teamGroupId: grant.teamGroupId,
    granteeAgentId: grant.granteeAgentId,
    scope: {
      toolKinds: grant.scope.toolKinds,
      maxRisk: grant.scope.maxRisk,
      ...(grant.scope.allowedPathPrefixes === undefined ? {} : { allowedPathPrefixes: grant.scope.allowedPathPrefixes }),
      ...(grant.scope.allowNetwork === undefined ? {} : { allowNetwork: grant.scope.allowNetwork }),
    },
    ...(grant.maxUses === undefined ? {} : { maxUses: grant.maxUses }),
    usedCount: Math.max(grant.usedCount ?? 0, grant.usedApprovalIds?.length ?? 0),
    expiresAt: grant.expiresAt,
    createdBy: grant.createdBy,
    createdAt: grant.createdAt ?? 0,
    ...(grant.revokedAt === undefined ? {} : { revokedAt: grant.revokedAt }),
    ...(grant.revokedBy === undefined ? {} : { revokedBy: grant.revokedBy }),
    ...(grant.revokeReason === undefined ? {} : { revokeReason: grant.revokeReason }),
  }
}
