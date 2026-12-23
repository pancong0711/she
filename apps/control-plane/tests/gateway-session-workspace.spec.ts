import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentSessionPreferenceRepository,
  InMemoryAgentSessionRepository,
  InMemoryArtifactRepository,
  InMemoryConversationBindingRepository,
  InMemoryConversationRouteRepository,
  InMemoryEventStore,
  InMemoryTaskRepository,
  InMemoryTaskRequestStore,
  InMemoryTopicAgentSessionPreferenceRepository,
  InMemoryTopicRepository,
  SequentialIdGenerator,
  SystemClock,
  TaskService,
  TopicManagementService,
} from '@she/control'
import type { AgentInstanceView, GatewayCommandInvocation } from '@she/protocol'
import { ConversationRouteService } from '../src/conversation-route-service.js'
import { GatewaySessionCommandService } from '../src/gateway-session-commands.js'
import type { GatewayMessageRoute } from '../src/command-service.js'

const worker: AgentInstanceView = {
  id: 'worker-1',
  displayName: 'Worker 1',
  kind: 'qoder',
  adapterId: 'qoder',
  runtime: 'sandbox',
  sandboxName: 'sbx-worker',
  health: 'healthy',
  enabled: true,
  capabilities: ['agent.prompt'],
}

function command(
  actorId: string,
  requestId: string,
  connectorId = 'conn-owner',
  conversationId = 'chat-no-topic',
): GatewayCommandInvocation {
  return {
    kind: 'command',
    requestId,
    actor: { id: actorId, kind: 'user' },
    connectorId,
    conversation: { id: conversationId, kind: 'dm' },
    rawCommand: '/session new',
  }
}

async function harness(accessKind: 'owner' | 'user' = 'owner') {
  const clock = new SystemClock()
  const ids = new SequentialIdGenerator()
  const topics = new InMemoryTopicRepository()
  const tasks = new InMemoryTaskRepository()
  const artifacts = new InMemoryArtifactRepository()
  const requests = new InMemoryTaskRequestStore()
  const bindings = new InMemoryConversationBindingRepository()
  const sessions = new InMemoryAgentSessionRepository()
  const preferences = new InMemoryTopicAgentSessionPreferenceRepository()
  const sessionPreferences = new InMemoryAgentSessionPreferenceRepository()
  const routeRepo = new InMemoryConversationRouteRepository()
  const events = new InMemoryEventStore()
  const commands = new TaskService({ clock, ids, topics, tasks, artifacts, requests, events })
  const getAgent = async (agentId: string) => agentId === worker.id ? worker : undefined
  const ensureUnfiledTopicId = async (): Promise<string> => {
    const existing = await topics.get('topic-system-unfiled')
    if (existing !== undefined) return existing.id
    await topics.save({
      id: 'topic-system-unfiled',
      conversationKey: '__unfiled__',
      displayNo: null,
      title: '未归类',
      workspaceKey: 'default',
      status: 'active',
      activeTaskId: null,
      createdAt: clock.now(),
      updatedAt: clock.now(),
      lastActiveAt: clock.now(),
    })
    return 'topic-system-unfiled'
  }
  const workspaceIdForTopicId = async (topicId: string): Promise<string | undefined> =>
    await topics.get(topicId) === undefined ? undefined : `workspace-legacy-${topicId}`
  const topicManagement = new TopicManagementService({
    clock,
    ids,
    topics,
    tasks,
    bindings,
    sessions,
    topicSessionPreferences: preferences,
    events,
  })
  const routes = new ConversationRouteService({
    routes: routeRepo,
    topics,
    sessions,
    getAgent,
    clock,
    ids,
    events,
    workspaceIdForTopicId,
    ensureUnfiledTopicId,
  })
  const userConversationKey = 'connector:conn-1:user:user-a:conversation:chat-no-topic'
  const resolveBoundRoute = async (_invocation: GatewayCommandInvocation): Promise<GatewayMessageRoute | undefined> => accessKind === 'user'
    ? {
        agentId: worker.id,
        connectorId: 'conn-1',
        conversationKey: userConversationKey,
        routeId: 'connector:conn-1',
        access: { kind: 'user', principalId: 'user-a', connectorId: 'conn-1', boundAgentId: worker.id },
      }
    : {
        agentId: worker.id,
        connectorId: 'conn-owner',
        conversationKey: 'chat-no-topic',
        routeId: 'connector:conn-owner',
        access: { kind: 'owner', principalId: 'owner-1', connectorId: 'conn-owner' },
      }
  const service = new GatewaySessionCommandService({
    clock,
    ids,
    events,
    topics,
    sessions,
    sessionPreferences,
    preferences,
    routes,
    topicManagement,
    connectors: () => [],
    resolveBoundRoute,
    authorizeOwner: async () => undefined,
    getAgent,
    workspaceIdForTopicId,
    ensureUnfiledTopicId,
  })
  return {
    clock, topics, sessions, sessionPreferences, preferences, routeRepo, routes,
    topicManagement, service, userConversationKey,
  }
}

