import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { InMemoryEventStore } from '@she/control'
import { SheClient } from '@she/client'
import { PERMISSION_APPROVAL_FIXTURE } from '@she/protocol'
import { ControlPlaneServer } from '@she/control-plane'
import type { SheDomainEvent } from '@she/core'
import { ApprovalError } from '@she/approval'
import { ControlPlaneHttpError, domainErrorToHttp } from '../src/http/errors.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

function taskEvent(id: string, sequence: number, topicId = 'topic-1', text?: string): SheDomainEvent {
  if (text !== undefined) {
    return {
      eventId: id,
      aggregateType: 'task',
      aggregateId: `task-${sequence}`,
      type: 'task.user_message',
      occurredAt: 1_700_000_000_000 + sequence,
      payload: { taskId: `task-${sequence}`, topicId, text, agentId: 'worker-1' },
    }
  }
  return {
    eventId: id,
    aggregateType: 'task',
    aggregateId: `task-${sequence}`,
    type: 'task.enqueued',
    occurredAt: 1_700_000_000_000 + sequence,
    payload: { taskId: `task-${sequence}`, topicId, seq: sequence, priority: 'interactive', queuePosition: sequence },
  }
}

const handlers = {
  async command() { throw new Error('not used') },
  async message() { return { accepted: true, requestId: 'r' } },
  async interaction() { return { accepted: true, interactionId: 'i' } },
  async snapshot() { return { protocolVersion: 'gateway.v1' as const, generatedAt: 1, cursor: null, tasks: [] } },
}

async function server(store: InMemoryEventStore, options: Partial<ConstructorParameters<typeof ControlPlaneServer>[0]> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'she-events-audit-'))
  const socketPath = join(dir, 'control.sock')
  const instance = new ControlPlaneServer({
    socketPath,
    serverVersion: 'test',
    handlers,
    eventStore: store,
    eventPollIntervalMs: 5,
    heartbeatIntervalMs: 60_000,
    ...options,
  })
  await instance.start()
  cleanup.push(async () => {
    await instance.close()
    await rm(dir, { recursive: true, force: true })
  })
  return { socketPath }
}

