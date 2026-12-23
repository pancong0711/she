import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SheClient } from '@she/client'
import {
  InMemoryEventStore,
  InMemoryTaskExecutionGrantStore,
  InMemoryTaskProposalRepository,
  SequentialIdGenerator,
  SystemClock,
  TaskExecutionGrantService,
  taskExecutionGrantView,
} from '@she/control'
import type { GatewayMessageEvent } from '@she/protocol'
import { ControlPlaneServer } from '@she/control-plane'
import { resolveRequestApprovalPrincipal } from '../src/approval-principal.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

async function harness() {
  const dir = await mkdtemp(join(tmpdir(), 'she-task-exec-grant-api-'))
  const socketPath = join(dir, 'control.sock')
  const clock = new SystemClock()
  const grants = new InMemoryTaskExecutionGrantStore()
  const service = new TaskExecutionGrantService({
    grants,
    proposals: new InMemoryTaskProposalRepository(),
    clock,
    ids: new SequentialIdGenerator(),
    ensureUnfiledTopicId: async () => 'topic-system-unfiled',
  })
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
    taskExecutionGrants: {
      resolvePrincipal,
      listGrants: async query => (await service.list(query)).map(taskExecutionGrantView),
      createGrant: async (input, principal) => taskExecutionGrantView(await service.create(input, principal)),
      revokeGrant: async (grantId, input, principal) =>
        taskExecutionGrantView(await service.revoke(grantId, principal, input.reason)),
    },
  })
  await server.start()
  cleanup.push(async () => {
    await server.close()
    await rm(dir, { recursive: true, force: true })
  })
  return { client: new SheClient({ socketPath }), actorSecret }
}

describe('task execution grant HTTP API', () => {
  it('creates, lists and revokes a signed user-owned TaskExecutionGrant', async () => {
    const { client, actorSecret } = await harness()
    const owner = { kind: 'user' as const, id: 'feishu:ou_owner' }
    const created = await client.createTaskExecutionGrant({
      granteeAgentId: 'leader-1',
      topicId: 'topic-1',
      allowedRisk: 'medium',
      maxBudget: 10,
      maxChildTasks: 2,
      maxUses: 3,
      expiresAt: Date.now() + 60_000,
    }, undefined, { actor: owner, secret: actorSecret })
    expect(created).toMatchObject({
      grantId: expect.stringMatching(/^task-execution-grant-/),
      granteeAgentId: 'leader-1',
      topicId: 'topic-1',
      createdBy: owner.id,
      usedCount: 0,
      maxUses: 3,
    })

    await expect(client.taskExecutionGrants({ topicId: 'topic-1' })).resolves.toMatchObject([
      { grantId: created.grantId, granteeAgentId: 'leader-1' },
    ])
    const revoked = await client.revokeTaskExecutionGrant(created.grantId, { reason: 'done' }, undefined, {
      actor: owner,
      secret: actorSecret,
    })
    expect(revoked).toMatchObject({ revokedBy: owner.id, revokeReason: 'done' })
    await expect(client.taskExecutionGrants()).resolves.toEqual([])
    await expect(client.taskExecutionGrants({ includeRevoked: true })).resolves.toHaveLength(1)
  })

  it('creates and filters a Workspace/Team/TaskTree scoped grant without a Topic', async () => {
    const { client, actorSecret } = await harness()
    const owner = { kind: 'user' as const, id: 'feishu:ou_owner' }
    const created = await client.createTaskExecutionGrant({
      granteeAgentId: 'leader-1',
      workspaceId: 'workspace-1',
      teamGroupId: 'team-1',
      rootTaskId: 'root-task-1',
      allowedRisk: 'medium',
      expiresAt: Date.now() + 60_000,
    }, undefined, { actor: owner, secret: actorSecret })
    expect(created).toMatchObject({
      topicId: 'topic-system-unfiled',
      workspaceId: 'workspace-1',
      teamGroupId: 'team-1',
      rootTaskId: 'root-task-1',
    })
    await expect(client.taskExecutionGrants({ workspaceId: 'workspace-1' })).resolves.toMatchObject([
      { grantId: created.grantId },
    ])
    await expect(client.taskExecutionGrants({ teamGroupId: 'team-1' })).resolves.toMatchObject([
      { grantId: created.grantId },
    ])
    await expect(client.taskExecutionGrants({ topicId: 'topic-1' })).resolves.toEqual([])
  })
})