describe('GatewaySessionCommandService without a Topic', () => {
  it('creates, lists, uses and resumes sessions using the hidden unfiled Topic plus Workspace scope', async () => {
    const setup = await harness()
    const first = await setup.service.create(command('owner-1', 'req-create-1'))
    expect(first).toMatchObject({
      topicId: 'topic-system-unfiled',
      workspaceId: 'workspace-legacy-topic-system-unfiled',
      agentId: worker.id,
      state: 'idle',
      preferred: true,
    })
    expect(await setup.routeRepo.get('conn-owner', 'chat-no-topic')).toMatchObject({
      topicId: 'topic-system-unfiled',
      workspaceId: 'workspace-legacy-topic-system-unfiled',
      activeAgentId: worker.id,
      activeAgentSessionId: first.sessionId,
    })
    expect(await setup.topics.get('topic-system-unfiled')).toMatchObject({ conversationKey: '__unfiled__' })

    const second = await setup.service.create(command('owner-1', 'req-create-2'))
    expect(second.sessionId).not.toBe(first.sessionId)
    expect(second.workspaceId).toBe(first.workspaceId)

    const listed = await setup.service.list(command('owner-1', 'req-list'))
    expect(listed).toMatchObject({
      topicId: 'topic-system-unfiled',
      workspaceId: 'workspace-legacy-topic-system-unfiled',
      agentId: worker.id,
      preferredSessionId: second.sessionId,
    })
    expect(listed.sessions.map(session => session.sessionId).sort()).toEqual([first.sessionId, second.sessionId].sort())

    const used = await setup.service.use(command('owner-1', 'req-use'), first.sessionId)
    expect(used).toMatchObject({ sessionId: first.sessionId, preferred: true })
    expect((await setup.routeRepo.get('conn-owner', 'chat-no-topic'))?.activeAgentSessionId).toBe(first.sessionId)

    await setup.topicManagement.closeSession(first.sessionId)
    const resumed = await setup.service.resume(command('owner-1', 'req-resume'), first.sessionId)
    expect(resumed).toMatchObject({ sessionId: first.sessionId, state: 'idle', preferred: true })

    // Topic is a soft label: archiving the hidden placeholder does not block
    // an already-created ConversationRoute from resolving its Agent.
    const unfiled = await setup.topics.get('topic-system-unfiled')
    await setup.topics.save({ ...unfiled!, status: 'archived', updatedAt: setup.clock.now() })
    await expect(setup.routes.resolve('conn-owner', 'chat-no-topic')).resolves.toMatchObject({
      activeAgentId: worker.id,
      workspaceId: 'workspace-legacy-topic-system-unfiled',
    })
  })

  it('uses a principal-scoped ConversationRoute for user connectors without a Topic', async () => {
    const setup = await harness('user')
    const created = await setup.service.create(command('user-a', 'req-user-create', 'conn-1'))
    expect(created).toMatchObject({
      topicId: 'topic-system-unfiled',
      workspaceId: 'workspace-legacy-topic-system-unfiled',
      agentId: worker.id,
      preferred: true,
    })
    expect(await setup.routeRepo.get('conn-1', setup.userConversationKey)).toMatchObject({
      topicId: 'topic-system-unfiled',
      workspaceId: 'workspace-legacy-topic-system-unfiled',
      activeAgentId: worker.id,
      activeAgentSessionId: created.sessionId,
    })
    expect(await setup.routeRepo.get('conn-1', 'chat-no-topic')).toBeUndefined()
    expect((await setup.sessionPreferences.get(worker.id, 'workspace-legacy-topic-system-unfiled'))?.sessionId)
      .toBe(created.sessionId)
    expect((await setup.preferences.get('topic-system-unfiled', worker.id))?.sessionId).toBe(created.sessionId)

    const listed = await setup.service.list(command('user-a', 'req-user-list', 'conn-1'))
    expect(listed.sessions).toEqual([expect.objectContaining({ sessionId: created.sessionId, preferred: true })])
    const resumed = await setup.service.resume(command('user-a', 'req-user-resume', 'conn-1'), created.sessionId)
    expect(resumed.sessionId).toBe(created.sessionId)
  })
})