describe('event stream audit fixes', () => {
  it('supports explicit tail=latest without replaying historical events', async () => {
    const store = new InMemoryEventStore()
    await store.append([taskEvent('evt-1', 1)])
    const { socketPath } = await server(store)
    const client = new SheClient({ socketPath, timeoutMs: 1_000 })
    const iterator = client.events({ tail: 'latest' })[Symbol.asyncIterator]()
    const pending = iterator.next()
    await new Promise(resolve => setTimeout(resolve, 40))
    await store.append([taskEvent('evt-2', 2)])
    const next = await pending
    expect(next.value).toMatchObject({ type: 'task', event: { cursor: 'evt:2', taskId: 'task-2' } })
    await iterator.return?.()
  })

  it('filters connector-scoped tokens by topic and redacts user text', async () => {
    const store = new InMemoryEventStore()
    await store.append([
      taskEvent('evt-other', 1, 'topic-2', 'secret for another topic'),
      taskEvent('evt-own', 2, 'topic-1', 'private user text'),
    ])
    const connectorToken = 'connector-scoped-token'
    const { socketPath } = await server(store, {
      token: 'owner-token',
      scopedTokens: [{ tokenHash: createHash('sha256').update(connectorToken).digest('hex'), connectorId: 'feishu-1' }],
      eventScopeFor: auth => auth.kind === 'connector'
        ? { topicIds: new Set(['topic-1']), redactUserMessageText: true }
        : undefined,
    })
    const connector = new SheClient({ socketPath, token: connectorToken, timeoutMs: 1_000 })
    const iterator = connector.events({ tail: 'earliest' })[Symbol.asyncIterator]()
    const first = await iterator.next()
    expect(first.value).toMatchObject({
      type: 'task',
      event: { cursor: 'evt:2', topicId: 'topic-1', type: 'user.message', text: '' },
    })
    await iterator.return?.()

    await expect(connector.health()).resolves.toMatchObject({ status: 'ok' })
    await expect(connector.topics()).rejects.toMatchObject({ code: 'forbidden' })
    await expect(connector.command({
      kind: 'command',
      requestId: 'req-cross-connector',
      connectorId: 'feishu-2',
      actor: { id: 'alice', kind: 'user' },
      conversation: { id: 'chat-1', kind: 'dm' },
      rawCommand: '/help',
    })).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('maps domain and HTTP errors instead of collapsing them to 500', () => {
    expect(domainErrorToHttp(new ControlPlaneHttpError(413, {
      code: 'invalid_request', message: 'too large', retryable: false,
    }))).toMatchObject({ status: 413, error: { code: 'invalid_request' } })
    expect(domainErrorToHttp(new ApprovalError('expired', 'approval expired')))
      .toMatchObject({ status: 409, error: { code: 'conflict' } })
    expect(domainErrorToHttp(new ApprovalError('invalid_decision', 'bad option')))
      .toMatchObject({ status: 400, error: { code: 'invalid_request' } })
  })

  it('authorizes topics dynamically for long-lived connector streams', async () => {
    const store = new InMemoryEventStore()
    const connectorToken = 'connector-dynamic-token'
    const { socketPath } = await server(store, {
      token: 'owner-token',
      scopedTokens: [{ tokenHash: createHash('sha256').update(connectorToken).digest('hex'), connectorId: 'feishu-1' }],
      eventScopeFor: () => ({ redactUserMessageText: false }),
      eventTopicAuthorization: async (_auth, topicId) => topicId === 'topic-dynamic',
    })
    const connector = new SheClient({ socketPath, token: connectorToken, timeoutMs: 1_000 })
    const iterator = connector.events({ tail: 'earliest' })[Symbol.asyncIterator]()
    const pending = iterator.next()
    await new Promise(resolve => setTimeout(resolve, 40))
    await store.append([taskEvent('evt-dynamic', 1, 'topic-dynamic')])
    const next = await pending
    expect(next.value).toMatchObject({ type: 'task', event: { cursor: 'evt:1', topicId: 'topic-dynamic' } })
    await iterator.return?.()
  })


  it('filters /v1/snapshot tasks for connector-scoped tokens', async () => {
    const store = new InMemoryEventStore()
    const connectorToken = 'connector-snapshot-token'
    const snapshotTask = (topicId: string, taskId: string) => ({
      taskId, topicId, seq: 1, status: 'queued', priority: 'interactive', risk: 'workspace-write',
      excerpt: taskId, createdAt: 1, updatedAt: 1,
    })
    const { socketPath } = await server(store, {
      token: 'owner-token',
      handlers: {
        ...handlers,
        async snapshot() {
          return {
            protocolVersion: 'gateway.v1' as const,
            generatedAt: 1,
            cursor: null,
            tasks: [snapshotTask('topic-1', 'task-1'), snapshotTask('topic-2', 'task-2')],
          }
        },
      },
      scopedTokens: [{ tokenHash: createHash('sha256').update(connectorToken).digest('hex'), connectorId: 'feishu-1' }],
      eventTopicAuthorization: async (_auth, topicId) => topicId === 'topic-1',
    })
    const connector = new SheClient({ socketPath, token: connectorToken, timeoutMs: 1_000 })
    const snapshot = await connector.snapshot()
    expect(snapshot.tasks.map(task => task.taskId)).toEqual(['task-1'])
  })


  it('stamps optional connector/principal/conversation scope metadata on delivered events', async () => {
    const store = new InMemoryEventStore()
    await store.append([taskEvent('evt-scope', 1, 'topic-1')])
    const { socketPath } = await server(store, {
      eventScopeMetadata: () => ({
        connectorId: 'feishu-1',
        principalId: 'alice',
        conversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
      }),
    })
    const client = new SheClient({ socketPath, timeoutMs: 1_000 })
    const iterator = client.events({ tail: 'earliest' })[Symbol.asyncIterator]()
    const first = await iterator.next()
    expect(first.value).toMatchObject({
      type: 'task',
      event: {
        cursor: 'evt:1',
        connectorId: 'feishu-1',
        principalId: 'alice',
        conversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
      },
    })
    await iterator.return?.()
  })


  it('stamps Task Origin metadata onto approval events for shared-topic routing', async () => {
    const store = new InMemoryEventStore()
    const approvalId = PERMISSION_APPROVAL_FIXTURE.request.approvalId
    await store.append([{
      eventId: 'evt-approval-scope',
      aggregateType: 'approval',
      aggregateId: approvalId,
      type: 'approval.requested',
      occurredAt: 1_700_000_000_000,
      payload: {
        approvalId,
        kind: 'permission',
        taskId: 'task-child-approval',
        topicId: 'topic-shared',
        approval: PERMISSION_APPROVAL_FIXTURE,
      },
    }])
    const scopeInputs: Array<{ readonly taskId?: string; readonly topicId?: string }> = []
    const { socketPath } = await server(store, {
      eventScopeMetadata: (_auth, input) => {
        scopeInputs.push(input)
        return input.taskId === 'task-child-approval'
          ? {
              connectorId: 'feishu-1',
              principalId: 'alice',
              conversationKey: 'connector:feishu-1:user:alice:conversation:chat-origin',
            }
          : undefined
      },
    })
    const client = new SheClient({ socketPath, timeoutMs: 1_000 })
    const iterator = client.events({ tail: 'earliest' })[Symbol.asyncIterator]()
    const first = await iterator.next()
    expect(first.value).toMatchObject({
      type: 'approval',
      event: {
        type: 'approval.requested',
        cursor: 'evt:1',
        taskId: 'task-child-approval',
        connectorId: 'feishu-1',
        principalId: 'alice',
        conversationKey: 'connector:feishu-1:user:alice:conversation:chat-origin',
      },
    })
    expect(scopeInputs[0]).toMatchObject({ taskId: 'task-child-approval', topicId: 'topic-shared' })
    await iterator.return?.()
  })


  it('authorizes and filters task events by Workspace/Team/Session hard scopes without relying on Topic', async () => {
    const store = new InMemoryEventStore()
    const connectorToken = 'connector-hard-scope-token'
    const scopedTaskEvent = (id: string, sequence: number, workspaceId: string, teamGroupId: string, agentSessionId: string): SheDomainEvent => ({
      eventId: id,
      aggregateType: 'task',
      aggregateId: `task-${sequence}`,
      type: 'task.user_message',
      occurredAt: 1_700_000_000_000 + sequence,
      payload: {
        taskId: `task-${sequence}`,
        topicId: 'shared-topic-label',
        workspaceId,
        teamGroupId,
        agentSessionId,
        text: `secret-${sequence}`,
      },
    })
    await store.append([
      scopedTaskEvent('evt-allowed', 1, 'ws-1', 'team-1', 'session-1'),
      scopedTaskEvent('evt-denied', 2, 'ws-2', 'team-2', 'session-2'),
    ])
    const { socketPath } = await server(store, {
      token: 'owner-token',
      scopedTokens: [{ tokenHash: createHash('sha256').update(connectorToken).digest('hex'), connectorId: 'feishu-1' }],
      eventScopeFor: (_auth, url) => {
        const workspaceId = url.searchParams.get('workspaceId')
        return {
          redactUserMessageText: true,
          ...(workspaceId === null ? {} : { workspaceIds: new Set([workspaceId]) }),
        }
      },
      eventAuthorization: async (_auth, input) => input.workspaceId === 'ws-1'
        && input.teamGroupId === 'team-1'
        && input.agentSessionId === 'session-1',
    })
    const connector = new SheClient({ socketPath, token: connectorToken, timeoutMs: 1_000 })
    const iterator = connector.events({ tail: 'earliest', workspaceId: 'ws-1' })[Symbol.asyncIterator]()
    const first = await iterator.next()
    expect(first.value).toMatchObject({
      type: 'task',
      event: {
        cursor: 'evt:1',
        workspaceId: 'ws-1',
        teamGroupId: 'team-1',
        agentSessionId: 'session-1',
        text: '',
      },
    })
    await iterator.return?.()
  })

})
