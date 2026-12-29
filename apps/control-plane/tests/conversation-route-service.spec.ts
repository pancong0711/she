import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentSessionRepository,
  InMemoryConversationRouteRepository,
  InMemoryEventStore,
  InMemoryTopicRepository,
  SequentialIdGenerator,
} from '@she/control'
import type { AgentInstanceView } from '@she/protocol'
import { ConversationRouteService } from '../src/conversation-route-service.js'

const NOW = 10_000

function agent(id: string, overrides: Partial<AgentInstanceView> = {}): AgentInstanceView {
  return {
    id,
    displayName: id,
    kind: 'opencode',
    adapterId: 'opencode',
    runtime: 'sandbox',
    health: 'healthy',
    enabled: true,
    capabilities: ['agent.prompt'],
    ...overrides,
  }
}

async function harness() {
  const topics = new InMemoryTopicRepository()
  const sessions = new InMemoryAgentSessionRepository()
  const routes = new InMemoryConversationRouteRepository()
  const events = new InMemoryEventStore()
  const ids = new SequentialIdGenerator()
  const agents = new Map<string, AgentInstanceView>([
    ['agent-a', agent('agent-a')],
    ['agent-b', agent('agent-b')],
    ['agent-offline', agent('agent-offline', { enabled: false })],
  ])
  const service = new ConversationRouteService({
    routes,
    topics,
    sessions,
    getAgent: agentId => agents.get(agentId),
    clock: { now: () => NOW },
    ids,
    events,
    workspaceIdForTopicId: async topicId => `workspace-legacy-${topicId}`,
  })
  await topics.save({
    id: 'topic-1',
    title: 'Topic',
    status: 'active',
    createdAt: NOW,
    updatedAt: NOW,
    lastActiveAt: NOW,
  })
  await sessions.save({
    id: 'session-a',
    topicId: 'topic-1',
    agentId: 'agent-a',
    adapterId: 'opencode',
    workspaceKey: 'default',
    state: 'ready',
    createdAt: NOW,
    updatedAt: NOW,
  })
  return { topics, sessions, routes, events, ids, agents, service }
}

