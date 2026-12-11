import { describe, expect, it } from 'vitest'
import { checkLeaderApprovalGrant, type ApprovalGrant } from '../src/grants.js'
import type { PermissionAction } from '../src/policy.js'
import type { PermissionApprovalPayload, PermissionApprovalRequest } from '../src/qwen.js'

function permissionRequest(action: PermissionAction, risk: PermissionApprovalRequest['risk'] = 'medium'): PermissionApprovalRequest {
  const payload: PermissionApprovalPayload = {
    permissionId: 'perm-1',
    requestHash: 'hash-1',
    agentId: 'worker-1',
    agentSessionId: 'session-1',
    runtimeId: 'qwen-code-0',
    toolName: action.toolName,
    action,
    actionPreview: action.command ?? action.path ?? action.toolName,
  }
  return {
    approvalId: 'approval-1',
    kind: 'permission',
    subject: { kind: 'permission', id: 'perm-1', version: 'hash-1' },
    summary: 'permission',
    risk,
    requestedBy: { kind: 'system', id: 'qwen-code-0' },
    requestedAt: 1_000,
    options: [
      { optionId: 'allow', effect: 'approve', scope: 'once', label: 'Allow' },
      { optionId: 'reject', effect: 'reject', scope: 'once', label: 'Reject' },
    ],
    payload,
  }
}

function grant(overrides: Partial<ApprovalGrant> = {}): ApprovalGrant {
  return {
    grantId: 'grant-1',
    teamGroupId: 'team-1',
    granteeAgentId: 'leader-1',
    scope: { toolKinds: ['shell', 'bash'], maxRisk: 'medium' },
    expiresAt: 10_000,
    createdBy: 'user-1',
    ...overrides,
  }
}

function context(overrides: {
  request?: PermissionApprovalRequest
  grant?: ApprovalGrant
  leaderAgentId?: string
  requesterAgentId?: string
  sameTeam?: boolean
  delegatedByLeader?: boolean
  usedCount?: number
  now?: number
} = {}) {
  return {
    request: overrides.request ?? permissionRequest({ kind: 'shell', toolName: 'Bash', command: 'some-command' }),
    grant: overrides.grant ?? grant(),
    leaderAgentId: overrides.leaderAgentId ?? 'leader-1',
    requesterAgentId: overrides.requesterAgentId ?? 'worker-1',
    sameTeam: overrides.sameTeam ?? true,
    delegatedByLeader: overrides.delegatedByLeader ?? true,
    ...(overrides.usedCount === undefined ? {} : { usedCount: overrides.usedCount }),
    now: overrides.now ?? 2_000,
  }
}

describe('checkLeaderApprovalGrant', () => {
  it('allows a delegated medium-risk tool action in scope', () => {
    expect(checkLeaderApprovalGrant(context())).toEqual({ allowed: true, grantId: 'grant-1' })
  })

  it('rejects self approval and non-delegated requests', () => {
    expect(checkLeaderApprovalGrant(context({ requesterAgentId: 'leader-1' }))).toMatchObject({ allowed: false, code: 'self_approval' })
    expect(checkLeaderApprovalGrant(context({ delegatedByLeader: false }))).toMatchObject({ allowed: false, code: 'not_delegated_by_leader' })
    expect(checkLeaderApprovalGrant(context({ sameTeam: false }))).toMatchObject({ allowed: false, code: 'different_team' })
  })

  it('rejects high risk, expired, revoked and over-used grants', () => {
    const high = permissionRequest({ kind: 'unknown', toolName: 'Mystery' }, 'high')
    expect(checkLeaderApprovalGrant(context({ request: high }))).toMatchObject({ allowed: false, code: 'risk_not_allowed' })
    expect(checkLeaderApprovalGrant(context({ grant: grant({ revokedAt: 1_500 }) }))).toMatchObject({ allowed: false, code: 'revoked' })
    expect(checkLeaderApprovalGrant(context({ grant: grant({ expiresAt: 1_500 }) }))).toMatchObject({ allowed: false, code: 'expired' })
    expect(checkLeaderApprovalGrant(context({ grant: grant({ maxUses: 1 }), usedCount: 1 }))).toMatchObject({ allowed: false, code: 'use_limit_reached' })
  })

  it('checks tool, path, and network scopes', () => {
    const file = permissionRequest({ kind: 'file-read', toolName: 'Read', path: '/workspace/src/a.ts' }, 'low')
    expect(checkLeaderApprovalGrant(context({
      request: file,
      grant: grant({ scope: { toolKinds: ['read'], maxRisk: 'medium', allowedPathPrefixes: ['/workspace'] } }),
    }))).toEqual({ allowed: true, grantId: 'grant-1' })
    expect(checkLeaderApprovalGrant(context({
      request: permissionRequest({ kind: 'file-read', toolName: 'Read', path: '/etc/passwd' }, 'low'),
      grant: grant({ scope: { toolKinds: ['read'], maxRisk: 'medium', allowedPathPrefixes: ['/workspace'] } }),
    }))).toMatchObject({ allowed: false, code: 'path_not_allowed' })
    expect(checkLeaderApprovalGrant(context({
      request: permissionRequest({ kind: 'network', toolName: 'Fetch', hosts: ['example.com'] }),
      grant: grant({ scope: { toolKinds: ['network', 'fetch'], maxRisk: 'medium' } }),
    }))).toMatchObject({ allowed: false, code: 'network_not_allowed' })
    expect(checkLeaderApprovalGrant(context({
      request: permissionRequest({ kind: 'file-write', toolName: 'Write', path: '/workspace/a.ts' }, 'low'),
    }))).toMatchObject({ allowed: false, code: 'tool_not_allowed' })
  })

  it('treats obvious network commands in shell actions as network scope', () => {
    const curl = permissionRequest({ kind: 'shell', toolName: 'Bash', command: 'curl https://example.com' })
    expect(checkLeaderApprovalGrant(context({ request: curl }))).toMatchObject({ allowed: false, code: 'network_not_allowed' })
    expect(checkLeaderApprovalGrant(context({
      request: curl,
      grant: grant({ scope: { toolKinds: ['shell'], maxRisk: 'medium', allowNetwork: true } }),
    }))).toEqual({ allowed: true, grantId: 'grant-1' })
    expect(checkLeaderApprovalGrant(context({
      request: permissionRequest({ kind: 'shell', toolName: 'Bash', command: 'git fetch origin' }),
    }))).toMatchObject({ allowed: false, code: 'network_not_allowed' })
    expect(checkLeaderApprovalGrant(context({
      request: permissionRequest({ kind: 'shell', toolName: 'Bash', command: 'env nc example.com 80' }),
    }))).toMatchObject({ allowed: false, code: 'network_not_allowed' })
  })
})
