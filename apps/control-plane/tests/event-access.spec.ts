import { describe, expect, it } from 'vitest'
import { createEventStreamAccess, type EventAccessDeps, type EventAccessRoute, type EventAccessTask } from '../src/event-access.js'
import type { ControlPlaneAuthContext } from '../src/server.js'

const alice: ControlPlaneAuthContext = { kind: 'connector', connectorId: 'feishu-1', principalId: 'alice' }
const owner: ControlPlaneAuthContext = { kind: 'owner' }

function deps(options: {
  readonly extraRoutes?: readonly EventAccessRoute[]
  readonly extraTasks?: readonly EventAccessTask[]
} = {}): EventAccessDeps {
  const tasks = new Map<string, EventAccessTask>()
  tasks.set('task-root', {
    id: 'task-root', topicId: 'topic-a', workspaceId: 'ws-a', teamGroupId: 'team-a',
    agentId: 'agent-root', agentSessionId: 'session-root',
  })
  tasks.set('task-child', {
    id: 'task-child', topicId: 'topic-child', workspaceId: 'ws-a', teamGroupId: 'team-a',
    agentId: 'agent-worker', agentSessionId: 'session-worker',
    parentTaskId: 'task-root', rootTaskId: 'task-root',
  })
  tasks.set('task-other-workspace', {
    id: 'task-other-workspace', topicId: 'topic-a', workspaceId: 'ws-b', teamGroupId: 'team-b',
    agentId: 'agent-other', agentSessionId: 'session-other',
  })
  tasks.set('task-team-only', {
    id: 'task-team-only', topicId: 'topic-hidden', teamGroupId: 'team-a',
    agentId: 'agent-worker', agentSessionId: null,
  })
  tasks.set('task-legacy-topic', {
    id: 'task-legacy-topic', topicId: 'topic-a',
    agentId: 'agent-root', agentSessionId: null,
  })
  for (const task of options.extraTasks ?? []) tasks.set(task.id, task)
  const routes: EventAccessRoute[] = [{
    connectorId: 'feishu-1',
    conversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
    topicId: 'topic-a',
    workspaceId: 'ws-a',
    activeAgentId: 'agent-root',
    activeAgentSessionId: 'session-root',
  }, ...(options.extraRoutes ?? [])]
  return {
    entryRoutes: {
      listByConnector: async connectorId => connectorId === 'feishu-1'
        ? [{ connectorId, platformUserId: 'alice', topicId: 'topic-a' }]
        : [],
    },
    routes: {
      get: async (connectorId, conversationKey) =>
        routes.find(route => route.connectorId === connectorId && route.conversationKey === conversationKey),
      listAll: async () => routes,
    },
    tasks: { get: async id => tasks.get(id) },
    sessions: {
      get: async id => id === 'session-root'
        ? { id, topicId: 'topic-a', workspaceId: 'ws-a', agentId: 'agent-root' }
        : undefined,
    },
    connectors: () => [{ id: 'feishu-1', groupId: 'team-a', ownerPlatformUserId: 'owner-1' }],
  }
}

