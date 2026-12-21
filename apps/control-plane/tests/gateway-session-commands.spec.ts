import { describe, expect, it } from 'vitest'
import {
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
  TopicManagementError,
  TopicManagementService,
} from '@she/control'
import type { AgentInstanceView, GatewayCommandInvocation } from '@she/protocol'
import { ConversationRouteService } from '../src/conversation-route-service.js'
import { GatewaySessionCommandService } from '../src/gateway-session-commands.js'
import { TaskSubmissionService } from '../src/task-submission-service.js'
import type { GatewayAccessContext } from '../src/gateway-principal-resolver.js'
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
  agentRole: 'worker',
  capabilities: ['agent.prompt'],
}

function command(input: {
  readonly text: string
  readonly actorId: string
  readonly connectorId?: string
  readonly conversationId?: string
  readonly requestId: string
}): GatewayCommandInvocation {
  return {
    kind: 'command',
    requestId: input.requestId,
    actor: { id: input.actorId, kind: 'user' },
    conversation: { id: input.conversationId ?? 'chat-1', kind: 'dm' },
    rawCommand: input.text,
    ...(input.connectorId === undefined ? {} : { connectorId: input.connectorId }),
  }
}

function harness() {
  const clock = new SystemClock()
  const ids = new SequentialIdGenerator()
  const topics = new InMemoryTopicRepository()
  const tasks = new InMemoryTaskRepository()
  const artifacts = new InMemoryArtifactRepository()
  const requests = new InMemoryTaskRequestStore()
  const bindings = new InMemoryConversationBindingRepository()
  const sessions = new InMemoryAgentSessionRepository()
  const preferences = new InMemoryTopicAgentSessionPreferenceRepository()
  const routeRepo = new InMemoryConversationRouteRepository()
  const events = new InMemoryEventStore()
  const commands = new TaskService({ clock, ids, topics, tasks, artifacts, requests, events })
  const getAgent = async (agentId: string) => agentId === worker.id ? worker : undefined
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
  })
  const taskSubmission = new TaskSubmissionService({
    commands,
    topics,
    tasks,
    sessions,
    preferences,
    topicManagement,
    getAgent,
    now: () => clock.now(),
    ids,
    events,
  })
  const ownerAuthorizations: string[] = []
  const userKeys = new Map<string, string>([
    ['user-a', 'connector:conn-1:user:user-a:conversation:chat-1'],
    ['user-b', 'connector:conn-1:user:user-b:conversation:chat-1'],
  ])
  const resolveBoundRoute = async (invocation: GatewayCommandInvocation): Promise<GatewayMessageRoute | undefined> => {
    const connectorId = invocation.connectorId?.trim()
    if (connectorId === undefined) return undefined
    if (connectorId === 'conn-owner') {
      const access: GatewayAccessContext = { kind: 'owner', principalId: invocation.actor.id, connectorId }
      return {
        agentId: worker.id,
        connectorId,
        conversationKey: invocation.conversation.id,
        routeId: `connector:${connectorId}`,
        access,
      }
    }
    const conversationKey = userKeys.get(invocation.actor.id)
    if (conversationKey === undefined) return undefined
    const access: GatewayAccessContext = {
      kind: 'user',
      principalId: invocation.actor.id,
      connectorId,
      boundAgentId: worker.id,
    }
    return {
      agentId: worker.id,
      connectorId,
      conversationKey,
      routeId: `connector:${connectorId}`,
      access,
    }
  }
  const service = new GatewaySessionCommandService({
    clock,
    ids,
    events,
    topics,
    sessions,
    preferences,
    routes,
    topicManagement,
    connectors: () => [],
    resolveBoundRoute,
    authorizeOwner: async (connectorId, actorId) => {
      ownerAuthorizations.push(`${connectorId ?? ''}:${actorId}`)
    },
    getAgent,
  })
  return {
    clock,
    topics,
    sessions,
    preferences,
    routeRepo,
    events,
    topicManagement,
    taskSubmission,
    service,
    ownerAuthorizations,
    userKeys,
  }
}

