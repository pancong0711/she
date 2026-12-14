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
  const service = new TeamLeadGrantService({
    grants,
    groups,
    tasks,
    getAgent: agentId => agents.get(agentId),
    clock: { now: () => now },
    ids,
    events,
  })
  return { service, groups, events, advance: (ms: number) => { now += ms } }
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
    expect((await events.readAfter(null)).events[0]?.event.type).toBe('team_lead_grant.changed')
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
})
