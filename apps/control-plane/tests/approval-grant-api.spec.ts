import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ApprovalGrantService, InMemoryApprovalGrantStore } from '@she/approval'
import { SheClient } from '@she/client'
import { InMemoryEventStore, SequentialIdGenerator, SystemClock, approvalGrantView } from '@she/control'
import type { GatewayMessageEvent } from '@she/protocol'
import { ControlPlaneServer } from '@she/control-plane'
import { resolveRequestApprovalPrincipal } from '../src/approval-principal.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

async function harness() {
  const dir = await mkdtemp(join(tmpdir(), 'she-approval-grant-api-'))
  const socketPath = join(dir, 'control.sock')
  const clock = new SystemClock()
  const grants = new InMemoryApprovalGrantStore()
  const service = new ApprovalGrantService({ grants, clock, ids: new SequentialIdGenerator() })
  const actorSecret = 'actor-secret'
  const resolvePrincipal = (request: import('node:http').IncomingMessage) => resolveRequestApprovalPrincipal({
    headers: request.headers,
    method: request.method ?? 'GET',
    pathname: new URL(request.url ?? '/', 'http://localhost').pathname,
  }, { approvalPrincipalId: 'pwa:local-user', actorSecret, actorMaxSkewMs: 300_000 })
  const server = new ControlPlaneServer({
    socketPath,
    serverVersion: 'test',
    eventStore: new InMemoryEventStore(),
    handlers: {
      async command() { throw new Error('not used') },
      async message(input: GatewayMessageEvent) { return { accepted: true, requestId: input.requestId } },
      async interaction(input) { return { accepted: true, interactionId: input.interactionId } },
      async snapshot() { return { protocolVersion: 'gateway.v1', generatedAt: 1, cursor: null, tasks: [] } },
    },
    approvalGrants: {
      resolvePrincipal,
      listGrants: async query => (await service.list(query)).map(approvalGrantView),
      createGrant: async (input, principal) => approvalGrantView(await service.create(input, principal)),
      revokeGrant: async (grantId, input, principal) =>
        approvalGrantView(await service.revoke(grantId, principal, input.reason)),
    },
  })
  await server.start()
  cleanup.push(async () => {
    await server.close()
    await rm(dir, { recursive: true, force: true })
  })
  return { client: new SheClient({ socketPath }), actorSecret }
}

describe('approval grant HTTP API', () => {
  it('creates, lists and revokes a signed user-owned grant', async () => {
    const { client, actorSecret } = await harness()
    const owner = { kind: 'user' as const, id: 'feishu:ou_owner' }
    const created = await client.createApprovalGrant({
      teamGroupId: 'team-1',
      granteeAgentId: 'leader-1',
      scope: { toolKinds: ['shell'], maxRisk: 'medium', allowNetwork: false },
      maxUses: 2,
      expiresAt: Date.now() + 60_000,
    }, undefined, { actor: owner, secret: actorSecret })
    expect(created).toMatchObject({
      grantId: expect.stringMatching(/^approval-grant-/),
      teamGroupId: 'team-1',
      granteeAgentId: 'leader-1',
      createdBy: owner.id,
      usedCount: 0,
      maxUses: 2,
    })

    await expect(client.approvalGrants({ teamGroupId: 'team-1' })).resolves.toMatchObject([
      { grantId: created.grantId, granteeAgentId: 'leader-1' },
    ])

    const revoked = await client.revokeApprovalGrant(created.grantId, { reason: 'role changed' }, undefined, {
      actor: owner,
      secret: actorSecret,
    })
    expect(revoked).toMatchObject({ revokedBy: owner.id, revokeReason: 'role changed' })
    await expect(client.approvalGrants()).resolves.toEqual([])
    await expect(client.approvalGrants({ includeRevoked: true })).resolves.toHaveLength(1)
  })
})
