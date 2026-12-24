import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentGroupRepository,
  InMemoryEventStore,
  SequentialIdGenerator,
  SystemClock,
} from '@she/control'
import type { AgentInstanceView, SharedWorkspaceBindingView, SharedWorkspaceView } from '@she/protocol'
import { personalSharedResourceId } from '../src/agent-shared-folder-service.js'
import { CrossTeamShareService } from '../src/cross-team-share-service.js'

function agent(id: string, sandboxName: string): AgentInstanceView {
  return {
    id,
    displayName: id,
    kind: 'dsh',
    adapterId: 'dsh',
    runtime: 'sandbox',
    sandboxName,
    health: 'healthy',
    enabled: true,
    capabilities: ['agent.prompt'],
  }
}

async function setup(options: { readonly coordAAlsoTeamC?: boolean } = {}) {
  const groups = new InMemoryAgentGroupRepository()
  const saveTeam = async (id: string, name: string, coordinatorAgentId: string, memberIds: readonly string[]) => {
    await groups.save({
      id,
      schema: 1,
      name,
      kind: 'team',
      scope: { kind: 'owner' },
      visibility: 'private',
      capabilities: [],
      enabled: true,
      coordinatorAgentId,
      createdBy: 'owner',
      createdAt: 1,
      updatedAt: 1,
    })
    for (const [index, agentId] of memberIds.entries()) {
      await groups.saveMember({ groupId: id, agentId, enabled: true, addedBy: 'owner', addedAt: index + 1 })
    }
  }
  await saveTeam('team-a', 'Team A', 'coord-a', ['coord-a', 'worker-a'])
  await saveTeam('team-b', 'Team B', 'coord-b', ['coord-b', 'worker-b'])
  if (options.coordAAlsoTeamC === true) {
    await saveTeam('team-c', 'Team C', 'coord-a', ['coord-a'])
  }
  const agents = new Map([
    ['coord-a', agent('coord-a', 'sbx-a')],
    ['coord-b', agent('coord-b', 'sbx-b')],
    ['worker-a', agent('worker-a', 'sbx-wa')],
  ])
  const events = new InMemoryEventStore()
  const bindings = new Map<string, SharedWorkspaceBindingView[]>()
  const ownerByResource = new Map<string, string>()
  for (const id of ['coord-a', 'coord-b']) ownerByResource.set(personalSharedResourceId(id), id)
  const calls: string[] = []
  const workspaceView = (resourceId: string): SharedWorkspaceView => ({
    id: resourceId,
    name: resourceId,
    ...(ownerByResource.get(resourceId) === undefined ? {} : { ownerAgentId: ownerByResource.get(resourceId)! }),
    mountPath: `/shared/${resourceId}`,
    createdAt: 1,
    updatedAt: 1,
    bindings: bindings.get(resourceId) ?? [],
  })
  const service = new CrossTeamShareService({
    groups,
    listSharedWorkspaces: async () => [...ownerByResource.keys()].map(resourceId => workspaceView(resourceId)),
    getAgent: async agentId => agents.get(agentId),
    ensurePersonalFolder: async agentId => {
      const resourceId = personalSharedResourceId(agentId)
      ownerByResource.set(resourceId, agentId)
      return { workspace: workspaceView(resourceId) }
    },
    bind: async (resourceId, agentId, input) => {
      calls.push(`bind:${resourceId}:${agentId}:${input.mode}:${String(input.rebind)}`)
      const current = (bindings.get(resourceId) ?? []).filter(item => item.agentId !== agentId)
      current.push({
        agentId,
        sandboxName: agents.get(agentId)?.sandboxName ?? 'missing',
        mode: input.mode,
        sandboxStatus: 'running',
      })
      bindings.set(resourceId, current)
      return workspaceView(resourceId)
    },
    unbind: async (resourceId, agentId, input) => {
      calls.push(`unbind:${resourceId}:${agentId}:${String(input.rebind)}`)
      bindings.set(resourceId, (bindings.get(resourceId) ?? []).filter(item => item.agentId !== agentId))
      return workspaceView(resourceId)
    },
    events,
    ids: new SequentialIdGenerator(),
    clock: new SystemClock(),
  })
  return { service, events, calls, groups, bindings, ownerByResource }
}

