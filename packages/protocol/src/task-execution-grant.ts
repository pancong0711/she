/** Wire contract for user-managed TaskExecutionGrants. */

import type { ProposalRiskView } from './work.js'

export interface TaskExecutionGrantView {
  readonly grantId: string
  readonly granteeAgentId: string
  readonly topicId: string
  readonly workspaceId?: string
  readonly allowedRisk: Extract<ProposalRiskView, 'low' | 'medium'>
  /** Mirrors ProposalBudget.maxCost. */
  readonly maxBudget?: number
  readonly maxChildTasks?: number
  readonly maxDelegationDepth?: number
  readonly maxUses?: number
  readonly usedCount: number
  readonly expiresAt: number
  readonly createdBy: string
  readonly createdAt: number
  readonly revokedAt?: number
  readonly revokedBy?: string
  readonly revokeReason?: string
}

export interface CreateTaskExecutionGrantRequest {
  readonly granteeAgentId: string
  readonly topicId: string
  readonly workspaceId?: string
  readonly allowedRisk: Extract<ProposalRiskView, 'low' | 'medium'>
  readonly maxBudget?: number
  readonly maxChildTasks?: number
  readonly maxDelegationDepth?: number
  readonly maxUses?: number
  readonly expiresAt: number
}

export interface RevokeTaskExecutionGrantRequest {
  readonly reason?: string
}

export interface TaskExecutionGrantListQuery {
  readonly topicId?: string
  readonly granteeAgentId?: string
  readonly includeRevoked?: boolean
}
