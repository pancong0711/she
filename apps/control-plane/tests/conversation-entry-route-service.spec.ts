import { describe, expect, it } from 'vitest'
import { InMemoryConversationEntryRouteRepository } from '@she/control'
import type { AgentInstanceView } from '@she/protocol'
import { ConversationEntryRouteService } from '../src/conversation-entry-route-service.js'

function agent(id: string, profile: AgentInstanceView['capabilityProfile'], role: AgentInstanceView['agentRole'] = 'worker'): AgentInstanceView {
  return {
    id,
    displayName: id,
    kind: 'dsh',
    adapterId: 'dsh',
    runtime: 'sandbox',
    health: 'healthy',
    enabled: true,
    agentRole: role,
    capabilities: [],
    ...(profile === undefined ? {} : { capabilityProfile: profile }),
  }
}

function setup() {
  const routes = new InMemoryConversationEntryRouteRepository()
  const agents = new Map<string, AgentInstanceView>([
    ['direct', agent('direct', {
      canExecute: true,
      canBeEntry: true,
      canCoordinate: false,
      teamTools: 'none',
      source: 'probe',
    })],
    ['coordinator', agent('coordinator', {
      canExecute: true,
      canBeEntry: true,
      canCoordinate: true,
      teamTools: 'full',
      source: 'probe',
    }, 'secretary')],
  ])
  let now = 1_000
  let seq = 0
  const service = new ConversationEntryRouteService({
    routes,
    clock: { now: () => now },
    ids: { next: prefix => `${prefix}-${String(++seq)}` },
    getAgent: async id => agents.get(id),
  })
  return { service, routes, advance: (ms: number) => { now += ms } }
}

describe('ConversationEntryRouteService', () => {
  it('creates an upsertable direct route and enforces profile capability', async () => {
    const { service } = setup()
    const route = await service.upsert({
      connectorId: 'connector-a',
      platformUserId: 'user-a',
      conversationId: 'conversation-a',
      entryAgentId: 'direct',
      mode: 'direct',
    })
    expect(route).toMatchObject({ entryAgentId: 'direct', mode: 'direct' })
    const updated = await service.upsert({
      connectorId: 'connector-a',
      platformUserId: 'user-a',
      conversationId: 'conversation-a',
      entryAgentId: 'coordinator',
      mode: 'team-coordinator',
    })
    expect(updated.id).toBe(route.id)
    expect(updated.entryAgentId).toBe('coordinator')
    await expect(service.upsert({
      connectorId: 'connector-a',
      platformUserId: 'user-b',
      conversationId: 'conversation-b',
      entryAgentId: 'direct',
      mode: 'team-coordinator',
    })).rejects.toMatchObject({ code: 'conflict' })
  })


  it('requires the active Team Coordinator for team-coordinator routes', async () => {
    const routes = new InMemoryConversationEntryRouteRepository()
    const coordinator = agent('coordinator', {
      canExecute: true,
      canBeEntry: true,
      canCoordinate: true,
      teamTools: 'full',
      source: 'probe',
    }, 'secretary')
    const service = new ConversationEntryRouteService({
      routes,
      clock: { now: () => 1_000 },
      ids: { next: prefix => `${prefix}-1` },
      getAgent: async () => coordinator,
      assertTeamCoordinator: async (_connectorId, agentId) => {
        if (agentId !== 'active-coordinator') throw Object.assign(new Error('not the active Team Coordinator'), { code: 'conflict' })
      },
    })
    await expect(service.upsert({
      connectorId: 'connector-a',
      platformUserId: 'owner-a',
      conversationId: 'conversation-a',
      entryAgentId: 'coordinator',
      mode: 'team-coordinator',
    })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('rejects explicit routes when the owner-managed user grant does not cover them', async () => {
    const routes = new InMemoryConversationEntryRouteRepository()
    const agentRow = agent('direct', {
      canExecute: true,
      canBeEntry: true,
      canCoordinate: false,
      teamTools: 'none',
      source: 'probe',
    })
    const service = new ConversationEntryRouteService({
      routes,
      clock: { now: () => 1_000 },
      ids: { next: prefix => `${prefix}-1` },
      getAgent: async () => agentRow,
      authorizeUserAgent: async input => input.principalId === 'allowed'
        ? { allowed: true, reason: 'grant' }
        : { allowed: false, reason: 'missing grant' },
    })
    await expect(service.upsert({
      connectorId: 'connector-a',
      platformUserId: 'denied',
      conversationId: 'conversation-a',
      entryAgentId: 'direct',
    })).rejects.toMatchObject({ code: 'forbidden' })
    await expect(service.upsert({
      connectorId: 'connector-a',
      platformUserId: 'allowed',
      conversationId: 'conversation-a',
      entryAgentId: 'direct',
    })).resolves.toMatchObject({ entryAgentId: 'direct' })
  })

  it('finds and deletes routes by stable route id', async () => {
    const { service } = setup()
    const created = await service.upsert({
      connectorId: 'connector-a',
      platformUserId: 'user-a',
      conversationId: 'conversation-a',
      entryAgentId: 'direct',
    })
    await expect(service.find('connector-a', 'user-a', 'conversation-a')).resolves.toMatchObject({ id: created.id })
    await expect(service.delete(created.id)).resolves.toBe(true)
    await expect(service.find('connector-a', 'user-a', 'conversation-a')).resolves.toBeUndefined()
  })
})