describe('CrossTeamShareService', () => {
  it('creates a directed read-only mount between two current Team Coordinators and audits it', async () => {
    const { service, events, calls } = await setup()
    const sourceFolder = personalSharedResourceId('coord-a')
    const result = await service.share({ sourceAgentId: 'coord-a', targetAgentId: 'coord-b' })
    expect(result).toMatchObject({
      action: 'shared',
      sourceAgentId: 'coord-a',
      targetAgentId: 'coord-b',
      sourceTeamId: 'team-a',
      targetTeamId: 'team-b',
      resourceId: sourceFolder,
      mode: 'ro',
      binding: { agentId: 'coord-b', sandboxName: 'sbx-b', mode: 'ro' },
    })
    expect(calls).toEqual([`bind:${sourceFolder}:coord-b:ro:true`])
    const stored = await events.readAfter(null)
    expect(stored.events.at(-1)?.event).toMatchObject({
      type: 'shared_topology.cross_team_shared',
      aggregateId: sourceFolder,
      payload: {
        sourceAgentId: 'coord-a',
        targetAgentId: 'coord-b',
        sourceTeamId: 'team-a',
        targetTeamId: 'team-b',
        mode: 'ro',
        actor: 'owner',
      },
    })
  })

  it('rejects Workers, self-links and ambiguous multi-Team Coordinator pairs', async () => {
    const { service } = await setup({ coordAAlsoTeamC: true })
    await expect(service.share({ sourceAgentId: 'worker-a', targetAgentId: 'coord-b' }))
      .rejects.toMatchObject({ code: 'conflict' })
    await expect(service.share({ sourceAgentId: 'coord-a', targetAgentId: 'coord-a' }))
      .rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.share({ sourceAgentId: 'coord-a', targetAgentId: 'coord-b' }))
      .rejects.toThrow('ambiguous cross-Team share')
    await expect(service.share({
      sourceAgentId: 'coord-a',
      targetAgentId: 'coord-b',
      sourceTeamId: 'team-c',
      targetTeamId: 'team-b',
    })).resolves.toMatchObject({ sourceTeamId: 'team-c', targetTeamId: 'team-b' })
    await expect(service.share({
      sourceAgentId: 'coord-a',
      targetAgentId: 'coord-b',
      sourceTeamId: 'team-a',
      targetTeamId: 'team-a',
    })).rejects.toThrow('two different Teams')
  })

  it('revokes by unbinding the target Coordinator mount and audits the removal', async () => {
    const { service, events, calls } = await setup()
    await service.share({ sourceAgentId: 'coord-a', targetAgentId: 'coord-b' })
    const revoked = await service.revoke({ sourceAgentId: 'coord-a', targetAgentId: 'coord-b' })
    expect(revoked).toMatchObject({
      action: 'revoked',
      sourceAgentId: 'coord-a',
      targetAgentId: 'coord-b',
      resourceId: personalSharedResourceId('coord-a'),
      mode: 'ro',
    })
    expect(revoked.binding).toBeUndefined()
    expect(calls.at(-1)).toContain(':coord-b:true')
    const stored = await events.readAfter(null)
    expect(stored.events.at(-1)?.event).toMatchObject({
      type: 'shared_topology.cross_team_revoked',
      payload: { sourceAgentId: 'coord-a', targetAgentId: 'coord-b', mode: 'ro' },
    })
  })
  it('reconciles stale cross-Team mounts after a Coordinator loses the role while preserving same-Team bindings', async () => {
    const { service, groups, bindings, ownerByResource, events } = await setup()
    const folderA = personalSharedResourceId('coord-a')
    await service.share({ sourceAgentId: 'coord-a', targetAgentId: 'coord-b' })
    // A same-Team share from coord-a to worker-a must survive reconciliation.
    bindings.set(folderA, [
      ...(bindings.get(folderA) ?? []),
      {
        agentId: 'worker-a',
        sandboxName: 'sbx-wa',
        mode: 'ro',
        sandboxStatus: 'running',
      },
    ])
    const teamA = await groups.get('team-a')
    expect(teamA).toBeDefined()
    await groups.save({
      ...teamA!,
      coordinatorAgentId: 'worker-a',
      updatedAt: 2,
    })

    const result = await service.reconcileStaleCrossTeamShares('system:coordinator-change')
    expect(result).toEqual({ revoked: 1, failed: [] })
    expect(bindings.get(folderA)?.map(item => item.agentId)).toEqual(['worker-a'])
    expect(ownerByResource.get(folderA)).toBe('coord-a')
    const stored = await events.readAfter(null)
    expect(stored.events.at(-1)?.event).toMatchObject({
      type: 'shared_topology.cross_team_revoked',
      payload: {
        sourceAgentId: 'coord-a',
        targetAgentId: 'coord-b',
        actor: 'system:coordinator-change',
      },
    })
  })

})