describe('ConversationRouteService', () => {
  it('switches the active Agent for one conversation and records an audit event', async () => {
    const { service, routes, events } = await harness()
    const route = await service.switch('feishu-owner', 'chat-1', {
      topicId: 'topic-1',
      agentId: 'agent-a',
      agentSessionId: 'session-a',
    })
    expect(route).toMatchObject({
      connectorId: 'feishu-owner',
      conversationKey: 'chat-1',
      topicId: 'topic-1',
      workspaceId: 'workspace-legacy-topic-1',
      activeAgentId: 'agent-a',
      activeAgentSessionId: 'session-a',
      selectedBy: { kind: 'user' },
    })
    expect(await routes.get('feishu-owner', 'chat-1')).toMatchObject({ activeAgentId: 'agent-a' })
    expect((await events.readAfter(null)).events).toMatchObject([
      { event: { aggregateType: 'conversation_route', type: 'conversation_route.changed' } },
    ])
  })

  it('clears the previous session when switching to another Agent', async () => {
    const { service } = await harness()
    await service.switch(undefined, 'chat-1', {
      topicId: 'topic-1',
      agentId: 'agent-a',
      agentSessionId: 'session-a',
    })
    const switched = await service.switch(undefined, 'chat-1', { agentId: 'agent-b' })
    expect(switched.activeAgentId).toBe('agent-b')
    expect(switched.activeAgentSessionId).toBeUndefined()
  })

  it('does not duplicate the audit event when the same route is remembered again', async () => {
    const { service, events } = await harness()
    const input = {
      conversationKey: 'chat-1',
      topicId: 'topic-1',
      agentId: 'agent-a',
      selectedBy: { kind: 'system' as const, id: 'gateway-message' },
    }
    await service.remember(input)
    await service.remember(input)
    expect((await events.readAfter(null)).events).toHaveLength(1)
  })

  it('fails closed when the routed Agent is disabled', async () => {
    const { service } = await harness()
    await service.remember({
      conversationKey: 'chat-1',
      topicId: 'topic-1',
      agentId: 'agent-offline',
      selectedBy: { kind: 'system' },
    })
    await expect(service.resolve(undefined, 'chat-1')).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringContaining('unavailable'),
    })
  })

  it('creates and resolves a Workspace-scoped route without a Topic label', async () => {
    const { service, routes } = await harness()
    const route = await service.switch('feishu-owner', 'chat-no-topic', {
      workspaceId: 'workspace-direct',
      agentId: 'agent-a',
    })
    expect(route).toMatchObject({
      connectorId: 'feishu-owner',
      conversationKey: 'chat-no-topic',
      workspaceId: 'workspace-direct',
      activeAgentId: 'agent-a',
    })
    expect(route.topicId).toBeUndefined()
    expect(await routes.get('feishu-owner', 'chat-no-topic')).toMatchObject({
      workspaceId: 'workspace-direct',
      activeAgentId: 'agent-a',
    })
    await expect(service.resolve('feishu-owner', 'chat-no-topic')).resolves.toMatchObject({
      workspaceId: 'workspace-direct',
      activeAgentId: 'agent-a',
    })
  })

  it('clears a Topic label while preserving Workspace, Agent and Session', async () => {
    const { service, routes } = await harness()
    await service.remember({
      conversationKey: 'chat-1',
      topicId: 'topic-1',
      workspaceId: 'workspace-legacy-topic-1',
      agentId: 'agent-a',
      agentSessionId: 'session-a',
      selectedBy: { kind: 'user' },
    })
    const cleared = await service.remember({
      conversationKey: 'chat-1',
      workspaceId: 'workspace-legacy-topic-1',
      agentId: 'agent-a',
      agentSessionId: 'session-a',
      selectedBy: { kind: 'user' },
    })
    expect(cleared.topicId).toBeUndefined()
    expect(cleared).toMatchObject({
      workspaceId: 'workspace-legacy-topic-1',
      activeAgentId: 'agent-a',
      activeAgentSessionId: 'session-a',
    })
    expect((await routes.get(undefined, 'chat-1'))?.topicId).toBeUndefined()
  })

  it('clears a Topic label via switch while preserving Workspace, Agent and active Session', async () => {
    const { service, routes } = await harness()
    await service.switch(undefined, 'chat-1', {
      topicId: 'topic-1',
      agentId: 'agent-a',
      agentSessionId: 'session-a',
    })
    const preserved = await service.switch(undefined, 'chat-1', { agentId: 'agent-a' })
    expect(preserved.topicId).toBe('topic-1')
    expect(preserved.activeAgentSessionId).toBe('session-a')

    const cleared = await service.switch(undefined, 'chat-1', { agentId: 'agent-a', topicId: null })
    expect(cleared.topicId).toBeUndefined()
    expect(cleared).toMatchObject({
      workspaceId: 'workspace-legacy-topic-1',
      activeAgentId: 'agent-a',
      activeAgentSessionId: 'session-a',
    })
    expect((await routes.get(undefined, 'chat-1'))?.topicId).toBeUndefined()
  })

  it('relabels a Topic on a Workspace-scoped route without dropping the active Session', async () => {
    const { service, sessions, topics } = await harness()
    await topics.save({
      id: 'topic-2',
      title: 'Topic two',
      status: 'active',
      createdAt: NOW,
      updatedAt: NOW,
      lastActiveAt: NOW,
    })
    await sessions.save({
      id: 'session-ws',
      topicId: 'topic-1',
      workspaceId: 'workspace-1',
      agentId: 'agent-a',
      adapterId: 'opencode',
      workspaceKey: 'workspace-1',
      state: 'ready',
      createdAt: NOW,
      updatedAt: NOW,
    })
    await service.switch(undefined, 'chat-1', {
      topicId: 'topic-1',
      workspaceId: 'workspace-1',
      agentId: 'agent-a',
      agentSessionId: 'session-ws',
    })
    const relabeled = await service.switch(undefined, 'chat-1', {
      topicId: 'topic-2',
      agentId: 'agent-a',
    })
    expect(relabeled).toMatchObject({
      topicId: 'topic-2',
      workspaceId: 'workspace-1',
      activeAgentId: 'agent-a',
      activeAgentSessionId: 'session-ws',
    })
  })

  it('rejects sessions that belong to another Agent', async () => {
    const { service } = await harness()
    await expect(service.switch(undefined, 'chat-1', {
      topicId: 'topic-1',
      agentId: 'agent-b',
      agentSessionId: 'session-a',
    })).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringContaining('belongs to agent-a'),
    })
  })
})
