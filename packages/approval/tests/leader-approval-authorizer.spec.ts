import { describe, expect, it } from 'vitest'
import {
  ApprovalDecisionAuthorizer,
  InMemoryApprovalGrantStore,
  type ApprovalGrant,
} from '../src/index.js'
import type { ApprovalRecord } from '../src/types.js'
import type { PermissionAction } from '../src/policy.js'
import type { PermissionApprovalPayload } from '../src/qwen.js'

class FixedClock {
  constructor(private value: number) {}
  now(): number { return this.value }
}

function permissionRecord(action: PermissionAction, overrides: Partial<ApprovalRecord> = {}): ApprovalRecord {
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
    request: {
      approvalId: 'approval-1',
      kind: 'permission',
      subject: { kind: 'permission', id: 'perm-1', version: 'hash-1' },
      context: { teamGroupId: 'team-1', delegatedByAgentId: 'leader-1' },
      summary: 'permission',
      risk: 'medium',
      requestedBy: { kind: 'system', id: 'qwen-code-0' },
      requestedAt: 1_000,
      options: [
        { optionId: 'allow', effect: 'approve', scope: 'once', label: 'Allow' },
        { optionId: 'reject', effect: 'reject', scope: 'once', label: 'Reject' },
      ],
      payload,
    },
    status: 'pending',
    updatedAt: 1_000,
    ...overrides,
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

async function setup(initialGrant: ApprovalGrant = grant()) {
  const grants = new InMemoryApprovalGrantStore()
  await grants.save(initialGrant)
  const authorizer = new ApprovalDecisionAuthorizer({ grants, clock: new FixedClock(2_000) })
  return { grants, authorizer }
}

describe('ApprovalDecisionAuthorizer', () => {
  it('allows explicit users but rejects public system/policy actors', async () => {
    const { authorizer } = await setup()
    const record = permissionRecord({ kind: 'shell', toolName: 'Bash', command: 'npm test' })
    await expect(authorizer.authorize({
      record,
      actor: { kind: 'user', id: 'user-1' },
      action: 'resolve',
    })).resolves.toEqual({ allowed: true })
    await expect(authorizer.authorize({
      record,
      actor: { kind: 'system', id: 'automation' },
      action: 'resolve',
    })).resolves.toMatchObject({ allowed: false, code: 'system_cannot_decide' })
  })

  it('allows a leader only for an in-scope delegated permission approval', async () => {
    const { authorizer } = await setup()
    const record = permissionRecord({ kind: 'shell', toolName: 'Bash', command: 'npm test' })
    await expect(authorizer.authorize({
      record,
      actor: { kind: 'leader', id: 'leader-1', grantId: 'grant-1' },
      action: 'resolve',
    })).resolves.toMatchObject({ allowed: true, grant: { grantId: 'grant-1' } })
  })

  it('fails closed for missing grants, wrong team, self approval and task execution', async () => {
    const { authorizer } = await setup()
    const leader = { kind: 'leader' as const, id: 'leader-1', grantId: 'grant-1' }
    await expect(authorizer.authorize({
      record: permissionRecord({ kind: 'shell', toolName: 'Bash', command: 'npm test' }),
      actor: { ...leader, grantId: 'missing' },
      action: 'resolve',
    })).resolves.toMatchObject({ allowed: false, code: 'grant_not_found' })

    const wrongTeam = permissionRecord({ kind: 'shell', toolName: 'Bash', command: 'npm test' })
    wrongTeam.request.context = { teamGroupId: 'team-2', delegatedByAgentId: 'leader-1' }
    await expect(authorizer.authorize({ record: wrongTeam, actor: leader, action: 'resolve' }))
      .resolves.toMatchObject({ allowed: false, code: 'different_team' })

    const self = permissionRecord({ kind: 'shell', toolName: 'Bash', command: 'npm test' })
    ;(self.request.payload as PermissionApprovalPayload).agentId = 'leader-1'
    await expect(authorizer.authorize({ record: self, actor: leader, action: 'resolve' }))
      .resolves.toMatchObject({ allowed: false, code: 'self_approval' })

    const taskExecution = {
      ...permissionRecord({ kind: 'shell', toolName: 'Bash', command: 'npm test' }),
      request: {
        ...permissionRecord({ kind: 'shell', toolName: 'Bash', command: 'npm test' }).request,
        kind: 'task_execution' as const,
        subject: { kind: 'task_proposal', id: 'proposal-1', version: 'plan-v1', digest: 'sha256:x' },
        payload: { proposalId: 'proposal-1', planVersion: 1, planDigest: 'sha256:x', goalSummary: 'g', scopeSummary: 's' },
      },
    } as unknown as ApprovalRecord
    await expect(authorizer.authorize({ record: taskExecution, actor: leader, action: 'resolve' }))
      .resolves.toMatchObject({ allowed: false, code: 'task_execution_requires_user' })
  })

  it('charges grant use once and enforces maxUses', async () => {
    const { authorizer } = await setup(grant({ maxUses: 1 }))
    const record = permissionRecord({ kind: 'shell', toolName: 'Bash', command: 'npm test' })
    const first = await authorizer.authorize({
      record,
      actor: { kind: 'leader', id: 'leader-1', grantId: 'grant-1' },
      action: 'resolve',
    })
    if (!first.allowed || first.grant === undefined) throw new Error('expected grant')
    const consumed = await authorizer.consumeGrantUse(first.grant, record.request.approvalId)
    expect(consumed).toMatchObject({ usedCount: 1, usedApprovalIds: ['approval-1'] })
    await expect(authorizer.consumeGrantUse(consumed, record.request.approvalId))
      .resolves.toMatchObject({ usedCount: 1, usedApprovalIds: ['approval-1'] })

    const second = permissionRecord({ kind: 'shell', toolName: 'Bash', command: 'npm test' })
    second.request.approvalId = 'approval-2'
    await expect(authorizer.authorize({
      record: second,
      actor: { kind: 'leader', id: 'leader-1', grantId: 'grant-1' },
      action: 'resolve',
    })).resolves.toMatchObject({ allowed: false, code: 'use_limit_reached' })
  })

  it('serializes concurrent grant charging so maxUses cannot be exceeded', async () => {
    const { authorizer, grants } = await setup(grant({ maxUses: 1 }))
    const first = permissionRecord({ kind: 'shell', toolName: 'Bash', command: 'npm test' })
    const second = permissionRecord({ kind: 'shell', toolName: 'Bash', command: 'npm test' })
    second.request.approvalId = 'approval-2'
    const actor = { kind: 'leader' as const, id: 'leader-1', grantId: 'grant-1' }
    const [firstAuthority, secondAuthority] = await Promise.all([
      authorizer.authorize({ record: first, actor, action: 'resolve' }),
      authorizer.authorize({ record: second, actor, action: 'resolve' }),
    ])
    if (!firstAuthority.allowed || firstAuthority.grant === undefined) throw new Error('expected first grant')
    if (!secondAuthority.allowed || secondAuthority.grant === undefined) throw new Error('expected second grant')

    const results = await Promise.allSettled([
      authorizer.consumeGrantUse(firstAuthority.grant, first.request.approvalId),
      authorizer.consumeGrantUse(secondAuthority.grant, second.request.approvalId),
    ])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1)
    await expect(grants.get('grant-1')).resolves.toMatchObject({ usedCount: 1 })
  })
})
