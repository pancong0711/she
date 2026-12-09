import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentGroupRepository,
  InMemoryEventStore,
  InMemoryTeamLeadGrantRepository,
  SequentialIdGenerator,
} from '@she/control'
import type { AgentInstanceView } from '@she/protocol'
import { migrateLegacyTeamLeadGrants } from '../src/legacy-flat-team-migration.js'

function agent(id: string, role?: 'secretary' | 'worker'): AgentInstanceView {
  return {
    id,
    displayName: id,
    kind: 'dsh',
    adapterId: 'dsh',
    runtime: 'sandbox',
    health: 'healthy',
    enabled: true,
    capabilities: ['agent.prompt'],
    ...(role === undefined ? {} : { agentRole: role }),
  }
}

async function setup() {
  const groups = new InMemoryAgentGroupRepository()
  const grants = new InMemoryTeamLeadGrantRepository()
  const events = new InMemoryEventStore()
  const ids = new SequentialIdGenerator()
  const agents = new Map([
    ['secretary-a', agent('secretary-a', 'secretary')],
    ['worker-a', agent('worker-a', 'worker')],
    ['secretary-b', agent('secretary-b', 'secretary')],
  ])
  await groups.save({
    id: 'team-legacy', schema: 1, name: 'Legacy Team', kind: 'team', scope: { kind: 'owner' },
    visibility: 'private', capabilities: [], enabled: true, createdBy: 'owner', createdAt: 1, updatedAt: 1,
  })
  for (const [index, agentId] of ['secretary-a', 'worker-a'].entries()) {
    await groups.saveMember({ groupId: 'team-legacy', agentId, enabled: true, addedBy: 'owner', addedAt: 1 + index })
  }
  return { groups, grants, events, ids, agents }
}

describe('legacy Flat Team migration', () => {
  it('creates a TeamLeadGrant from the legacy Secretary role', async () => {
    const { groups, grants, events, ids, agents } = await setup()
    const result = await migrateLegacyTeamLeadGrants({
      groups,
      teamLeadGrants: grants,
      getAgent: agentId => agents.get(agentId),
      clock: { now: () => 10_000 },
      ids,
      events,
    })
    expect(result).toEqual({ created: 1, skipped: 0 })
    expect(await grants.listByTeam('team-legacy')).toMatchObject([{
      leaderAgentId: 'secretary-a',
      permissions: expect.arrayContaining(['team.delegate_task']),
      createdBy: 'owner',
    }])
    expect((await events.readAfter(null)).events[0]?.event.type).toBe('team_lead_grant.changed')
  })

  it('does not replace an existing active grant', async () => {
    const { groups, grants, events, ids, agents } = await setup()
    await grants.save({
      id: 'lead-existing', schema: 1, scope: { kind: 'team', teamGroupId: 'team-legacy' },
      leaderAgentId: 'secretary-a', permissions: ['team.delegate_task'], maxDelegationDepth: 1, maxFanout: 3,
      createdBy: 'owner', createdAt: 9_000,
    })
    const result = await migrateLegacyTeamLeadGrants({
      groups,
      teamLeadGrants: grants,
      getAgent: agentId => agents.get(agentId),
      clock: { now: () => 10_000 },
      ids,
      events,
    })
    expect(result).toEqual({ created: 0, skipped: 1 })
    expect(await grants.listByTeam('team-legacy')).toHaveLength(1)
  })
})