describe('GatewaySessionCommandService', () => {
  it('supports per-user session new/list/use without writing shared ConversationRoute', async () => {
    const setup = harness()
    const topicA = await setup.topicManagement.createTopic({
      title: 'User A',
      workspaceKey: 'workspace',
      conversationKey: setup.userKeys.get('user-a')!,
      defaultAgentId: worker.id,
    })
    const topicB = await setup.topicManagement.createTopic({
      title: 'User B',
      workspaceKey: 'workspace',
      conversationKey: setup.userKeys.get('user-b')!,
      defaultAgentId: worker.id,
    })

    const createdA = await setup.service.create(command({
      text: '/session new', actorId: 'user-a', connectorId: 'conn-1', requestId: 'req-a-create',
    }))
    expect(createdA).toMatchObject({
      topicId: topicA.id,
      agentId: worker.id,
      state: 'idle',
      preferred: true,
    })
    expect((await setup.preferences.get(topicA.id, worker.id))?.sessionId).toBe(createdA.sessionId)
    expect(await setup.routeRepo.get('conn-1', 'chat-1')).toBeUndefined()

    const createdB = await setup.service.create(command({
      text: '/session new', actorId: 'user-b', connectorId: 'conn-1', requestId: 'req-b-create',
    }))
    expect(createdB.topicId).toBe(topicB.id)
    expect(createdB.sessionId).not.toBe(createdA.sessionId)

    const listedA = await setup.service.list(command({
      text: '/session', actorId: 'user-a', connectorId: 'conn-1', requestId: 'req-a-list',
    }))
    expect(listedA).toMatchObject({
      topicId: topicA.id,
      agentId: worker.id,
      preferredSessionId: createdA.sessionId,
    })
    expect(listedA.sessions).toEqual([expect.objectContaining({
      sessionId: createdA.sessionId,
      preferred: true,
    })])

    const secondA = await setup.service.create(command({
      text: '/session new', actorId: 'user-a', connectorId: 'conn-1', requestId: 'req-a-create-2',
    }))
    expect((await setup.preferences.get(topicA.id, worker.id))?.sessionId).toBe(secondA.sessionId)
    await setup.service.use(command({
      text: `/session use ${createdA.sessionId}`, actorId: 'user-a', connectorId: 'conn-1', requestId: 'req-a-use',
    }), createdA.sessionId)
    expect((await setup.preferences.get(topicA.id, worker.id))?.sessionId).toBe(createdA.sessionId)

    await expect(setup.service.use(command({
      text: `/session use ${createdA.sessionId}`, actorId: 'user-b', connectorId: 'conn-1', requestId: 'req-b-steal',
    }), createdA.sessionId)).rejects.toBeInstanceOf(TopicManagementError)
    expect((await setup.preferences.get(topicB.id, worker.id))?.sessionId).toBe(createdB.sessionId)

    const nextA = await setup.taskSubmission.submit({
      conversationKey: setup.userKeys.get('user-a')!,
      workspaceKey: 'workspace',
      request: 'next message after session new',
      agentId: worker.id,
      sessionMode: 'reuse',
    })
    expect(nextA.agentSessionId).toBe(createdA.sessionId)

    expect(setup.ownerAuthorizations).toEqual([])
    const audits = (await setup.events.readAfter(null)).events
      .filter(item => item.event.type === 'agent_session.command')
    expect(audits).toHaveLength(5)
    expect(audits[0]?.event.payload).toMatchObject({
      action: 'create',
      sessionId: createdA.sessionId,
      topicId: topicA.id,
      agentId: worker.id,
      connectorId: 'conn-1',
      principalId: 'user-a',
      accessKind: 'user',
      conversationKey: setup.userKeys.get('user-a'),
    })
  })

  it('keeps owner ConversationRoute selection while still creating idle sessions', async () => {
    const setup = harness()
    const topic = await setup.topicManagement.createTopic({
      title: 'Owner chat',
      workspaceKey: 'workspace',
      conversationKey: 'chat-owner',
      defaultAgentId: worker.id,
    })
    const created = await setup.service.create(command({
      text: '/session new',
      actorId: 'owner-1',
      connectorId: 'conn-owner',
      conversationId: 'chat-owner',
      requestId: 'req-owner-create',
    }))
    expect(created).toMatchObject({ topicId: topic.id, state: 'idle', preferred: true })
    await expect(setup.routeRepo.get('conn-owner', 'chat-owner')).resolves.toMatchObject({
      topicId: topic.id,
      activeAgentId: worker.id,
      activeAgentSessionId: created.sessionId,
    })
    expect(await setup.preferences.get(topic.id, worker.id)).toBeUndefined()
    expect(setup.ownerAuthorizations).toEqual(['conn-owner:owner-1'])

    const listed = await setup.service.list(command({
      text: '/session',
      actorId: 'owner-1',
      connectorId: 'conn-owner',
      conversationId: 'chat-owner',
      requestId: 'req-owner-list',
    }))
    expect(listed.preferredSessionId).toBe(created.sessionId)
  })

  it('never resolves a user session from another user scoped conversation key', async () => {
    const setup = harness()
    await setup.topicManagement.createTopic({
      title: 'User A only',
      workspaceKey: 'workspace',
      conversationKey: setup.userKeys.get('user-a')!,
      defaultAgentId: worker.id,
    })
    const listedB = await setup.service.list(command({
      text: '/session', actorId: 'user-b', connectorId: 'conn-1', requestId: 'req-b-list-empty',
    }))
    expect(listedB.topicId).toBeUndefined()
    expect(listedB.sessions).toEqual([])
  })
})
