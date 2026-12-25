import { createHash } from 'node:crypto'
import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { InMemoryEventStore } from '@she/control'
import { SheClient } from '@she/client'
import { PERMISSION_APPROVAL_FIXTURE } from '@she/protocol'
import { BoundedEventDedup, ControlPlaneServer } from '@she/control-plane'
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

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function rawGet(socketPath: string, path: string): Promise<{ readonly status: number; readonly body: unknown }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      socketPath,
      path,
      method: 'GET',
      headers: { accept: 'application/json' },
    }, response => {
      const chunks: Buffer[] = []
      response.on('data', chunk => chunks.push(Buffer.from(chunk)))
      response.on('end', () => {
        try {
          resolve({ status: response.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
        } catch (error) {
          reject(error)
        }
      })
    })
    request.on('error', reject)
    request.end()
  })
}

function openPausedEventStream(socketPath: string, path: string): Promise<{ readonly request: ClientRequest; readonly response: IncomingMessage }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ socketPath, path, method: 'GET' }, response => {
      response.pause()
      resolve({ request, response })
    })
    request.on('error', reject)
    request.end()
  })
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
  return { socketPath, instance }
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

  it('bounds the dedup window while preserving nearby out-of-order sequences', () => {
    const dedup = new BoundedEventDedup(3)
    expect(dedup.accept(10)).toBe(true)
    expect(dedup.accept(10)).toBe(false)
    expect(dedup.accept(8)).toBe(true)
    expect(dedup.accept(9)).toBe(true)
    expect(dedup.accept(4)).toBe(false)
    expect(dedup.size).toBeLessThanOrEqual(3)
    expect(dedup.windowLimit).toBe(3)
    expect(dedup.highWaterMark).toBe(10)
  })

  it('exposes live event-stream queue and dedup metrics through owner admin diagnostics', async () => {
    const store = new InMemoryEventStore()
    const { socketPath, instance } = await server(store, {
      eventStreamMaxQueueEvents: 12,
      eventStreamMaxQueueBytes: 64 * 1024,
      eventStreamDedupWindow: 32,
    })
    await store.append([taskEvent('evt-live', 1)])
    const stream = await openPausedEventStream(socketPath, '/v1/events?tail=latest')
    await delay(40)
    const metrics = instance.eventStreamMetrics()
    expect(metrics).toMatchObject({
      activeConnections: 1,
      totalConnections: 1,
      maxQueueEvents: 12,
      maxQueueBytes: 64 * 1024,
      dedupWindow: 32,
    })
    expect(metrics.connections[0]).toMatchObject({ dedupWindow: 32, queueEvents: 0 })
    const admin = await rawGet(socketPath, '/v1/admin/event-streams')
    expect(admin.status).toBe(200)
    expect(admin.body).toMatchObject({
      ok: true,
      value: { activeConnections: 1, maxQueueEvents: 12, dedupWindow: 32 },
    })
    stream.response.destroy()
  })

  it('exposes attachment quota and cleanup status through owner admin diagnostics', async () => {
    const { socketPath } = await server(new InMemoryEventStore(), {
      attachmentStatus: () => ({
        usage: { files: 2, bytes: 12, maxFiles: 10, maxTotalBytes: 1024, connectors: [] },
        maxBytes: 64,
        ttlMs: 1_000,
      }),
    })
    const admin = await rawGet(socketPath, '/v1/admin/attachments')
    expect(admin.status).toBe(200)
    expect(admin.body).toMatchObject({
      ok: true,
      value: { usage: { files: 2, bytes: 12 }, maxBytes: 64, ttlMs: 1_000 },
    })
  })

  it('disconnects a slow live consumer without blocking a healthy stream', async () => {
    const store = new InMemoryEventStore()
    const { socketPath, instance } = await server(store, {
      eventStreamMaxQueueEvents: 2,
      eventStreamMaxQueueBytes: 128 * 1024,
      eventStreamWriteTimeoutMs: 50,
    })
    const slow = await openPausedEventStream(socketPath, '/v1/events?tail=latest')
    await delay(40)
    const payload = 'x'.repeat(8 * 1024)
    await store.append(Array.from({ length: 40 }, (_, index) =>
      taskEvent(`evt-slow-${String(index)}`, index + 1, 'topic-slow', payload)))
    let metrics = instance.eventStreamMetrics()
    for (let attempt = 0; attempt < 100 && metrics.slowConsumerDisconnects === 0; attempt += 1) {
      await delay(10)
      metrics = instance.eventStreamMetrics()
    }
    expect(metrics.slowConsumerDisconnects).toBeGreaterThanOrEqual(1)
    expect(metrics.activeConnections).toBe(0)
    slow.response.destroy()

    const healthy = new SheClient({ socketPath, timeoutMs: 1_000 })
    const iterator = healthy.events({ tail: 'latest' })[Symbol.asyncIterator]()
    const pending = iterator.next()
    await delay(40)
    await store.append([taskEvent('evt-healthy', 41, 'topic-healthy')])
    const next = await pending
    expect(next.value).toMatchObject({ type: 'task', event: { cursor: 'evt:41', topicId: 'topic-healthy' } })
    await iterator.return?.()
  })

  it('times out a stalled socket drain instead of buffering unbounded replay data', async () => {
    const store = new InMemoryEventStore()
    await store.append([taskEvent('evt-large', 1, 'topic-large', 'y'.repeat(512 * 1024))])
    const { socketPath, instance } = await server(store, {
      eventStreamMaxQueueEvents: 100,
      eventStreamMaxQueueBytes: 8 * 1024 * 1024,
      eventStreamWriteTimeoutMs: 25,
    })
    const stalled = await openPausedEventStream(socketPath, '/v1/events?tail=earliest')
    let metrics = instance.eventStreamMetrics()
    for (let attempt = 0; attempt < 100 && metrics.writeTimeouts === 0; attempt += 1) {
      await delay(10)
      metrics = instance.eventStreamMetrics()
    }
    expect(metrics.writeTimeouts).toBeGreaterThanOrEqual(1)
    expect(metrics.activeConnections).toBe(0)
    stalled.response.destroy()
  })

})
