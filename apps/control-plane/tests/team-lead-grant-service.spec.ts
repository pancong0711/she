import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentGroupRepository,
  InMemoryEventStore,
  InMemoryTaskRepository,
  InMemoryTeamLeadGrantRepository,
  SequentialIdGenerator,
} from '@she/control'
import type { AgentInstanceView } from '@she/protocol'
import { TeamLeadGrantService } from '../src/team-lead-grant-service.js'

function agent(id: string, capability: 'coordinator' | 'worker' | 'legacy' = 'coordinator'): AgentInstanceView {
  return {
    id,
    displayName: id,
    kind: 'opencode',
    adapterId: 'opencode',
    runtime: 'sandbox',
    health: 'healthy',
    enabled: true,
    agentRole: capability === 'worker' ? 'worker' : 'secretary',
    capabilities: ['agent.prompt'],
    ...(capability === 'legacy'
      ? {}
      : {
          capabilityProfile: {
            canExecute: true,
            canBeEntry: true,
            canCoordinate: capability === 'coordinator',
            teamTools: capability === 'coordinator' ? 'full' as const : 'readonly' as const,
            teamToolsPolicy: capability === 'coordinator' ? 'coordinator' as const : 'worker' as const,
            source: 'probe' as const,
          },
        }),
  }
}

async function setup() {
  const groups = new InMemoryAgentGroupRepository()
  const tasks = new InMemoryTaskRepository()
  const grants = new InMemoryTeamLeadGrantRepository()
  const events = new InMemoryEventStore()
  const ids = new SequentialIdGenerator()
  let now = 10_000
  const agents = new Map([
    agent('agent-a'),
    agent('agent-b', 'worker'),
    agent('agent-legacy', 'legacy'),
    agent('agent-nonmember'),
  ].map(item => [item.id, item]))
  await groups.save({
    id: 'team-a', schema: 1, name: 'Team A', kind: 'team', scope: { kind: 'owner' },
    visibility: 'private', capabilities: [], enabled: true, createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
  })
  await groups.saveMember({ groupId: 'team-a', agentId: 'agent-a', enabled: true, addedBy: 'owner', addedAt: 1_000 })
  await groups.saveMember({ groupId: 'team-a', agentId: 'agent-legacy', enabled: true, addedBy: 'owner', addedAt: 1_000 })
  const coordinatorChanges: import('../src/team-lead-grant-service.js').TeamCoordinatorChangeInfo[] = []
  const activeWorkProbe: { active: boolean; detail?: string } = { active: false }
  const service = new TeamLeadGrantService({
    grants,
    groups,
    tasks,
    getAgent: agentId => agents.get(agentId),
    clock: { now: () => now },
    ids,
    events,
    onCoordinatorChanged: info => { coordinatorChanges.push(info) },
    hasActiveWork: async () => activeWorkProbe,
  })
  return {
    service, groups, events, tasks, agents, coordinatorChanges, activeWorkProbe,
    advance: (ms: number) => { now += ms },
  }
}

