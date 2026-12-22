import { describe, expect, it } from 'vitest'
import {
  PermissionPolicy,
  routePermissionApproval,
  type ApprovalGrant,
  type ApprovalRequest,
  type PermissionApprovalPayload,
} from '../src/index.js'
import type { PermissionAction } from '../src/policy.js'

function request(
  action: PermissionAction,
  overrides: { readonly delegatedByAgentId?: string } = {},
): ApprovalRequest<'permission', PermissionApprovalPayload> {
  const evaluation = new PermissionPolicy().evaluate({ action, workspaceRoots: ['/workspace'] })
  return {
    approvalId: 'approval-1',
    kind: 'permission',
    subject: { kind: 'permission', id: 'permission-1', version: 'hash-1' },
    context: {
      taskId: 'task-1',
      topicId: 'topic-1',
      teamGroupId: 'team-1',
      delegatedByAgentId: overrides.delegatedByAgentId ?? 'coordinator-1',
    },
    summary: 'Permission request: Bash',
    risk: evaluation.risk,
    requestedBy: { kind: 'system', id: 'codex' },
    requestedAt: 100,
    options: [
      { optionId: 'allow', effect: 'approve', scope: 'once', label: 'Allow' },
      { optionId: 'deny', effect: 'reject', scope: 'once', label: 'Deny' },
    ],
    payload: {
      permissionId: 'permission-1',
      requestHash: 'hash-1',
      agentId: 'worker-1',
      agentSessionId: 'session-1',
      runtimeId: 'codex',
      toolName: action.toolName,
      action,
      actionPreview: action.command ?? action.toolName,
    },
    policy: {
      decision: evaluation.decision,
      ruleId: evaluation.ruleId,
      reason: evaluation.reason,
    },
  }
}

function grant(overrides: Partial<ApprovalGrant> = {}): ApprovalGrant {
  return {
    grantId: 'grant-1',
    teamGroupId: 'team-1',
    granteeAgentId: 'coordinator-1',
    scope: { toolKinds: ['shell', 'bash'], maxRisk: 'medium' },
    expiresAt: 1_000,
    createdBy: 'owner-1',
    ...overrides,
  }
}

describe('routePermissionApproval', () => {
  it('routes policy-resolved requests to policy', () => {
    const action: PermissionAction = { kind: 'shell', toolName: 'Bash', command: 'ls' }
    const req = request(action)
    expect(routePermissionApproval({ request: req, grants: [], now: 200 })).toMatchObject({
      target: 'policy',
      reason: 'permission.allow.safe-shell-read',
    })
  })

  it('routes an Ask request to the Coordinator when a matching ApprovalGrant covers it', () => {
    const req = request({ kind: 'shell', toolName: 'Bash', command: 'some-custom-command --flag' })
    expect(routePermissionApproval({
      request: req,
      grants: [grant()],
      coordinatorAgentId: 'coordinator-1',
      now: 200,
    })).toMatchObject({
      target: 'coordinator',
      reason: 'approval_grant_matched',
      coordinatorAgentId: 'coordinator-1',
      grantId: 'grant-1',
    })
  })

  it('escalates to Owner with a grant explanation when no grant exists or risk exceeds maxRisk', () => {
    const req = request({ kind: 'shell', toolName: 'Bash', command: 'some-custom-command --flag' })
    expect(routePermissionApproval({
      request: req,
      grants: [],
      coordinatorAgentId: 'coordinator-1',
      now: 200,
    })).toMatchObject({
      target: 'owner',
      reason: 'no_approval_grant',
    })

    // A high-risk unknown tool is never delegated to a medium-risk grant.
    const highRisk = request({ kind: 'unknown', toolName: 'MysteryTool' })
    const routed = routePermissionApproval({
      request: highRisk,
      grants: [grant()],
      coordinatorAgentId: 'coordinator-1',
      now: 200,
    })
    expect(routed).toMatchObject({ target: 'owner', reason: 'risk_not_allowed' })
    expect(routed.detail).toContain('high')
    expect(routed.detail).toContain('medium')
  })

  it('does not route tasks that were not delegated by the current Coordinator', () => {
    const req = request(
      { kind: 'shell', toolName: 'Bash', command: 'some-custom-command --flag' },
      { delegatedByAgentId: 'coordinator-old' },
    )
    expect(routePermissionApproval({
      request: req,
      grants: [grant()],
      coordinatorAgentId: 'coordinator-1',
      now: 200,
    })).toMatchObject({ target: 'owner', reason: 'not_delegated_by_current_coordinator' })
  })
})
