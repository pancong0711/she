/** Wire contract for user-managed leader ApprovalGrants. */

export type ApprovalGrantMaxRiskView = 'low' | 'medium'

export interface ApprovalGrantScopeView {
  /** Matches PermissionAction.kind or lower-cased toolName. */
  readonly toolKinds: readonly string[]
  readonly maxRisk: ApprovalGrantMaxRiskView
  readonly allowedPathPrefixes?: readonly string[]
  readonly allowNetwork?: boolean
}

export interface ApprovalGrantView {
  readonly grantId: string
  readonly teamGroupId: string
  readonly granteeAgentId: string
  readonly scope: ApprovalGrantScopeView
  readonly maxUses?: number
  readonly usedCount: number
  readonly expiresAt: number
  readonly createdBy: string
  readonly createdAt: number
  readonly revokedAt?: number
  readonly revokedBy?: string
  readonly revokeReason?: string
}

export interface CreateApprovalGrantRequest {
  readonly teamGroupId: string
  readonly granteeAgentId: string
  readonly scope: ApprovalGrantScopeView
  readonly maxUses?: number
  readonly expiresAt: number
}

export interface RevokeApprovalGrantRequest {
  readonly reason?: string
}

export interface ApprovalGrantListQuery {
  readonly teamGroupId?: string
  readonly includeRevoked?: boolean
}
