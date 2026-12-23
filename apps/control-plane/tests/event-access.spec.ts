import { describe, expect, it } from 'vitest'
import { createEventStreamAccess, type EventAccessDeps } from '../src/event-access.js'
import type { ControlPlaneAuthContext } from '../src/server.js'

const alice: ControlPlaneAuthContext = { kind: 'connector', connectorId: 'feishu-1', principalId: 'alice' }
const owner: ControlPlaneAuthContext = { kind: 'owner' }

function deps(): EventAccessDeps {
  const tasks = new Map<string, NonNullable<EventAccessDeps['tasks']> extends { get(id: string): Promise<infer T> } ? NonNullable<T> : never>()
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
  const routes = [{
    connectorId: 'feishu-1',
    conversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
    topicId: 'topic-a',
    workspaceId: 'ws-a',
    activeAgentId: 'agent-root',
    activeAgentSessionId: 'session-root',
  }]
  return {
    topics: {
      get: async id => id === 'topic-a'
        ? { id, conversationKey: 'connector:feishu-1:user:alice:conversation:chat-1' }
        : id === 'topic-other'
          ? { id, conversationKey: 'connector:feishu-1:user:bob:conversation:chat-2' }
          : undefined,
    },
    entryRoutes: {
      listByConnector: async connectorId => connectorId === 'feishu-1'
        ? [{ connectorId, platformUserId: 'alice', topicId: 'topic-a' }]
        : [],
    },
    routes: {
      get: async (connectorId, conversationKey) => connectorId === 'feishu-1'
        && conversationKey === routes[0]!.conversationKey
        ? routes[0]
        : undefined,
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

  it('stamps connector/principal/conversation metadata from the authoritative route', async () => {
    const access = createEventStreamAccess(deps())
    await expect(access.eventScopeMetadata(alice, { taskId: 'task-root', topicId: 'topic-a' })).resolves.toMatchObject({
      connectorId: 'feishu-1',
      principalId: 'alice',
      conversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
    })
  })
})
