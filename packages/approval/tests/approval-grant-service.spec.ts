import { describe, expect, it } from 'vitest'
import {
  ApprovalGrantService,
  InMemoryApprovalGrantStore,
} from '../src/index.js'

class FixedClock {
  constructor(private value: number) {}
  now(): number { return this.value }
}

class Ids {
  private value = 0
  next(prefix: string): string { return `${prefix}-${++this.value}` }
}

function setup() {
  const grants = new InMemoryApprovalGrantStore()
  const audit: string[] = []
  const service = new ApprovalGrantService({
    grants,
    clock: new FixedClock(1_000),
    ids: new Ids(),
    onAudit: input => { audit.push(input.type) },
  })
  return { grants, service, audit }
}

const input = {
  teamGroupId: 'team-1',
  granteeAgentId: 'leader-1',
  scope: { toolKinds: ['Bash', 'shell', 'Bash'], maxRisk: 'medium' as const, allowedPathPrefixes: ['/workspace'] },
  maxUses: 3,
  expiresAt: 10_000,
}

describe('ApprovalGrantService', () => {
  it('creates a normalized user-owned grant and lists/filter it', async () => {
    const { service, audit } = setup()
    const created = await service.create(input, { kind: 'user', id: 'user-1' })
    expect(created).toMatchObject({
      grantId: 'approval-grant-1',
      teamGroupId: 'team-1',
      granteeAgentId: 'leader-1',
      createdBy: 'user-1',
      createdAt: 1_000,
      maxUses: 3,
      scope: { toolKinds: ['bash', 'shell'], maxRisk: 'medium' },
    })
    await expect(service.list()).resolves.toHaveLength(1)
    await expect(service.list({ teamGroupId: 'team-2' })).resolves.toEqual([])
    expect(audit).toEqual(['created'])
  })

  it('rejects non-user creation and invalid scopes', async () => {
    const { service } = setup()
    await expect(service.create(input, { kind: 'leader', id: 'leader-1', grantId: 'grant-x' }))
      .rejects.toMatchObject({ code: 'forbidden' })
    await expect(service.create({ ...input, expiresAt: 999 }, { kind: 'user', id: 'user-1' }))
      .rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.create({ ...input, scope: { ...input.scope, toolKinds: [] } }, { kind: 'user', id: 'user-1' }))
      .rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('revokes a grant idempotently and hides it by default', async () => {
    const { service, audit } = setup()
    const created = await service.create(input, { kind: 'user', id: 'user-1' })
    const revoked = await service.revoke(created.grantId, { kind: 'user', id: 'user-1' }, 'scope changed')
    expect(revoked).toMatchObject({ revokedAt: 1_000, revokedBy: 'user-1', revokeReason: 'scope changed' })
    await expect(service.revoke(created.grantId, { kind: 'user', id: 'user-1' })).resolves.toEqual(revoked)
    await expect(service.list()).resolves.toEqual([])
    await expect(service.list({ includeRevoked: true })).resolves.toHaveLength(1)
    expect(audit).toEqual(['created', 'revoked'])
  })
})
