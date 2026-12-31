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
  const sessionPreferences = new InMemoryAgentSessionPreferenceRepository()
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
    sessionPreferences,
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
  const userWorkspaces = new Map<string, string>([
    ['user-a', 'workspace-user-a'],
    ['user-b', 'workspace-user-b'],
  ])
  const resolveBoundRoute = async (invocation: GatewayCommandInvocation): Promise<GatewayMessageRoute | undefined> => {
    const connectorId = invocation.connectorId?.trim()
    if (connectorId === undefined) return undefined
    if (connectorId === 'conn-owner') {
      const access: GatewayAccessContext = { kind: 'owner', principalId: invocation.actor.id, connectorId }
      return {
        agentId: worker.id,
        workspaceId: 'workspace-owner',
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
      workspaceId: userWorkspaces.get(invocation.actor.id)!,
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
    sessionPreferences,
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
    sessionPreferences,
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
  it('supports per-user session new/list/use with principal-scoped Workspace routes', async () => {
    const setup = harness()

    const createdA = await setup.service.create(command({
      text: '/session new', actorId: 'user-a', connectorId: 'conn-1', requestId: 'req-a-create',
    }))
    expect(createdA).toMatchObject({
      workspaceId: 'workspace-user-a',
      agentId: worker.id,
      state: 'idle',
      preferred: true,
    })
    expect(createdA.topicId).toBeUndefined()
    expect((await setup.sessionPreferences.get(worker.id, 'workspace-user-a'))?.sessionId).toBe(createdA.sessionId)
    expect(await setup.routeRepo.get('conn-1', 'chat-1')).toBeUndefined()
    expect(await setup.routeRepo.get('conn-1', setup.userKeys.get('user-a')!)).toMatchObject({
      workspaceId: 'workspace-user-a',
      activeAgentId: worker.id,
      activeAgentSessionId: createdA.sessionId,
    })

    const createdB = await setup.service.create(command({
      text: '/session new', actorId: 'user-b', connectorId: 'conn-1', requestId: 'req-b-create',
    }))
    expect(createdB.workspaceId).toBe('workspace-user-b')
    expect(createdB.topicId).toBeUndefined()
    expect(createdB.sessionId).not.toBe(createdA.sessionId)

    const listedA = await setup.service.list(command({
      text: '/session', actorId: 'user-a', connectorId: 'conn-1', requestId: 'req-a-list',
    }))
    expect(listedA).toMatchObject({
      workspaceId: 'workspace-user-a',
      agentId: worker.id,
      preferredSessionId: createdA.sessionId,
    })
    expect(listedA.topicId).toBeUndefined()
    expect(listedA.sessions).toEqual([expect.objectContaining({
      sessionId: createdA.sessionId,
      preferred: true,
    })])

    const secondA = await setup.service.create(command({
      text: '/session new', actorId: 'user-a', connectorId: 'conn-1', requestId: 'req-a-create-2',
    }))
    expect((await setup.sessionPreferences.get(worker.id, 'workspace-user-a'))?.sessionId).toBe(secondA.sessionId)
    await setup.service.use(command({
      text: `/session use ${createdA.sessionId}`, actorId: 'user-a', connectorId: 'conn-1', requestId: 'req-a-use',
    }), createdA.sessionId)
    expect((await setup.sessionPreferences.get(worker.id, 'workspace-user-a'))?.sessionId).toBe(createdA.sessionId)

    await expect(setup.service.use(command({
      text: `/session use ${createdA.sessionId}`, actorId: 'user-b', connectorId: 'conn-1', requestId: 'req-b-steal',
    }), createdA.sessionId)).rejects.toBeInstanceOf(TopicManagementError)
    expect((await setup.sessionPreferences.get(worker.id, 'workspace-user-b'))?.sessionId).toBe(createdB.sessionId)

    const nextA = await setup.taskSubmission.submit({
      workspaceId: 'workspace-user-a',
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
      workspaceId: 'workspace-user-a',
      agentId: worker.id,
      connectorId: 'conn-1',
      principalId: 'user-a',
      accessKind: 'user',
      conversationKey: setup.userKeys.get('user-a'),
    })
  })

  it('does not write an invalid legacy Topic preference when selecting a relabeled Workspace session', async () => {
    const setup = harness()
    const created = await setup.service.create(command({
      text: '/session new', actorId: 'user-a', connectorId: 'conn-1', requestId: 'req-relabel-create',
    }))
    const topic = await setup.topicManagement.createTopic({
      title: 'Relabeled label',
      defaultAgentId: worker.id,
    })
    const conversationKey = setup.userKeys.get('user-a')!
    const route = await setup.routeRepo.get('conn-1', conversationKey)
    expect(route).toBeDefined()
    await setup.routeRepo.save({
      ...route!,
      topicId: topic.id,
      updatedAt: route!.updatedAt + 1,
    })

    await setup.service.use(command({
      text: `/session use ${created.sessionId}`,
      actorId: 'user-a',
      connectorId: 'conn-1',
      requestId: 'req-relabel-use',
    }), created.sessionId)

    // The session's Topic field is still undefined (created before /tag new).
    // The legacy Topic-keyed preference must be skipped because the DB trigger
    // requires the session's Topic to match the preference key.
    expect(await setup.preferences.get(topic.id, worker.id)).toBeUndefined()
    expect(await setup.sessionPreferences.get(worker.id, 'workspace-user-a')).toMatchObject({
      sessionId: created.sessionId,
    })
  })

  it('keeps owner ConversationRoute selection while still creating idle sessions', async () => {
    const setup = harness()
    const topic = await setup.topicManagement.createTopic({
      title: 'Owner chat label',
      defaultAgentId: worker.id,
    })
    await setup.routeRepo.save({
      connectorId: 'conn-owner',
      conversationKey: 'chat-owner',
      topicId: topic.id,
      workspaceId: 'workspace-owner',
      activeAgentId: worker.id,
      selectedBy: { kind: 'user', id: 'owner-1' },
      updatedAt: 1_000,
    })
    const created = await setup.service.create(command({
      text: '/session new',
      actorId: 'owner-1',
      connectorId: 'conn-owner',
      conversationId: 'chat-owner',
      requestId: 'req-owner-create',
    }))
    expect(created).toMatchObject({
      topicId: topic.id,
      workspaceId: 'workspace-owner',
      state: 'idle',
      preferred: true,
    })
    await expect(setup.routeRepo.get('conn-owner', 'chat-owner')).resolves.toMatchObject({
      topicId: topic.id,
      workspaceId: 'workspace-owner',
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

  it('shares one route and AgentSession for group-shared users on /session new', async () => {
    const setup = harness()
    // Simulate a user connector with groupConversationMode='shared': the bound
    // route key degenerates to connectorId+conversationId for both members and
    // the deterministic Workspace fallback is shared by the group.
    setup.userKeys.set('user-a', 'chat-group')
    setup.userKeys.set('user-b', 'chat-group')
    const sharedCommand = (requestId: string, actorId: string) => ({
      ...command({
        text: '/session new',
        actorId,
        connectorId: 'conn-1',
        conversationId: 'chat-group',
        requestId,
      }),
      conversation: { id: 'chat-group', kind: 'group' as const },
    })
    const createdA = await setup.service.create(sharedCommand('req-group-a-create', 'user-a'))
    expect(await setup.routeRepo.get('conn-1', 'chat-group')).toMatchObject({
      activeAgentId: worker.id,
      activeAgentSessionId: createdA.sessionId,
    })
    expect(await setup.routeRepo.get('conn-1', setup.userKeys.get('user-a')!)).toMatchObject({
      activeAgentSessionId: createdA.sessionId,
    })

    // Any allowlisted member may open a fresh session for the shared group.
    const createdB = await setup.service.create(sharedCommand('req-group-b-create', 'user-b'))
    expect(createdB.sessionId).not.toBe(createdA.sessionId)
    expect(await setup.routeRepo.get('conn-1', 'chat-group')).toMatchObject({
      activeAgentSessionId: createdB.sessionId,
    })

    // user-a immediately resolves the shared route created by user-b.
    const listedA = await setup.service.list({
      ...command({
        text: '/session',
        actorId: 'user-a',
        connectorId: 'conn-1',
        conversationId: 'chat-group',
        requestId: 'req-group-a-list',
      }),
      conversation: { id: 'chat-group', kind: 'group' as const },
    })
    expect(listedA.preferredSessionId).toBe(createdB.sessionId)
    expect(listedA.sessions.map(item => item.sessionId)).toEqual(
      expect.arrayContaining([createdA.sessionId, createdB.sessionId]),
    )
  })

  it('never resolves a user session from another user scoped Workspace', async () => {
    const setup = harness()
    await setup.service.create(command({
      text: '/session new', actorId: 'user-a', connectorId: 'conn-1', requestId: 'req-a-create',
    }))
    const listedB = await setup.service.list(command({
      text: '/session', actorId: 'user-b', connectorId: 'conn-1', requestId: 'req-b-list-empty',
    }))
    expect(listedB.workspaceId).toBe('workspace-user-b')
    expect(listedB.sessions).toEqual([])
  })
})