describe('event access hard-scope authorization', () => {
  it('authorizes owner tokens for every event and connector tokens by route/session', async () => {
    const access = createEventStreamAccess(deps())
    await expect(access.eventAuthorization(owner, { taskId: 'task-other-workspace', topicId: 'topic-a' })).resolves.toBe(true)
    await expect(access.eventAuthorization(alice, { taskId: 'task-root', topicId: 'topic-a' })).resolves.toBe(true)
  })

  it('authorizes Team child tasks through the TaskTree instead of requiring the child session on the route', async () => {
    const access = createEventStreamAccess(deps())
    await expect(access.eventAuthorization(alice, {
      taskId: 'task-child', topicId: 'topic-child', workspaceId: 'ws-a', teamGroupId: 'team-a',
    })).resolves.toBe(true)
  })

  it('does not let a shared Topic label authorize a task in another Workspace/Team/Session', async () => {
    const access = createEventStreamAccess(deps())
    await expect(access.eventAuthorization(alice, {
      taskId: 'task-other-workspace', topicId: 'topic-a', workspaceId: 'ws-b', teamGroupId: 'team-b',
    })).resolves.toBe(false)
  })

  it('authorizes TeamGroup-scoped and legacy unfiled events by their hard/legacy ownership', async () => {
    const access = createEventStreamAccess(deps())
    await expect(access.eventAuthorization(alice, {
      taskId: 'task-team-only', topicId: 'topic-hidden', teamGroupId: 'team-a',
    })).resolves.toBe(true)
    // Legacy rows without Workspace/Team/Session still fall back to Topic ownership.
    await expect(access.eventAuthorization(alice, { taskId: 'task-legacy-topic', topicId: 'topic-a' })).resolves.toBe(true)
    // Another user's legacy Topic is not visible.
    await expect(access.eventAuthorization(alice, { topicId: 'topic-other' })).resolves.toBe(false)
  })

  it('parses Workspace/Team/Session stream filters and keeps redaction for unscoped connector tokens', async () => {
    const access = createEventStreamAccess(deps())
    const url = new URL('http://localhost/v1/events?workspaceId=ws-a&teamGroupId=team-a&agentSessionId=session-root')
    const scope = access.eventScopeFor({ kind: 'connector', connectorId: 'feishu-1' }, url)
    expect([...scope.workspaceIds ?? []]).toEqual(['ws-a'])
    expect([...scope.teamGroupIds ?? []]).toEqual(['team-a'])
    expect([...scope.agentSessionIds ?? []]).toEqual(['session-root'])
    expect(scope.redactUserMessageText).toBe(true)
  })

  it('stamps connector/principal/conversation metadata from the authoritative route for task-less events', async () => {
    const access = createEventStreamAccess(deps())
    // Standalone approvals have no task row, so the unique route remains the
    // only available compatibility correlation.
    await expect(access.eventScopeMetadata(alice, { agentSessionId: 'session-root' })).resolves.toMatchObject({
      connectorId: 'feishu-1',
      principalId: 'alice',
      conversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
    })
  })

  it('prefers persisted task origin and fails closed when shared routes are ambiguous', async () => {
    const access = createEventStreamAccess(deps({
      extraRoutes: [{
        connectorId: 'feishu-1',
        conversationKey: 'connector:feishu-1:user:alice:conversation:chat-2',
        topicId: 'topic-a',
        workspaceId: 'ws-a',
        activeAgentId: 'agent-root',
        activeAgentSessionId: 'session-root',
      }],
      extraTasks: [{
        id: 'task-child-origin',
        topicId: 'topic-a',
        workspaceId: 'ws-a',
        teamGroupId: 'team-a',
        agentId: 'agent-worker',
        agentSessionId: 'session-worker',
        parentTaskId: 'task-root',
        rootTaskId: 'task-root',
        originConnectorId: 'feishu-1',
        originPrincipalId: 'alice',
        originConversationKey: 'connector:feishu-1:user:alice:conversation:chat-2',
      }, {
        id: 'task-child-inherited',
        topicId: 'topic-a',
        workspaceId: 'ws-a',
        teamGroupId: 'team-a',
        agentId: 'agent-worker',
        agentSessionId: 'session-worker',
        parentTaskId: 'task-child-origin',
        rootTaskId: 'task-root',
      }],
    }))

    // Approval/legacy event metadata for a Task always comes from the task's
    // immutable origin, even though both Feishu windows share the same Team,
    // Topic and AgentSession.
    await expect(access.eventScopeMetadata(alice, {
      taskId: 'task-child-origin', topicId: 'topic-a', teamGroupId: 'team-a',
    })).resolves.toEqual({
      connectorId: 'feishu-1',
      principalId: 'alice',
      conversationKey: 'connector:feishu-1:user:alice:conversation:chat-2',
    })

    // Origin fields are never relabelled from the receiving connector's auth
    // context; another connector observing a shared task still sees the true
    // creating connector/principal.
    await expect(access.eventScopeMetadata(
      { kind: 'connector', connectorId: 'feishu-2', principalId: 'bob' },
      { taskId: 'task-child-origin', topicId: 'topic-a' },
    )).resolves.toEqual({
      connectorId: 'feishu-1',
      principalId: 'alice',
      conversationKey: 'connector:feishu-1:user:alice:conversation:chat-2',
    })

    // A child row without its own origin inherits the immutable ancestor
    // origin instead of falling back to the route table.
    await expect(access.eventScopeMetadata(alice, {
      taskId: 'task-child-inherited', topicId: 'topic-a',
    })).resolves.toEqual({
      connectorId: 'feishu-1',
      principalId: 'alice',
      conversationKey: 'connector:feishu-1:user:alice:conversation:chat-2',
    })

    // An origin-less persisted task must fail closed even when the route is
    // unique: PWA/background tasks share Workspace/Agent/Session with connector
    // routes and must not inherit a Feishu conversationKey.
    await expect(access.eventScopeMetadata(alice, {
      taskId: 'task-root', topicId: 'topic-a', workspaceId: 'ws-a', agentSessionId: 'session-root',
    })).resolves.toBeUndefined()
  })
})

describe('group-shared user connector event access', () => {
  it('authorizes allowlisted members on a shared group route and rejects others', async () => {
    const base = deps({
      extraRoutes: [{
        connectorId: 'feishu-users',
        conversationKey: 'oc_group',
        workspaceId: 'ws-group',
        activeAgentId: 'agent-root',
        activeAgentSessionId: 'session-group',
      }],
      extraTasks: [{
        id: 'task-group',
        workspaceId: 'ws-group',
        agentId: 'agent-root',
        agentSessionId: 'session-group',
      }],
    })
    const access = createEventStreamAccess({
      ...base,
      connectors: () => [{
        id: 'feishu-users',
        accessRole: 'user',
        accessMode: 'allowlist',
        allowedPlatformUserIds: ['alice'],
        groupConversationMode: 'shared',
      }],
    })
    const aliceToken: ControlPlaneAuthContext = { kind: 'connector', connectorId: 'feishu-users', principalId: 'alice' }
    const bobToken: ControlPlaneAuthContext = { kind: 'connector', connectorId: 'feishu-users', principalId: 'bob' }
    await expect(access.eventAuthorization(aliceToken, { agentSessionId: 'session-group' })).resolves.toBe(true)
    await expect(access.eventAuthorization(aliceToken, { taskId: 'task-group' })).resolves.toBe(true)
    await expect(access.eventAuthorization(bobToken, { agentSessionId: 'session-group' })).resolves.toBe(false)
    await expect(access.eventAuthorization(bobToken, { taskId: 'task-group' })).resolves.toBe(false)
  })

  it('keeps private principal-scoped routes restricted to their owner principal', async () => {
    const base = deps()
    const access = createEventStreamAccess({
      ...base,
      connectors: () => [{
        id: 'feishu-1',
        accessRole: 'user',
        accessMode: 'allowlist',
        allowedPlatformUserIds: ['alice', 'bob'],
        groupConversationMode: 'shared',
      }],
    })
    const bobToken: ControlPlaneAuthContext = { kind: 'connector', connectorId: 'feishu-1', principalId: 'bob' }
    await expect(access.eventAuthorization(bobToken, { agentSessionId: 'session-root' })).resolves.toBe(false)
  })
})
