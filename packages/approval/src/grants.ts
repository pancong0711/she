/** Tool-permission approval grants delegated by the user to a team leader. */

import { normalize, resolve } from 'node:path'
import type { PermissionApprovalPayload } from './qwen.js'
import type { ApprovalRequest, ApprovalRisk } from './types.js'

export interface ApprovalGrantScope {
  /** Matches PermissionAction.kind or toolName. */
  readonly toolKinds: readonly string[]
  /** ApprovalGrant is intentionally limited to low/medium risk. */
  readonly maxRisk: 'low' | 'medium'
  readonly allowedPathPrefixes?: readonly string[]
  readonly allowNetwork?: boolean
}

export interface ApprovalGrant {
  readonly grantId: string
  readonly teamGroupId: string
  readonly granteeAgentId: string
  readonly scope: ApprovalGrantScope
  readonly maxUses?: number
  /** Number of successful leader decisions already charged to this grant. */
  readonly usedCount?: number
  /** Approval ids already charged, making grant use idempotent across retries. */
  readonly usedApprovalIds?: readonly string[]
  readonly expiresAt: number
  readonly createdBy: string
  readonly createdAt?: number
  readonly revokedAt?: number
  readonly revokedBy?: string
  readonly revokeReason?: string
}

export type ApprovalGrantDenialCode =
  | 'wrong_kind'
  | 'grantee_mismatch'
  | 'self_approval'
  | 'different_team'
  | 'not_delegated_by_leader'
  | 'revoked'
  | 'expired'
  | 'use_limit_reached'
  | 'risk_not_allowed'
  | 'tool_not_allowed'
  | 'path_not_allowed'
  | 'network_not_allowed'
  | 'scope_missing'

export type ApprovalGrantCheck =
  | { readonly allowed: true; readonly grantId: string }
  | { readonly allowed: false; readonly code: ApprovalGrantDenialCode; readonly reason: string }

export interface LeaderApprovalGrantContext {
  readonly request: ApprovalRequest<'permission', PermissionApprovalPayload>
  readonly grant: ApprovalGrant
  readonly leaderAgentId: string
  readonly requesterAgentId: string
  readonly sameTeam: boolean
  readonly delegatedByLeader: boolean
  readonly usedCount?: number
  readonly now: number
}

function pathAllowed(path: string, prefixes: readonly string[]): boolean {
  const target = resolve(path)
  return prefixes.some(prefix => {
    const base = resolve(prefix)
    return target === base || target.startsWith(`${base}/`) || target.startsWith(`${base}\\`)
  })
}

function riskAllowed(risk: ApprovalRisk, maxRisk: 'low' | 'medium'): boolean {
  if (risk === 'low') return true
  return risk === 'medium' && maxRisk === 'medium'
}

const NETWORK_SHELL_TOOLS = new Set([
  'curl', 'wget', 'nc', 'ncat', 'netcat', 'ssh', 'scp', 'sftp', 'ftp', 'telnet', 'rsync',
])

function shellUsesNetwork(command: string | undefined): boolean {
  if (command === undefined || command.trim() === '') return false
  const normalized = command.toLowerCase()
  if (/(?:https?:\/\/|ftp:\/\/)/.test(normalized)) return true
  const tokens = normalized.split(/\s+/)
    .map(token => token.split(/[\\/]/).at(-1) ?? '')
  if (tokens.some(token => NETWORK_SHELL_TOOLS.has(token))) return true
  if (/\bgit\s+(?:clone|fetch|pull|push)\b/.test(normalized)) return true
  return false
}

/**
 * Checks whether a leader may resolve a worker's permission approval under a
 * user-created ApprovalGrant. It does not grant any Task execution authority.
 */
export function checkLeaderApprovalGrant(context: LeaderApprovalGrantContext): ApprovalGrantCheck {
  const { request, grant } = context
  if (request.kind !== 'permission') {
    return { allowed: false, code: 'wrong_kind', reason: 'ApprovalGrant only applies to permission approvals.' }
  }
  if (grant.granteeAgentId !== context.leaderAgentId) {
    return { allowed: false, code: 'grantee_mismatch', reason: 'Grant is issued to another agent.' }
  }
  if (context.requesterAgentId === context.leaderAgentId) {
    return { allowed: false, code: 'self_approval', reason: 'Leader cannot approve its own permission request.' }
  }
  if (!context.sameTeam) {
    return { allowed: false, code: 'different_team', reason: 'Requester is not in the grant team.' }
  }
  if (!context.delegatedByLeader) {
    return { allowed: false, code: 'not_delegated_by_leader', reason: 'Request is not from a task delegated by this leader.' }
  }
  if (grant.revokedAt !== undefined) {
    return { allowed: false, code: 'revoked', reason: 'Grant has been revoked.' }
  }
  if (grant.expiresAt <= context.now) {
    return { allowed: false, code: 'expired', reason: 'Grant has expired.' }
  }
  if (grant.maxUses !== undefined && (context.usedCount ?? 0) >= grant.maxUses) {
    return { allowed: false, code: 'use_limit_reached', reason: 'Grant use limit has been reached.' }
  }
  if (!riskAllowed(request.risk, grant.scope.maxRisk)) {
    return { allowed: false, code: 'risk_not_allowed', reason: `Risk ${request.risk} exceeds grant maximum ${grant.scope.maxRisk}.` }
  }

  const tool = request.payload.action.toolName.toLowerCase()
  const actionKind = request.payload.action.kind
  const toolAllowed = grant.scope.toolKinds.some(item => {
    const normalized = item.toLowerCase()
    return normalized === actionKind || normalized === tool
  })
  if (!toolAllowed) {
    return { allowed: false, code: 'tool_not_allowed', reason: `Tool ${request.payload.action.toolName} is outside the grant scope.` }
  }

  const prefixes = grant.scope.allowedPathPrefixes
  const actionPath = request.payload.action.path
  if (prefixes !== undefined && prefixes.length > 0) {
    if (actionPath === undefined) {
      return { allowed: false, code: 'scope_missing', reason: 'Grant requires a path but the action has none.' }
    }
    if (!pathAllowed(normalize(actionPath), prefixes)) {
      return { allowed: false, code: 'path_not_allowed', reason: 'Action path is outside the grant path prefixes.' }
    }
  }

  const usesNetwork = actionKind === 'network'
    || (request.payload.action.hosts?.length ?? 0) > 0
    || (actionKind === 'shell' && shellUsesNetwork(request.payload.action.command))
  if (usesNetwork && grant.scope.allowNetwork !== true) {
    return { allowed: false, code: 'network_not_allowed', reason: 'Grant does not allow network access.' }
  }

  return { allowed: true, grantId: grant.grantId }
}