describe('TeamLeadGrantService', () => {
  it('grants scoped coordination authority without assigning a global Agent role', async () => {
    const { service, events } = await setup()
    const grant = await service.create({
      scope: { kind: 'team', teamGroupId: 'team-a' },
      leaderAgentId: 'agent-a',
      permissions: ['team.delegate_task', 'team.message_workers'],
    }, 'owner')
    expect(grant).toMatchObject({
      scope: { kind: 'team', teamGroupId: 'team-a' },
      leaderAgentId: 'agent-a',
      permissions: ['team.delegate_task', 'team.message_workers'],
      createdBy: 'owner',
    })
    await expect(service.hasPermission('agent-a', 'team.delegate_task', { teamGroupId: 'team-a' })).resolves.toBe(true)
    await expect(service.hasPermission('agent-b', 'team.delegate_task', { teamGroupId: 'team-a' })).resolves.toBe(false)
    expect((await service.activeTeamLead('team-a'))?.leaderAgentId).toBe('agent-a')
    expect((await events.readAfter(null)).events.map(item => item.event.type)).toEqual(expect.arrayContaining([
      'agent_group.changed',
      'team_lead_grant.changed',
    ]))
  })

  it('requires coordinator capability and one active team coordinator', async () => {
    const { service } = await setup()
    await expect(service.create({
      scope: { kind: 'team', teamGroupId: 'team-a' },
      leaderAgentId: 'agent-b',
    }, 'owner')).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringMatching(/not coordinator-capable/),
    })

    await service.create({
      scope: { kind: 'team', teamGroupId: 'team-a' },
      leaderAgentId: 'agent-a',
    }, 'owner')
    await expect(service.create({
      scope: { kind: 'team', teamGroupId: 'team-a' },
      leaderAgentId: 'agent-legacy',
    }, 'owner')).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringMatching(/already has an active coordinator/),
    })
  })

  it('materializes an explicit default coordinator grant and replaces it with the first scoped grant', async () => {
    const { service } = await setup()
    await service.setTeamCoordinator('team-a', 'agent-a', 'owner')
    const activeBefore = (await service.list({ teamGroupId: 'team-a' })).filter(grant => grant.revokedAt === undefined)
    expect(activeBefore).toHaveLength(1)
    expect(activeBefore[0]).toMatchObject({
      leaderAgentId: 'agent-a',
      permissions: ['team.delegate_task', 'team.cancel_child_task', 'team.message_workers', 'team.send_federated_message'],
      maxDelegationDepth: 1,
      maxFanout: 3,
    })

    const scoped = await service.create({
      scope: { kind: 'team', teamGroupId: 'team-a' },
      leaderAgentId: 'agent-a',
      permissions: ['team.delegate_task'],
      maxFanout: 2,
    }, 'owner')
    expect(scoped).toMatchObject({ permissions: ['team.delegate_task'], maxFanout: 2 })
    const activeAfter = (await service.list({ teamGroupId: 'team-a' })).filter(grant => grant.revokedAt === undefined)
    expect(activeAfter).toHaveLength(1)
    expect(activeAfter[0]?.id).toBe(scoped.id)
    expect(await service.hasPermission('agent-a', 'team.message_workers', { teamGroupId: 'team-a' })).toBe(false)
  })

  it('rejects non-members and expires or revokes grants', async () => {
    const { service, advance } = await setup()
    await expect(service.create({
      scope: { kind: 'team', teamGroupId: 'team-a' },
      leaderAgentId: 'agent-nonmember',
    }, 'owner')).rejects.toMatchObject({ code: 'conflict' })

    await service.create({
      scope: { kind: 'team', teamGroupId: 'team-a' },
      leaderAgentId: 'agent-a',
      expiresAt: 20_000,
    }, 'owner')
    advance(10_001)
    expect(await service.activeTeamLead('team-a')).toBeUndefined()
    await expect(service.hasPermission('agent-a', 'team.delegate_task', { teamGroupId: 'team-a' })).resolves.toBe(false)

    const revocable = await service.create({
      scope: { kind: 'team', teamGroupId: 'team-a' },
      leaderAgentId: 'agent-a',
    }, 'owner')
    const revoked = await service.revoke(revocable.id, 'owner')
    expect(revoked.revokedAt).toBeTypeOf('number')
    expect(await service.activeTeamLead('team-a')).toBeUndefined()
  })

  it('auto-assigns the first coordinator-capable member and switches/clears the unique coordinator', async () => {
    const { service, groups, agents } = await setup()
    agents.set('agent-c', agent('agent-c'))
    await groups.saveMember({ groupId: 'team-a', agentId: 'agent-c', enabled: true, addedBy: 'owner', addedAt: 1_002 })
    expect(await service.autoAssignCoordinator('team-a', 'owner')).toBe('agent-a')
    expect((await groups.get('team-a'))?.coordinatorAgentId).toBe('agent-a')

    const switched = await service.setTeamCoordinator('team-a', 'agent-c', 'owner')
    expect(switched).toEqual({ teamGroupId: 'team-a', coordinatorAgentId: 'agent-c' })
    expect((await groups.get('team-a'))?.coordinatorAgentId).toBe('agent-c')
    expect(await service.coordinatorPolicy('team-a')).toMatchObject({
      agentId: 'agent-c',
      maxDelegationDepth: 1,
      maxFanout: 3,
    })
    expect(await service.hasPermission('agent-a', 'team.delegate_task', { teamGroupId: 'team-a' })).toBe(false)
    expect(await service.hasPermission('agent-c', 'team.delegate_task', { teamGroupId: 'team-a' })).toBe(true)

    await service.clearTeamCoordinator('team-a', 'owner')
    expect((await groups.get('team-a'))?.coordinatorAgentId).toBeUndefined()
    expect(await service.coordinatorPolicy('team-a')).toBeUndefined()
  })

  it('blocks switching or clearing a coordinator while delegated child tasks are active', async () => {
    const { service, groups, tasks } = await setup()
    await service.setTeamCoordinator('team-a', 'agent-a', 'owner')
    await tasks.save({
      id: 'child-active', topicId: 'topic-a', seq: 1, status: 'running', priority: 'interactive',
      risk: 'workspace-write', requestHash: 'a'.repeat(64), requestExcerpt: 'child', idempotencyKey: null,
      attachments: [], originMessageId: null, lastReportMessageId: null, agentSessionId: null, sandboxName: null,
      agentId: 'agent-legacy', teamGroupId: 'team-a', parentTaskId: 'root-task', rootTaskId: 'root-task',
      delegationDepth: 1, reportArtifactId: null, error: null,
      createdAt: 20_000, updatedAt: 20_000, startedAt: 20_000, finishedAt: null,
    })
    await expect(service.setTeamCoordinator('team-a', 'agent-legacy', 'owner'))
      .rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/active team task child-active/) })
    await expect(service.clearTeamCoordinator('team-a', 'owner'))
      .rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/active team task child-active/) })
    expect((await groups.get('team-a'))?.coordinatorAgentId).toBe('agent-a')
  })

  it('increments the coordinator epoch and informs rotation hooks on assign/switch/clear', async () => {
    const { service, groups, agents, coordinatorChanges } = await setup()
    agents.set('agent-c', agent('agent-c'))
    await groups.saveMember({ groupId: 'team-a', agentId: 'agent-c', enabled: true, addedBy: 'owner', addedAt: 1_002 })
    expect(await service.autoAssignCoordinator('team-a', 'owner')).toBe('agent-a')
    expect((await groups.get('team-a'))?.coordinatorEpoch).toBe(1)
    expect(coordinatorChanges.at(-1)).toMatchObject({
      teamGroupId: 'team-a',
      coordinatorAgentId: 'agent-a',
      coordinatorEpoch: 1,
      memberAgentIds: expect.arrayContaining(['agent-a', 'agent-c']),
    })

    await service.setTeamCoordinator('team-a', 'agent-c', 'owner')
    expect((await groups.get('team-a'))?.coordinatorEpoch).toBe(2)
    expect(coordinatorChanges.at(-1)).toMatchObject({
      previousAgentId: 'agent-a',
      coordinatorAgentId: 'agent-c',
      coordinatorEpoch: 2,
    })

    await service.clearTeamCoordinator('team-a', 'owner')
    expect((await groups.get('team-a'))?.coordinatorEpoch).toBe(3)
    expect((await groups.get('team-a'))?.coordinatorAgentId).toBeUndefined()
    expect(coordinatorChanges.at(-1)).toMatchObject({
      previousAgentId: 'agent-c',
      coordinatorEpoch: 3,
    })
  })

  it('reconcileCoordinator clears an invalid coordinator without silently promoting another member', async () => {
    const { service, groups, agents } = await setup()
    agents.set('agent-c', agent('agent-c'))
    await groups.saveMember({ groupId: 'team-a', agentId: 'agent-c', enabled: true, addedBy: 'owner', addedAt: 1_002 })
    await service.setTeamCoordinator('team-a', 'agent-a', 'owner')
    await groups.deleteMember('team-a', 'agent-a')
    expect(await service.reconcileCoordinator('team-a', 'owner')).toBeUndefined()
    expect((await groups.get('team-a'))?.coordinatorAgentId).toBeUndefined()
    expect((await groups.get('team-a'))?.coordinatorEpoch).toBe(2)
  })

  it('blocks coordinator changes while a member has an active turn', async () => {
    const { service, groups, agents, activeWorkProbe } = await setup()
    agents.set('agent-c', agent('agent-c'))
    await groups.saveMember({ groupId: 'team-a', agentId: 'agent-c', enabled: true, addedBy: 'owner', addedAt: 1_002 })
    await service.autoAssignCoordinator('team-a', 'owner')
    activeWorkProbe.active = true
    activeWorkProbe.detail = 'active turn for agent agent-a'
    await expect(service.setTeamCoordinator('team-a', 'agent-c', 'owner'))
      .rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/active turn for agent agent-a/) })
    await expect(service.clearTeamCoordinator('team-a', 'owner'))
      .rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/active turn for agent agent-a/) })
    expect((await groups.get('team-a'))?.coordinatorAgentId).toBe('agent-a')
  })
})
