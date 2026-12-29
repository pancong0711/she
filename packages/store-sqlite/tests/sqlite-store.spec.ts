import { mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  InMemoryEventStore,
  SequentialIdGenerator,
  TaskQueue,
  TaskService,
} from '@she/control'
import type { AgentRun, EventStore, ProposalTaskLink, TaskExecutionGrant, TaskProposal, WorkTask } from '@she/core'
import { SQLITE_STORE_MIGRATIONS, SqliteStore, pruneBackups } from '@she/store-sqlite'

const cleanup: (() => Promise<void>)[] = []

async function databasePath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'she-sqlite-'))
  cleanup.push(async () => rm(dir, { recursive: true, force: true }))
  return join(dir, 'she.db')
}

class FixedClock {
  constructor(private value: number) {}
  now(): number {
    return this.value
  }
  advance(ms: number): void {
    this.value += ms
  }
}

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(run => run()))
})

describe('SQLite store', () => {
  it('applies migrations idempotently and persists tasks/events across reopen', async () => {
    const path = await databasePath()
    const clock = new FixedClock(1_000)
    const ids = new SequentialIdGenerator()
    const first = SqliteStore.open(path)
    const service = new TaskService({
      clock,
      ids,
      topics: first.topics,
      tasks: first.tasks,
      artifacts: first.artifacts,
      requests: first.requests,
      events: first.events,
    })
    const submitted = await service.submit({
      workspaceId: 'workspace-persist',
      request: 'persist me',
      idempotencyKey: 'idem-persist',
      targetGroupId: 'wg-persist',
      workerGrantId: 'grant-persist',
      teamGroupId: 'team-persist',
      workspaceId: 'workspace-persist',
      workspaceWriteIntent: 'personal-shared-folder',
      delegationDepth: 1,
    })
    expect(first.schemaVersion()).toBe(42)
    first.close()

    const second = SqliteStore.open(path)
    const reloaded = await second.tasks.get(submitted.task.id)
    expect(reloaded?.status).toBe('queued')
    expect(reloaded?.requestExcerpt).toBe('persist me')
    expect(reloaded?.targetGroupId).toBe('wg-persist')
    expect(reloaded?.workerGrantId).toBe('grant-persist')
    expect(reloaded?.teamGroupId).toBe('team-persist')
    expect(reloaded?.workspaceId).toBe('workspace-persist')
    expect(reloaded?.workspaceWriteIntent).toBe('personal-shared-folder')
    expect(reloaded?.delegationDepth).toBe(1)
    expect(await second.tasks.findByIdempotencyKey('idem-persist')).toMatchObject({
      id: submitted.task.id,
    })
    const events = await second.events.readAfter(null)
    expect(events.events.map(item => item.event.type)).toEqual(['task.enqueued'])
    expect(submitted.task.topicId).toBeUndefined()
    expect(second.schemaVersion()).toBe(42)
    second.close()
  })


  it('lists active child tasks by parent task', async () => {
    const path = await databasePath()
    const clock = new FixedClock(1_000)
    const ids = new SequentialIdGenerator()
    const store = SqliteStore.open(path)
    cleanup.push(async () => store.close())
    const service = new TaskService({
      clock,
      ids,
      topics: store.topics,
      tasks: store.tasks,
      artifacts: store.artifacts,
      requests: store.requests,
      events: store.events,
    })
    const parent = await service.submit({
      workspaceId: 'workspace-parent',
      teamGroupId: 'team-parent',
      request: 'parent task',
      agentId: 'coordinator-1',
    })
    const child = await service.submit({
      workspaceId: 'workspace-parent',
      parentTaskId: parent.task.id,
      request: 'child task',
      agentId: 'worker-1',
    })
    expect((await store.tasks.listActiveByParent?.(parent.task.id) ?? []).map(task => task.id)).toEqual([child.task.id])
    await service.transitionTask(child.task.id, 'cancelled', 'test_cancel')
    expect(await store.tasks.listActiveByParent?.(parent.task.id)).toEqual([])
  })

  it('persists durable task waiting registrations and per-Agent queued counts', async () => {
    const path = await databasePath()
    const first = SqliteStore.open(path)
    const clock = new FixedClock(1_000)
    const ids = new SequentialIdGenerator()
    const service = new TaskService({
      clock,
      ids,
      topics: first.topics,
      tasks: first.tasks,
      artifacts: first.artifacts,
      requests: first.requests,
      events: first.events,
    })
    const submitted = await service.submit({
      workspaceId: 'workspace-wait', request: 'wait', agentId: 'agent-wait',
    })
    await first.taskWaits.save({
      id: 'wait-1',
      taskId: submitted.task.id,
      agentId: 'agent-wait',
      agentSessionId: 'session-1',
      kind: 'approval',
      refId: 'approval-1',
      threadId: 'thread-1',
      reason: 'permission.ask',
      sessionOccupied: true,
      status: 'active',
      createdAt: 1_000,
      deadlineAt: 2_000,
      updatedAt: 1_000,
    })
    expect(await first.tasks.countQueuedByAgent('agent-wait')).toBe(1)
    first.close()

    const second = SqliteStore.open(path)
    expect(await second.taskWaits.findActiveByRef('approval', 'approval-1')).toMatchObject({
      id: 'wait-1',
      taskId: submitted.task.id,
      agentSessionId: 'session-1',
      sessionOccupied: true,
      status: 'active',
      deadlineAt: 2_000,
    })
    expect(await second.taskWaits.countActive('agent-wait')).toBe(1)
    expect(await second.tasks.countQueuedByAgent('agent-wait')).toBe(1)
    second.close()
  })

  it('persists conversation routes and rejects routes to missing topics', async () => {
    const path = await databasePath()
    const first = SqliteStore.open(path)
    await first.topics.save({
      id: 'topic-route', title: 'Route',
      status: 'active', createdAt: 1_000, updatedAt: 1_000, lastActiveAt: 1_000,
    })
    await first.conversationRoutes.save({
      connectorId: 'feishu-owner',
      conversationKey: 'chat-route',
      topicId: 'topic-route',
      activeAgentId: 'agent-a',
      selectedBy: { kind: 'user', id: 'owner' },
      updatedAt: 1_001,
    })
    expect(await first.conversationRoutes.get('feishu-owner', 'chat-route')).toMatchObject({
      activeAgentId: 'agent-a', topicId: 'topic-route', selectedBy: { kind: 'user', id: 'owner' },
    })
    await expect(first.conversationRoutes.save({
      connectorId: 'feishu-owner',
      conversationKey: 'missing-chat',
      topicId: 'missing-topic',
      activeAgentId: 'agent-a',
      selectedBy: { kind: 'system' },
      updatedAt: 1_002,
    })).rejects.toThrow('conversation_routes.topic_id references missing topic')
    first.close()

    const second = SqliteStore.open(path)
    expect(await second.conversationRoutes.get('feishu-owner', 'chat-route')).toMatchObject({
      connectorId: 'feishu-owner', conversationKey: 'chat-route', activeAgentId: 'agent-a',
    })
    expect(await second.conversationRoutes.listByTopic('topic-route')).toHaveLength(1)
    second.close()
  })

  it('relabels a conversation route without rejecting its existing AgentSession (Topic is a soft label)', async () => {
    const path = await databasePath()
    const store = SqliteStore.open(path)
    const now = 1_000
    await store.topics.save({
      id: 'topic-relabel-a', title: 'Relabel A', status: 'active',
      createdAt: now, updatedAt: now, lastActiveAt: now,
    })
    await store.topics.save({
      id: 'topic-relabel-b', title: 'Relabel B', status: 'active',
      createdAt: now, updatedAt: now, lastActiveAt: now,
    })
    await store.workspaces.save({
      id: 'workspace-relabel',
      name: 'Relabel workspace',
      ownerPrincipalId: 'local-owner',
      root: { kind: 'shared-folder', resourceId: 'shared-relabel' },
      defaultAgentId: 'agent-a',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    })
    await store.agentSessions.save({
      id: 'session-relabel',
      topicId: 'topic-relabel-a',
      workspaceId: 'workspace-relabel',
      agentId: 'agent-a',
      adapterId: 'fake',
      workspaceKey: 'workspace-relabel',
      state: 'idle',
      createdAt: now,
      updatedAt: now,
    })
    await store.conversationRoutes.save({
      conversationKey: 'chat-relabel',
      topicId: 'topic-relabel-a',
      workspaceId: 'workspace-relabel',
      activeAgentId: 'agent-a',
      activeAgentSessionId: 'session-relabel',
      selectedBy: { kind: 'user', id: 'owner' },
      updatedAt: now,
    })
    // `/tag <new-topic>` changes only the optional Topic label. The session
    // belongs to the same hard Workspace/Agent scope and must be preserved.
    await store.conversationRoutes.save({
      conversationKey: 'chat-relabel',
      topicId: 'topic-relabel-b',
      workspaceId: 'workspace-relabel',
      activeAgentId: 'agent-a',
      activeAgentSessionId: 'session-relabel',
      selectedBy: { kind: 'user', id: 'owner' },
      updatedAt: now + 1,
    })
    expect(await store.conversationRoutes.get(undefined, 'chat-relabel')).toMatchObject({
      topicId: 'topic-relabel-b',
      activeAgentSessionId: 'session-relabel',
    })
    expect(store.integrityReport().issues.filter(issue => issue.check === 'conversation_routes.session')).toEqual([])
    // Hard-scope mismatches are still rejected by the trigger.
    await expect(store.conversationRoutes.save({
      conversationKey: 'chat-relabel',
      topicId: 'topic-relabel-b',
      workspaceId: 'workspace-other',
      activeAgentId: 'agent-a',
      activeAgentSessionId: 'session-relabel',
      selectedBy: { kind: 'user', id: 'owner' },
      updatedAt: now + 2,
    })).rejects.toThrow('conversation_routes.active_agent_session_id references invalid agent session')
    await expect(store.conversationRoutes.save({
      conversationKey: 'chat-relabel',
      topicId: 'topic-relabel-b',
      workspaceId: 'workspace-relabel',
      activeAgentId: 'agent-b',
      activeAgentSessionId: 'session-relabel',
      selectedBy: { kind: 'user', id: 'owner' },
      updatedAt: now + 3,
    })).rejects.toThrow('conversation_routes.active_agent_session_id references invalid agent session')
    store.close()
  })

  it('persists and prioritizes durable communication messages', async () => {
    const path = await databasePath()
    const first = SqliteStore.open(path)
    const base = {
      schema: 1 as const,
      deliveryClass: 'inbox' as const,
      sender: { role: 'worker' as const, agentId: 'worker-1' },
      recipient: { role: 'secretary' as const, agentId: 'secretary-1' },
      correlation: { topicId: 'topic-1', taskId: 'task-1', threadId: 'task:task-1' },
      payload: { type: 'text' as const, text: 'report' },
      state: 'queued' as const,
      attempt: 0,
    }
    await first.communications.save({
      ...base,
      id: 'comm-normal',
      kind: 'task.report',
      sender: { ...base.sender, groupId: 'team-source' },
      idempotencyKey: 'report-normal',
      priority: 'normal',
      wake: true,
      replyExpected: false,
      batchable: true,
      createdAt: 1_000,
    })
    await first.communications.save({
      ...base,
      id: 'comm-urgent',
      kind: 'task.report',
      idempotencyKey: 'report-urgent',
      priority: 'urgent',
      createdAt: 1_001,
      recipient: { role: 'secretary', agentId: 'secretary-1', groupId: 'team-1' },
    })
    expect((await first.communications.findByIdempotencyKey('report-normal'))?.id).toBe('comm-normal')
    const claimed = await first.communications.claimQueued('secretary-1', 1, 1_100)
    expect(claimed.map(message => message.id)).toEqual(['comm-urgent'])
    expect(claimed[0]).toMatchObject({ state: 'claimed', attempt: 1 })
    first.close()

    const second = SqliteStore.open(path)
    expect((await second.communications.list({ recipientAgentId: 'secretary-1', limit: 10 })).map(message => message.id).sort())
      .toEqual(['comm-normal', 'comm-urgent'])
    expect((await second.communications.get('comm-urgent'))?.recipient.groupId).toBe('team-1')
    expect(await second.communications.get('comm-normal')).toMatchObject({
      wake: true,
      replyExpected: false,
      batchable: true,
    })
    expect((await second.communications.list({ threadId: 'task:task-1', limit: 10 })).map(message => message.id).sort())
      .toEqual(['comm-normal', 'comm-urgent'])
    expect((await second.communications.list({ recipientGroupId: 'team-1', limit: 10 })).map(message => message.id)).toEqual(['comm-urgent'])
    expect((await second.communications.list({ senderAgentId: 'worker-1', limit: 10 })).map(message => message.id).sort())
      .toEqual(['comm-normal', 'comm-urgent'])
    expect(await second.communications.list({ senderAgentId: 'worker-2', limit: 10 })).toEqual([])
    second.close()
  })

  it('creates a missing database parent directory and protects the database file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-sqlite-parent-'))
    cleanup.push(async () => rm(root, { recursive: true, force: true }))
    const path = join(root, 'missing', 'nested', 'she.db')
    const store = SqliteStore.open(path)
    expect(store.schemaVersion()).toBe(42)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    store.close()
  })

  it('persists task display title and result path across reopen', async () => {
    const path = await databasePath()
    const first = SqliteStore.open(path)
    const service = new TaskService({
      clock: { now: () => 1_000 },
      ids: new SequentialIdGenerator(),
      topics: first.topics,
      tasks: first.tasks,
      artifacts: first.artifacts,
      requests: first.requests,
      events: first.events,
    })
    const submitted = await service.submit({
      workspaceId: 'workspace-title',
      request: 'delegated work',
      title: '迁移脚本',
      resultPath: '/shared/agent-worker-shared/projects/ws-1/tasks/task-1/result.md',
    })
    first.close()
    const second = SqliteStore.open(path)
    expect(await second.tasks.get(submitted.task.id)).toMatchObject({
      title: '迁移脚本',
      resultPath: '/shared/agent-worker-shared/projects/ws-1/tasks/task-1/result.md',
    })
    second.close()
  })

  it('persists immutable TaskOrigin and lists tasks by origin across reopen', async () => {
    const path = await databasePath()
    const first = SqliteStore.open(path)
    const service = new TaskService({
      clock: { now: () => 1_000 },
      ids: new SequentialIdGenerator(),
      topics: first.topics,
      tasks: first.tasks,
      artifacts: first.artifacts,
      requests: first.requests,
      events: first.events,
    })
    const submitted = await service.submit({
      workspaceId: 'workspace-origin',
      request: 'origin-scoped task',
      agentId: 'worker-1',
      originConnectorId: 'feishu-1',
      originPrincipalId: 'alice',
      originConversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
      originWorkspaceId: 'workspace-origin',
      originAgentSessionId: 'session-origin',
    })
    first.close()
    const second = SqliteStore.open(path)
    expect(await second.tasks.get(submitted.task.id)).toMatchObject({
      originConnectorId: 'feishu-1',
      originPrincipalId: 'alice',
      originConversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
      originWorkspaceId: 'workspace-origin',
      originAgentSessionId: 'session-origin',
    })
    expect((await second.tasks.listByOrigin?.({
      connectorId: 'feishu-1',
      principalId: 'alice',
      conversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
    })).map(task => task.id)).toEqual([submitted.task.id])
    expect(await second.tasks.listByOrigin?.({
      connectorId: 'feishu-1',
      principalId: 'bob',
      conversationKey: 'connector:feishu-1:user:bob:conversation:chat-1',
    })).toEqual([])
    second.close()
  })

  it('persists leases and recovers expired tasks after reopen', async () => {
    const path = await databasePath()
    const clock = new FixedClock(1_000)
    const ids = new SequentialIdGenerator()
    const first = SqliteStore.open(path)
    const deps = {
      clock,
      ids,
      topics: first.topics,
      tasks: first.tasks,
      artifacts: first.artifacts,
      requests: first.requests,
      events: first.events,
      leases: first.leases,
    }
    const service = new TaskService(deps)
    const queue = new TaskQueue(deps, { defaultLeaseTtlMs: 100 })
    const submitted = await service.submit({
      workspaceId: 'workspace-1',
      request: 'run then expire',
    })
    const claimed = await queue.claimNext({ ownerId: 'worker-1' })
    expect(claimed?.lease.expiresAt).toBe(1_100)
    first.close()

    const second = SqliteStore.open(path)
    clock.advance(101)
    const reopened = {
      clock,
      ids,
      topics: second.topics,
      tasks: second.tasks,
      artifacts: second.artifacts,
      requests: second.requests,
      events: second.events,
      leases: second.leases,
    }
    const recovered = await new TaskQueue(reopened, { defaultLeaseTtlMs: 100 }).recoverExpiredLeases()
    expect(recovered).toHaveLength(1)
    expect(recovered[0]?.task?.status).toBe('needs_attention')
    expect(await second.leases.get(claimed?.lease.id ?? '')).toBeUndefined()
    expect(await second.tasks.get(submitted.task.id)).toMatchObject({ status: 'needs_attention' })
    second.close()
  })

  it('claims tasks with TaskQueue v2 across reopen and keeps the workspace write lock durable', async () => {
    const path = await databasePath()
    const clock = new FixedClock(1_000)
    const ids = new SequentialIdGenerator()
    const first = SqliteStore.open(path)
    const deps = {
      clock,
      ids,
      topics: first.topics,
      tasks: first.tasks,
      artifacts: first.artifacts,
      requests: first.requests,
      events: first.events,
      leases: first.leases,
      unitOfWork: first,
    }
    const service = new TaskService(deps)
    const submittedOne = await service.submit({
      workspaceId: 'workspace-shared',
      request: 'v2 write one', agentId: 'agent-a', agentSessionId: 'session-a', sessionMode: 'reuse',
    })
    const submittedTwo = await service.submit({
      workspaceId: 'workspace-shared',
      request: 'v2 write two', agentId: 'agent-b', agentSessionId: 'session-b', sessionMode: 'reuse',
    })
    const queue = new TaskQueue(deps, { defaultLeaseTtlMs: 100 })
    const claimed = await queue.claimNext({ ownerId: 'worker-1' })
    expect(claimed?.task.id).toBe(submittedOne.task.id)
    expect(await queue.claimNext({ ownerId: 'worker-2' })).toBeUndefined()
    first.close()

    const second = SqliteStore.open(path)
    clock.advance(101)
    const reopened = {
      clock,
      ids,
      topics: second.topics,
      tasks: second.tasks,
      artifacts: second.artifacts,
      requests: second.requests,
      events: second.events,
      leases: second.leases,
      unitOfWork: second,
    }
    const recovered = await new TaskQueue(reopened, { defaultLeaseTtlMs: 100 }).recoverExpiredLeases()
    expect(recovered).toHaveLength(1)
    expect(recovered[0]?.task?.status).toBe('needs_attention')
    expect(await second.tasks.get(submittedTwo.task.id)).toMatchObject({ status: 'queued' })
    expect((await new TaskQueue(reopened).claimNext({ ownerId: 'worker-3' }))?.task.id).toBe(submittedTwo.task.id)
    second.close()
  })

  it('claims a label-free Workspace task without writing a placeholder Topic or lease label', async () => {
    const path = await databasePath()
    const store = SqliteStore.open(path)
    const clock = new FixedClock(1_000)
    const ids = new SequentialIdGenerator()
    const taskService = new TaskService({
      clock, ids, topics: store.topics, tasks: store.tasks, artifacts: store.artifacts,
      requests: store.requests, events: store.events, unitOfWork: store,
    })
    const submitted = await taskService.submit({
      workspaceId: 'workspace-label-free',
      request: 'claim without topic',
      agentId: 'agent-label-free',
      teamGroupId: 'team-label-free',
    })
    expect(submitted.task.topicId).toBeUndefined()
    expect(await store.topics.listAll()).toEqual([])

    const queue = new TaskQueue({
      clock, ids, topics: store.topics, tasks: store.tasks, artifacts: store.artifacts,
      requests: store.requests, events: store.events, leases: store.leases, unitOfWork: store,
    })
    const claimed = await queue.claimNext({ ownerId: 'worker-label-free' })
    expect(claimed?.task.id).toBe(submitted.task.id)
    expect(claimed?.task.topicId).toBeUndefined()
    expect(claimed?.topic).toBeUndefined()
    expect(claimed?.lease.topicId).toBeUndefined()
    const raw = new DatabaseSync(path)
    expect((raw.prepare('SELECT topic_id FROM tasks WHERE id = ?').get(submitted.task.id) as { topic_id: string | null }).topic_id)
      .toBeNull()
    expect((raw.prepare('SELECT topic_id FROM leases WHERE id = ?').get(claimed!.lease.id) as { topic_id: string | null }).topic_id)
      .toBeNull()
    raw.close()
    store.close()

    const reopened = SqliteStore.open(path)
    const persistedLease = await reopened.leases.findByTaskId(submitted.task.id)
    expect(persistedLease?.topicId).toBeUndefined()
    expect((await reopened.tasks.get(submitted.task.id))?.topicId).toBeUndefined()
    reopened.close()
  })

  it('rolls back TaskQueue v2 claims when lease persistence fails', async () => {
    const path = await databasePath()
    const store = SqliteStore.open(path)
    const clock = new FixedClock(1_000)
    const ids = new SequentialIdGenerator()
    const taskService = new TaskService({
      clock, ids, topics: store.topics, tasks: store.tasks, artifacts: store.artifacts,
      requests: store.requests, events: store.events, unitOfWork: store,
    })
    const submitted = await taskService.submit({
      workspaceId: 'workspace-queue', request: 'claim atomically',
    })
    const failingLeases = {
      get: store.leases.get.bind(store.leases),
      findByTaskId: store.leases.findByTaskId.bind(store.leases),
      listExpired: store.leases.listExpired.bind(store.leases),
      save: async (): Promise<void> => { throw new Error('lease write failed') },
      delete: store.leases.delete.bind(store.leases),
    }
    const queue = new TaskQueue({
      clock, ids, topics: store.topics, tasks: store.tasks, artifacts: store.artifacts,
      requests: store.requests, events: store.events, leases: failingLeases, unitOfWork: store,
    })
    await expect(queue.claimNext({ ownerId: 'worker-tx' })).rejects.toThrow('lease write failed')
    expect(await store.tasks.get(submitted.task.id)).toMatchObject({ status: 'queued' })
    store.close()
  })

  it('persists artifacts and keeps event cursor ordering', async () => {
    const path = await databasePath()
    const store = SqliteStore.open(path)
    const now = 1_000
    await store.topics.save({
      id: 'topic-artifact', title: 'Artifact',
      status: 'active',
      createdAt: now, updatedAt: now, lastActiveAt: now,
    })
    await store.tasks.save({
      id: 'task-1', topicId: 'topic-artifact', seq: 1, status: 'succeeded', priority: 'interactive',
      risk: 'workspace-write', requestHash: 'hash', requestExcerpt: 'artifact', idempotencyKey: null,
      attachments: [], originMessageId: null, lastReportMessageId: null,
      agentSessionId: null, sandboxName: null, reportArtifactId: null, error: null,
      createdAt: now, updatedAt: now, startedAt: now, finishedAt: now,
    })
    const base = {
      eventId: 'event-1',
      aggregateType: 'artifact' as const,
      aggregateId: 'artifact-1',
      type: 'artifact.created' as const,
      occurredAt: 1_000,
      payload: { artifactId: 'artifact-1', taskId: 'task-1', topicId: 'topic-artifact', kind: 'report' as const, fileName: 'report.md', bytes: 12 },
    }
    await store.events.append([base])
    const page = await store.events.readAfter(null, 10)
    expect(page.events).toHaveLength(1)
    expect(page.nextCursor).toBe('evt:1')
    expect(page.hasMore).toBe(false)
    expect(await store.events.listByAggregate('artifact', 'artifact-1')).toHaveLength(1)

    await store.artifacts.save({
      id: 'artifact-1',
      taskId: 'task-1',
      kind: 'report',
      fileName: 'report.md',
      bytes: 12,
      sha256: 'abc',
      storageRef: 'artifact://task-1/report.md',
      createdAt: 1_000,
    })
    expect(await store.artifacts.get('artifact-1')).toMatchObject({
      fileName: 'report.md',
      storageRef: 'artifact://task-1/report.md',
    })
    expect(await store.artifacts.summarizeByTask?.()).toEqual([
      { taskId: 'task-1', count: 1, totalBytes: 12, byteSquareSum: 144 },
    ])
    store.close()
  })


  it('persists conversation bindings and agent sessions with query indexes', async () => {
    const path = await databasePath()
    const store = SqliteStore.open(path)
    const now = 1_700_000_000_000
    await store.topics.save({
      id: 'topic-1', title: 'Topic 1',
      status: 'active',
      createdAt: now, updatedAt: now, lastActiveAt: now,
    })
    await store.conversationBindings.save({
      id: 'binding-1',
      topicId: 'topic-1',
      conversationKey: 'feishu:chat-1',
      channel: 'feishu',
      externalChatId: 'chat-1',
      displayName: 'Feishu chat',
      active: true,
      createdAt: now,
      lastSeenAt: now,
    })
    expect(await store.conversationBindings.findActiveByConversation('feishu:chat-1')).toMatchObject({
      id: 'binding-1',
      topicId: 'topic-1',
    })
    expect(await store.conversationBindings.listByTopic('topic-1')).toHaveLength(1)

    await store.agentSessions.save({
      id: 'session-1',
      topicId: 'topic-1',
      agentId: 'opencode',
      adapterId: 'opencode',
      sandboxName: 'sbx-1',
      workspaceKey: 'workspace-1',
      externalSessionId: 'ses_external_1',
      state: 'idle',
      createdAt: now,
      updatedAt: now,
      metadata: { model: 'free' },
    })
    expect(await store.agentSessions.get('session-1')).toMatchObject({
      externalSessionId: 'ses_external_1',
      sandboxName: 'sbx-1',
      metadata: { model: 'free' },
    })
    expect(await store.agentSessions.listByTopic('topic-1')).toHaveLength(1)
    expect(await store.agentSessions.listByAgent('opencode')).toHaveLength(1)
    expect(await store.agentSessions.listBySandbox('sbx-1')).toHaveLength(1)
    store.close()

    const reopened = SqliteStore.open(path)
    expect(await reopened.conversationBindings.findActiveByConversation('feishu:chat-1')).toMatchObject({ id: 'binding-1' })
    expect(await reopened.agentSessions.get('session-1')).toMatchObject({ id: 'session-1' })
    reopened.close()
  })

  it('enforces one active conversation binding per conversation key', async () => {
    const path = await databasePath()
    const store = SqliteStore.open(path)
    const now = 1_700_000_000_000
    for (const topicId of ['topic-1', 'topic-2']) {
      await store.topics.save({
        id: topicId, title: topicId,
        status: 'active',
        createdAt: now, updatedAt: now, lastActiveAt: now,
      })
    }
    await store.conversationBindings.save({
      id: 'binding-1', topicId: 'topic-1', conversationKey: 'chat-1', channel: 'pwa',
      active: true, createdAt: now, lastSeenAt: now,
    })
    await expect(store.conversationBindings.save({
      id: 'binding-2', topicId: 'topic-2', conversationKey: 'chat-1', channel: 'pwa',
      active: true, createdAt: now + 1, lastSeenAt: now + 1,
    })).rejects.toThrow()
    store.close()
  })

  it('persists agent registrations and enforces one primary agent per sandbox', async () => {
    const path = await databasePath()
    const store = SqliteStore.open(path)
    const now = 1_700_000_000_000
    await store.agentRegistrations.save({
      id: 'host:opencode-default', displayName: 'Local OpenCode', kind: 'opencode', adapterId: 'opencode',
      runtime: 'host', endpoint: 'http://127.0.0.1:49375', workspaceKey: 'host-default',
      credentialRef: '/home/user/.local/state/opencode/service.json',
      capabilities: ['agent.prompt'], health: 'healthy', enabled: true, version: '2.4.2',
      createdAt: now, updatedAt: now, lastCheckedAt: now, lastSeenAt: now,
      metadata: { displayNameOverride: 'My OpenCode' },
    })
    await store.agentRegistrations.save({
      id: 'sandbox:sbx-a:opencode', displayName: 'sbx-a OpenCode', kind: 'opencode', adapterId: 'opencode',
      runtime: 'sandbox', endpoint: 'http://127.0.0.1:49152', sandboxName: 'sbx-a', workspaceKey: 'workspace',
      credentialRef: 'sandbox-exec:sbx-a:/home/agent/.local/state/opencode/service.json',
      capabilities: ['agent.prompt'], health: 'healthy', enabled: true,
      createdAt: now, updatedAt: now, lastSeenAt: now,
    })
    expect(await store.agentRegistrations.findBySandbox('sbx-a')).toMatchObject({ id: 'sandbox:sbx-a:opencode' })
    await expect(store.agentRegistrations.save({
      id: 'sandbox:sbx-a:other', displayName: 'Other', kind: 'other', adapterId: 'other',
      runtime: 'sandbox', sandboxName: 'sbx-a', capabilities: [], health: 'unknown', enabled: false,
      createdAt: now, updatedAt: now,
    })).rejects.toThrow()
    expect(await store.agentRegistrations.delete('sandbox:sbx-a:opencode')).toBe(true)
    expect(await store.agentRegistrations.delete('sandbox:sbx-a:opencode')).toBe(false)
    store.close()

    const reopened = SqliteStore.open(path)
    expect(await reopened.agentRegistrations.get('host:opencode-default')).toMatchObject({
      displayName: 'Local OpenCode', metadata: { displayNameOverride: 'My OpenCode' },
    })
    expect(await reopened.agentRegistrations.get('sandbox:sbx-a:opencode')).toBeUndefined()
    reopened.close()
  })

  it('exposes a small in-memory compatibility path for control tests', () => {
    const events = new InMemoryEventStore()
    expect(events).toBeDefined()
  })
  it('persists schedules, occurrence history and scheduler leader leases across reopen', async () => {
    const path = await databasePath()
    const now = 1_700_000_000_000
    const first = SqliteStore.open(path)
    await first.topics.save({
      id: 'topic-1', title: 'Schedule',
      status: 'active',
      createdAt: now, updatedAt: now, lastActiveAt: now,
    })
    await first.schedules.save({
      id: 'schedule-1',
      topicId: 'topic-1',
      workspaceId: 'workspace-1',
      teamGroupId: 'team-1',
      title: 'Daily report',
      request: 'write report',
      status: 'active',
      trigger: { type: 'cron', expression: '0 9 * * *', timezone: 'Asia/Shanghai' },
      missedRunPolicy: 'run_once',
      agentId: 'host:opencode-default',
      sessionMode: 'new',
      priority: 'background',
      risk: 'workspace-write',
      nextRunAt: now + 60_000,
      lastRunAt: null,
      lastTaskId: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    })
    const claimed = await first.scheduleRuns.claim({
      id: 'run-1',
      scheduleId: 'schedule-1',
      scheduledFor: now + 60_000,
      cause: 'scheduled',
      status: 'dispatched',
      taskId: 'task-1',
      error: null,
      createdAt: now,
      updatedAt: now,
    })
    expect(claimed.created).toBe(true)
    const duplicate = await first.scheduleRuns.claim({
      id: 'run-2',
      scheduleId: 'schedule-1',
      scheduledFor: now + 60_000,
      cause: 'scheduled',
      status: 'claimed',
      taskId: null,
      error: null,
      createdAt: now + 1,
      updatedAt: now + 1,
    })
    expect(duplicate.created).toBe(false)
    expect(duplicate.run.id).toBe('run-1')
    expect(await first.schedulerLeases.tryAcquire({
      id: 'scheduler:leader', ownerId: 'core-a', acquiredAt: now,
      heartbeatAt: now, expiresAt: now + 30_000, ttlMs: 30_000,
    }, now)).toBe(true)
    expect(await first.schedulerLeases.tryAcquire({
      id: 'scheduler:leader', ownerId: 'core-b', acquiredAt: now,
      heartbeatAt: now, expiresAt: now + 30_000, ttlMs: 30_000,
    }, now + 1)).toBe(false)
    first.close()

    const reopened = SqliteStore.open(path)
    expect(await reopened.schedules.get('schedule-1')).toMatchObject({
      workspaceId: 'workspace-1',
      teamGroupId: 'team-1',
      title: 'Daily report',
      trigger: { type: 'cron', expression: '0 9 * * *', timezone: 'Asia/Shanghai' },
    })
    expect(await reopened.schedules.listPage({
      workspaceId: 'workspace-1', teamGroupId: 'team-1', limit: 10, offset: 0,
    })).toMatchObject([{ id: 'schedule-1' }])
    expect(await reopened.schedules.listPage({
      workspaceId: 'workspace-1', teamGroupId: 'team-other', limit: 10, offset: 0,
    })).toEqual([])
    expect(await reopened.scheduleRuns.findByOccurrence('schedule-1', now + 60_000)).toMatchObject({
      id: 'run-1', status: 'dispatched', taskId: 'task-1',
    })
    expect(await reopened.schedulerLeases.get('scheduler:leader')).toMatchObject({ ownerId: 'core-a' })
    reopened.close()
  })

  it('supports bounded task and schedule page queries', async () => {
    const path = await databasePath()
    const clock = new FixedClock(1_000)
    const ids = new SequentialIdGenerator()
    const store = SqliteStore.open(path)
    const service = new TaskService({
      clock, ids, topics: store.topics, tasks: store.tasks, artifacts: store.artifacts,
      requests: store.requests, events: store.events,
    })
    for (let index = 0; index < 5; index += 1) {
      clock.advance(1)
      await service.submit({ workspaceId: 'workspace-page', request: `page ${index}` })
    }
    const firstPage = await store.tasks.listPage({ limit: 2, offset: 0 })
    const secondPage = await store.tasks.listPage({ limit: 2, offset: 2 })
    expect(firstPage).toHaveLength(2)
    expect(secondPage).toHaveLength(2)
    expect(firstPage.map(task => task.id)).not.toEqual(secondPage.map(task => task.id))
    expect(await store.tasks.summarizeStatusCounts()).toEqual({
      total: 5,
      running: 0,
      failed: 0,
      needsAttention: 0,
    })
    const now = clock.now()
    await store.schedules.save({
      id: 'schedule-page', topicId: firstPage[0]!.topicId, title: 'Page schedule', request: 'work',
      status: 'active', trigger: { type: 'interval', everyMs: 60_000 }, missedRunPolicy: 'run_once',
      sessionMode: 'new', priority: 'background', risk: 'workspace-write', nextRunAt: now + 60_000,
      lastRunAt: null, lastTaskId: null, lastError: null, createdAt: now, updatedAt: now, completedAt: null,
    })
    expect(await store.schedules.listPage({ status: 'active', limit: 1, offset: 0 })).toMatchObject([
      { id: 'schedule-page' },
    ])
    store.close()
  })

  it('reports referential integrity issues without mutating data', async () => {
    const path = await databasePath()
    const first = SqliteStore.open(path)
    expect(first.integrityReport()).toMatchObject({ ok: true, issues: [] })
    first.close()

    // Simulate a legacy database that predates relationship triggers.
    const legacy = new DatabaseSync(path)
    legacy.exec('DROP TRIGGER IF EXISTS trg_artifacts_task_insert')
    legacy.prepare(`
      INSERT INTO artifacts (id, task_id, kind, file_name, bytes, sha256, storage_ref, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('orphan-artifact', 'missing-task', 'report', 'orphan.md', 1, 'a'.repeat(64), '.she/orphan.md', 1)
    legacy.close()

    const store = SqliteStore.open(path)
    const report = store.integrityReport()
    expect(report.ok).toBe(false)
    expect(report.issues).toContainEqual(expect.objectContaining({ check: 'artifacts.task_id', count: 1 }))
    store.close()
  })

  it('commits and rolls back multi-repository transactions atomically', async () => {
    const path = await databasePath()
    const store = SqliteStore.open(path)
    const now = 1_000
    await store.run(async () => {
      await store.topics.save({
        id: 'topic-tx', title: 'TX',
        status: 'active', createdAt: now, updatedAt: now, lastActiveAt: now,
      })
      await store.tasks.save({
        id: 'task-tx', topicId: 'topic-tx', seq: 1, status: 'queued', priority: 'interactive',
        risk: 'workspace-write', requestHash: 'hash', requestExcerpt: 'tx', idempotencyKey: null,
        attachments: [], originMessageId: null, lastReportMessageId: null,
        agentSessionId: null, sandboxName: null, reportArtifactId: null, error: null,
        createdAt: now, updatedAt: now, startedAt: null, finishedAt: null,
      })
      await store.events.append([{
        eventId: 'event-tx', aggregateType: 'topic', aggregateId: 'topic-tx', type: 'topic.created',
        occurredAt: now, payload: { topicId: 'topic-tx' },
      }])
    })
    expect(await store.topics.get('topic-tx')).toBeDefined()
    expect(await store.tasks.get('task-tx')).toBeDefined()
    expect((await store.events.readAfter(null)).events).toHaveLength(1)

    await expect(store.run(async () => {
      await store.topics.save({
        id: 'topic-rollback', title: 'Rollback',
        status: 'active', createdAt: now, updatedAt: now, lastActiveAt: now,
      })
      throw new Error('rollback')
    })).rejects.toThrow('rollback')
    expect(await store.topics.get('topic-rollback')).toBeUndefined()
    store.close()
  })

  it('rolls nested transactions back to a savepoint without aborting the outer transaction', async () => {
    const path = await databasePath()
    const store = SqliteStore.open(path)
    const now = 1_000
    await store.run(async () => {
      await store.topics.save({
        id: 'outer-topic', title: 'Outer',
        status: 'active', createdAt: now, updatedAt: now, lastActiveAt: now,
      })
      await expect(store.transaction(async () => {
        await store.topics.save({
          id: 'inner-topic', title: 'Inner',
          status: 'active', createdAt: now, updatedAt: now, lastActiveAt: now,
        })
        throw new Error('nested rollback')
      })).rejects.toThrow('nested rollback')
    })
    expect(await store.topics.get('outer-topic')).toBeDefined()
    expect(await store.topics.get('inner-topic')).toBeUndefined()
    store.close()
  })

  it('serializes concurrent transactions and allows nested transaction calls', async () => {
    const path = await databasePath()
    const store = SqliteStore.open(path)
    const order: string[] = []
    const first = store.run(async () => {
      order.push('a1')
      await new Promise(resolve => setTimeout(resolve, 20))
      await store.transaction(async () => {
        order.push('nested')
      })
      order.push('a2')
    })
    const second = store.run(async () => {
      order.push('b1')
      order.push('b2')
    })
    await Promise.all([first, second])
    expect(order).toEqual(['a1', 'nested', 'a2', 'b1', 'b2'])
    store.close()
  })

  it('rolls back task aggregate writes when event persistence fails', async () => {
    const path = await databasePath()
    const store = SqliteStore.open(path)
    const failingEvents: EventStore = {
      append: async () => { throw new Error('event store unavailable') },
      readAfter: (cursor, limit) => store.events.readAfter(cursor, limit),
      listByAggregate: (type, id, limit) => store.events.listByAggregate(type, id, limit),
      bounds: () => store.events.bounds(),
      pruneBefore: sequence => store.events.pruneBefore(sequence),
    }
    const service = new TaskService({
      clock: { now: () => 1_000 },
      ids: new SequentialIdGenerator(),
      topics: store.topics,
      tasks: store.tasks,
      artifacts: store.artifacts,
      requests: store.requests,
      events: failingEvents,
      unitOfWork: store,
    })
    await expect(service.submit({ workspaceId: 'workspace-tx-fail', request: 'must rollback' }))
      .rejects.toThrow('event store unavailable')
    expect(await store.topics.listAll()).toHaveLength(0)
    expect(await store.tasks.listAll()).toHaveLength(0)
    store.close()
  })

  it('records transaction stats and reports slow transactions', async () => {
    const path = await databasePath()
    const observations: Array<{ durationMs: number; outcome: string }> = []
    let now = 1_000
    const store = SqliteStore.open(path, {
      slowTransactionMs: 5,
      now: () => now,
      onSlowTransaction: observation => observations.push(observation),
    })
    await store.run(async () => {
      now += 10
    })
    expect(store.transactionStats()).toMatchObject({
      total: 1, committed: 1, rolledBack: 0, slow: 1, maxDurationMs: 10,
    })
    expect(observations).toEqual([{ durationMs: 10, outcome: 'committed' }])
    await expect(store.run(async () => {
      now += 2
      throw new Error('rollback stats')
    })).rejects.toThrow('rollback stats')
    expect(store.transactionStats()).toMatchObject({ total: 2, committed: 1, rolledBack: 1 })
    store.close()
  })

  it('persists topic agent session preferences and rejects invalid references', async () => {
    const path = await databasePath()
    const store = SqliteStore.open(path)
    await store.topics.save({
      id: 'topic-pref', title: 'Preference',
      status: 'active',
      createdAt: 1_000, updatedAt: 1_000, lastActiveAt: 1_000,
    })
    await store.agentSessions.save({
      id: 'session-pref', topicId: 'topic-pref', agentId: 'agent-a', adapterId: 'opencode',
      workspaceKey: 'default', state: 'idle', createdAt: 1_000, updatedAt: 1_000,
    })
    await store.topicSessionPreferences.save({
      topicId: 'topic-pref', agentId: 'agent-a', sessionId: 'session-pref', updatedAt: 1_100,
    })
    expect(await store.topicSessionPreferences.get('topic-pref', 'agent-a')).toMatchObject({
      sessionId: 'session-pref', updatedAt: 1_100,
    })
    await expect(store.topicSessionPreferences.save({
      topicId: 'topic-pref', agentId: 'agent-b', sessionId: 'session-pref', updatedAt: 1_200,
    })).rejects.toThrow('topic session preference references invalid topic/agent/session')
    expect(store.integrityReport().ok).toBe(true)
    store.close()

    const reopened = SqliteStore.open(path)
    expect((await reopened.topicSessionPreferences.listByTopic('topic-pref'))).toHaveLength(1)
    reopened.close()
  })

  it('persists agent groups, memberships and worker grants across reopen', async () => {
    const path = await databasePath()
    const first = SqliteStore.open(path)
    await first.agentGroups.save({
      id: 'group-workers', schema: 1, name: 'Public Workers', kind: 'worker',
      scope: { kind: 'shared' }, visibility: 'public', capabilities: ['agent.prompt'],
      enabled: true, schedulingPolicy: { strategy: 'least-queue', maxConcurrentTasks: 2 },
      dataPolicy: { mode: 'ephemeral', retentionMs: 60_000, scrubScopes: ['scratch', 'cache'], restartAfterScrub: true, allowFollowUpWithinTtl: true },
      createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
    })
    await first.agentGroups.saveMember({
      groupId: 'group-workers', agentId: 'worker-a', enabled: true, weight: 2,
      addedBy: 'owner', addedAt: 1_001,
    })
    await first.agentGroups.save({
      id: 'team-topic', schema: 1, name: 'Topic Team', kind: 'team',
      scope: { kind: 'owner' }, visibility: 'private', capabilities: ['coordination.notice'],
      enabled: true, topicId: 'topic-team', coordinatorAgentId: 'team-lead-a', coordinatorEpoch: 3,
      createdBy: 'owner', createdAt: 1_004, updatedAt: 1_004,
    })
    await first.teamFederationLinks.save({
      id: 'fed-link-a', schema: 1, sourceGroupId: 'group-workers', targetGroupId: 'team-topic',
      allowedKinds: ['coordination.request', 'coordination.response'], enabled: true,
      createdBy: 'owner', createdAt: 1_005, updatedAt: 1_005,
    })
    await first.workerGrants.save({
      id: 'grant-a', schema: 1, groupId: 'group-workers', principalId: 'user-a', tenantId: 'tenant-a',
      allowedCapabilities: ['agent.prompt'], maxConcurrentTasks: 2, maxQueuedTasks: 10,
      priority: 'normal', enabled: true, createdBy: 'owner', createdAt: 1_002, updatedAt: 1_002,
    })
    await first.workerDataLeases.save({
      id: 'lease-a', schema: 1, taskId: 'task-a', groupId: 'group-workers', agentId: 'worker-a', sandboxName: 'sbx-worker-a',
      state: 'sealed', policy: { mode: 'ephemeral', retentionMs: 60_000, scrubScopes: ['scratch'], restartAfterScrub: true, allowFollowUpWithinTtl: true },
      createdAt: 1_003, sealedAt: 1_003, expiresAt: 61_003, attempts: 0,
    })
    first.close()

    const second = SqliteStore.open(path)
    expect(await second.agentGroups.get('group-workers')).toMatchObject({
      name: 'Public Workers', scope: { kind: 'shared' }, visibility: 'public',
      schedulingPolicy: { strategy: 'least-queue', maxConcurrentTasks: 2 },
      dataPolicy: { mode: 'ephemeral', retentionMs: 60_000, scrubScopes: ['scratch', 'cache'], restartAfterScrub: true, allowFollowUpWithinTtl: true },
    })
    expect(await second.agentGroups.get('team-topic')).toMatchObject({
      kind: 'team', topicId: 'topic-team', coordinatorAgentId: 'team-lead-a', coordinatorEpoch: 3,
    })
    expect(await second.teamFederationLinks.get('fed-link-a')).toMatchObject({
      sourceGroupId: 'group-workers',
      targetGroupId: 'team-topic',
      enabled: true,
    })
    expect(await second.agentGroups.listMembers('group-workers')).toMatchObject([
      { agentId: 'worker-a', weight: 2, enabled: true },
    ])
    expect(await second.agentGroups.listAllMembers()).toMatchObject([
      { groupId: 'group-workers', agentId: 'worker-a', weight: 2, enabled: true },
    ])
    expect(await second.agentGroups.listGroupsForAgent('worker-a')).toMatchObject([{ id: 'group-workers' }])
    expect(await second.workerGrants.listByGroup('group-workers')).toMatchObject([
      { id: 'grant-a', principalId: 'user-a', tenantId: 'tenant-a', enabled: true },
    ])
    expect(await second.workerDataLeases.getByTaskId('task-a')).toMatchObject({
      id: 'lease-a', agentId: 'worker-a', sandboxName: 'sbx-worker-a', state: 'sealed',
    })
    expect(await second.workerDataLeases.listDue(61_003, 10)).toMatchObject([{ id: 'lease-a' }])
    second.close()
  })

  it('persists task tree coordination fields and scoped team lead grants', async () => {
    const path = await databasePath()
    const first = SqliteStore.open(path)
    await first.topics.save({
      id: 'topic-coordination', title: 'Coordination',
      status: 'active',
      createdAt: 1_000, updatedAt: 1_000, lastActiveAt: 1_000,
    })
    await first.agentGroups.save({
      id: 'team-coordination', schema: 1, name: 'Coordination', kind: 'team', scope: { kind: 'owner' },
      visibility: 'private', capabilities: [], enabled: true, createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
    })
    await first.tasks.save({
      id: 'task-root', topicId: 'topic-coordination', seq: 1, status: 'queued', priority: 'interactive',
      risk: 'workspace-write', requestHash: 'a'.repeat(64), requestExcerpt: 'root', idempotencyKey: null,
      attachments: [], originMessageId: null, lastReportMessageId: null, agentSessionId: null, sandboxName: null,
      agentId: 'agent-lead', rootTaskId: 'task-root', coordinatorAgentId: 'agent-lead', teamGroupId: 'team-coordination',
      reportArtifactId: null, error: null, createdAt: 1_000, updatedAt: 1_000, startedAt: null, finishedAt: null,
    })
    await first.teamLeadGrants.save({
      id: 'lead-1', schema: 1, scope: { kind: 'team', teamGroupId: 'team-coordination' },
      leaderAgentId: 'agent-lead', permissions: ['team.delegate_task'], maxDelegationDepth: 2, maxFanout: 3,
      createdBy: 'owner', createdAt: 1_000,
    })
    first.close()

    const second = SqliteStore.open(path)
    expect(await second.tasks.get('task-root')).toMatchObject({
      rootTaskId: 'task-root', coordinatorAgentId: 'agent-lead', teamGroupId: 'team-coordination',
    })
    expect(await second.teamLeadGrants.listByTeam('team-coordination')).toMatchObject([{
      id: 'lead-1', leaderAgentId: 'agent-lead', permissions: ['team.delegate_task'],
    }])
    second.close()
  })

  it('queries tasks by agentSessionId and Workspace/Team/session filters across reopen', async () => {
    const path = await databasePath()
    const first = SqliteStore.open(path)
    await first.topics.save({
      id: 'topic-filter', title: 'Filter',
      status: 'active',
      createdAt: 1_000, updatedAt: 1_000, lastActiveAt: 1_000,
    })
    for (const [id, name] of [['ws-a', 'Workspace A'], ['ws-b', 'Workspace B']] as const) {
      await first.workspaces.save({
        id, name, ownerPrincipalId: 'owner', status: 'active', createdAt: 1_000, updatedAt: 1_000,
      })
    }
    const baseTask = {
      topicId: 'topic-filter', status: 'succeeded' as const, priority: 'interactive' as const,
      risk: 'workspace-write' as const, requestHash: 'f'.repeat(64), requestExcerpt: 'filtered',
      idempotencyKey: null, attachments: [], originMessageId: null, lastReportMessageId: null,
      sandboxName: null, reportArtifactId: null, error: null,
      startedAt: null, finishedAt: null,
    }
    await first.tasks.save({
      ...baseTask, id: 'task-filter-a', seq: 1, agentSessionId: 'session-a',
      workspaceId: 'ws-a', teamGroupId: 'team-a', createdAt: 1_000, updatedAt: 1_000,
    })
    await first.tasks.save({
      ...baseTask, id: 'task-filter-b', seq: 2, agentSessionId: 'session-a',
      workspaceId: 'ws-a', teamGroupId: 'team-b', createdAt: 2_000, updatedAt: 2_000,
    })
    await first.tasks.save({
      ...baseTask, id: 'task-filter-c', seq: 3, agentSessionId: 'session-b',
      workspaceId: 'ws-b', teamGroupId: 'team-a', createdAt: 3_000, updatedAt: 3_000,
    })
    first.close()

    const second = SqliteStore.open(path)
    expect((await second.tasks.listByAgentSession('session-a')).map(task => task.id)).toEqual([
      'task-filter-a', 'task-filter-b',
    ])
    expect((await second.tasks.listPage({ workspaceId: 'ws-a', limit: 10, offset: 0 })).map(task => task.id)).toEqual([
      'task-filter-b', 'task-filter-a',
    ])
    expect((await second.tasks.listPage({ teamGroupId: 'team-a', limit: 10, offset: 0 })).map(task => task.id)).toEqual([
      'task-filter-c', 'task-filter-a',
    ])
    expect((await second.tasks.listPage({ agentSessionId: 'session-a', limit: 10, offset: 0 })).map(task => task.id)).toEqual([
      'task-filter-b', 'task-filter-a',
    ])
    second.close()
  })

  it('persists proposals, work tasks, links and task execution grants across reopen', async () => {
    const path = await databasePath()
    const first = SqliteStore.open(path)
    const proposal: TaskProposal = {
      proposalId: 'proposal-sqlite-1',
      topicId: 'topic-sqlite-1',
      title: 'SQLite proposal',
      motivation: 'persist',
      goal: 'persist proposal',
      scope: 'test',
      acceptanceCriteria: [{ criterionId: 'ac-1', description: 'done', status: 'pending' }],
      expectedOutputs: [{ kind: 'answer', description: 'summary' }],
      plan: [{ step: 'work' }],
      risk: 'low',
      origin: 'user',
      sourceTurnIds: [],
      planVersion: 1,
      planDigest: 'sha256:test',
      status: 'approved',
      createdAt: 1_000,
      updatedAt: 2_000,
    }
    const task: WorkTask = {
      taskId: 'worktask-sqlite-1',
      topicId: 'topic-sqlite-1',
      title: 'SQLite work task',
      status: 'succeeded',
      createdFromTurnIds: [],
      approvedPlanVersion: 1,
      resultSummary: 'done',
      artifactCount: 2,
      createdAt: 2_000,
      updatedAt: 3_000,
    }
    const link: ProposalTaskLink = {
      proposalId: proposal.proposalId,
      taskId: task.taskId,
      role: 'implements',
      createdAt: 2_000,
    }
    const run: AgentRun = {
      runId: 'agent-run-sqlite-1',
      sessionId: 'session-1',
      agentId: 'agent-1',
      agentSessionId: 'agent-session-1',
      taskId: task.taskId,
      status: 'succeeded',
      inputMessageId: 'message-1',
      outputMessageIds: ['message-2'],
      startedAt: 2_000,
      endedAt: 3_000,
    }
    const grant: TaskExecutionGrant = {
      grantId: 'teg-sqlite-1',
      granteeAgentId: 'leader-1',
      topicId: proposal.topicId,
      allowedRisk: 'low',
      expiresAt: 10_000,
      createdBy: 'user-1',
      createdAt: 1_000,
    }
    await first.proposals.save(proposal)
    await first.workTasks.save(task)
    await first.proposalTaskLinks.saveLink(link)
    await first.taskExecutionGrants.save(grant)
    await first.agentRuns.save(run)
    first.close()

    const second = SqliteStore.open(path)
    await expect(second.proposals.get(proposal.proposalId)).resolves.toMatchObject({ title: 'SQLite proposal' })
    await expect(second.proposals.listByTopic(proposal.topicId)).resolves.toHaveLength(1)
    await expect(second.workTasks.get(task.taskId)).resolves.toMatchObject({ resultSummary: 'done', artifactCount: 2 })
    await expect(second.proposalTaskLinks.listByProposal(proposal.proposalId)).resolves.toMatchObject([{ taskId: task.taskId }])
    await expect(second.taskExecutionGrants.get(grant.grantId)).resolves.toMatchObject({ granteeAgentId: 'leader-1' })
    await expect(second.agentRuns.listByTask(task.taskId)).resolves.toMatchObject([{ runId: run.runId, status: 'succeeded' }])
    await expect(second.agentRuns.listBySession('session-1')).resolves.toHaveLength(1)
    second.close()
  })

  it('persists Workspace rows and additive workspaceId fields across execution and proposal records', async () => {
    const path = await databasePath()
    const store = SqliteStore.open(path)
    const now = 1_000
    await store.topics.save({
      id: 'topic-workspace', title: 'Workspace topic',
      status: 'active',
      createdAt: now, updatedAt: now, lastActiveAt: now,
    })
    await store.workspaces.save({
      id: 'workspace-explicit',
      name: 'Explicit project',
      ownerPrincipalId: 'local-owner',
      root: { kind: 'shared-folder', resourceId: 'shared-project-1' },
      defaultAgentId: 'agent-1',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    })
    expect(await store.workspaces.get('workspace-explicit')).toMatchObject({
      name: 'Explicit project',
      root: { kind: 'shared-folder', resourceId: 'shared-project-1' },
      defaultAgentId: 'agent-1',
    })
    await store.agentSessions.save({
      id: 'session-workspace', topicId: 'topic-workspace', workspaceId: 'workspace-explicit',
      agentId: 'agent-1', adapterId: 'fake', workspaceKey: 'default', state: 'idle',
      createdAt: now, updatedAt: now,
    })
    const taskService = new TaskService({
      clock: { now: () => now }, ids: new SequentialIdGenerator(),
      topics: store.topics, tasks: store.tasks, artifacts: store.artifacts,
      requests: store.requests, events: store.events,
    })
    const submitted = await taskService.submit({
      topicId: 'topic-workspace', workspaceId: 'workspace-explicit',
      request: 'persist workspace scope', agentId: 'agent-1',
    })
    await store.schedules.save({
      id: 'schedule-workspace', topicId: 'topic-workspace', workspaceId: 'workspace-explicit',
      teamGroupId: 'team-1',
      title: 'Workspace schedule', request: 'work', status: 'active',
      trigger: { type: 'interval', everyMs: 60_000 }, missedRunPolicy: 'run_once',
      sessionMode: 'new', priority: 'background', risk: 'workspace-write',
      nextRunAt: now + 60_000, lastRunAt: null, lastTaskId: null, lastError: null,
      createdAt: now, updatedAt: now, completedAt: null,
    })
    await store.conversationRoutes.save({
      connectorId: 'connector-1', conversationKey: 'chat-workspace', topicId: 'topic-workspace',
      workspaceId: 'workspace-explicit', activeAgentId: 'agent-1',
      selectedBy: { kind: 'user', id: 'owner' }, updatedAt: now,
    })
    const proposal: TaskProposal = {
      proposalId: 'proposal-workspace', topicId: 'topic-workspace', workspaceId: 'workspace-explicit',
      teamGroupId: 'team-1', parentTaskId: 'parent-1', rootTaskId: 'root-1',
      title: 'Workspace proposal', motivation: 'm', goal: 'g', scope: 's',
      acceptanceCriteria: [], expectedOutputs: [], plan: [], risk: 'low', origin: 'user',
      sourceTurnIds: [], planVersion: 1, planDigest: 'sha256:workspace', status: 'draft',
      createdAt: now, updatedAt: now,
    }
    await store.proposals.save(proposal)
    await store.workTasks.save({
      taskId: 'worktask-workspace', topicId: 'topic-workspace', workspaceId: 'workspace-explicit',
      teamGroupId: 'team-1', parentTaskId: 'parent-1', rootTaskId: 'root-1',
      title: 'Workspace work task', status: 'approved', createdFromTurnIds: [],
      approvedPlanVersion: 1, createdAt: now, updatedAt: now,
    })
    await store.taskExecutionGrants.save({
      grantId: 'grant-workspace', granteeAgentId: 'agent-1', topicId: 'topic-workspace',
      workspaceId: 'workspace-explicit', teamGroupId: 'team-1', rootTaskId: 'root-1',
      allowedRisk: 'low', expiresAt: now + 60_000,
      createdBy: 'owner', createdAt: now,
    })
    store.close()

    const reopened = SqliteStore.open(path)
    expect(await reopened.agentSessions.get('session-workspace')).toMatchObject({ workspaceId: 'workspace-explicit' })
    expect(await reopened.tasks.get(submitted.task.id)).toMatchObject({ workspaceId: 'workspace-explicit' })
    expect(await reopened.tasks.listByWorkspace?.('workspace-explicit')).toMatchObject([{ id: submitted.task.id }])
    expect(await reopened.agentSessions.listByWorkspace?.('workspace-explicit')).toMatchObject([{ id: 'session-workspace' }])
    expect(await reopened.schedules.get('schedule-workspace')).toMatchObject({
      workspaceId: 'workspace-explicit', teamGroupId: 'team-1',
    })
    expect(await reopened.schedules.listPage({
      workspaceId: 'workspace-explicit', teamGroupId: 'team-1', limit: 10, offset: 0,
    })).toMatchObject([{ id: 'schedule-workspace' }])
    expect(await reopened.conversationRoutes.get('connector-1', 'chat-workspace')).toMatchObject({ workspaceId: 'workspace-explicit' })
    expect(await reopened.proposals.get('proposal-workspace')).toMatchObject({
      workspaceId: 'workspace-explicit', teamGroupId: 'team-1', parentTaskId: 'parent-1', rootTaskId: 'root-1',
    })
    expect(await reopened.workTasks.get('worktask-workspace')).toMatchObject({
      workspaceId: 'workspace-explicit', teamGroupId: 'team-1', parentTaskId: 'parent-1', rootTaskId: 'root-1',
    })
    expect(await reopened.taskExecutionGrants.get('grant-workspace')).toMatchObject({
      workspaceId: 'workspace-explicit', teamGroupId: 'team-1', rootTaskId: 'root-1',
    })
    expect(reopened.integrityReport()).toMatchObject({ ok: true, issues: [] })
    reopened.close()
  })

  it('migration 31 derives a virtual Workspace per Topic and backfills every additive workspaceId column', async () => {
    const path = await databasePath()
    const first = SqliteStore.open(path)
    const now = 1_000
    await first.topics.save({
      id: 'topic-legacy-scope', title: 'Legacy scope',
      status: 'active',
      defaultAgentId: 'agent-legacy', createdAt: now, updatedAt: now, lastActiveAt: now,
    })
    await first.agentSessions.save({
      id: 'session-legacy-scope', topicId: 'topic-legacy-scope', agentId: 'agent-legacy',
      adapterId: 'fake', workspaceKey: 'legacy-workspace-key', state: 'idle', createdAt: now, updatedAt: now,
    })
    const taskService = new TaskService({
      clock: { now: () => now }, ids: new SequentialIdGenerator(),
      topics: first.topics, tasks: first.tasks, artifacts: first.artifacts,
      requests: first.requests, events: first.events,
    })
    const submitted = await taskService.submit({
      topicId: 'topic-legacy-scope', request: 'legacy task', agentId: 'agent-legacy',
    })
    await first.schedules.save({
      id: 'schedule-legacy-scope', topicId: 'topic-legacy-scope', title: 'Legacy schedule', request: 'work',
      status: 'active', trigger: { type: 'interval', everyMs: 60_000 }, missedRunPolicy: 'run_once',
      sessionMode: 'new', priority: 'background', risk: 'workspace-write', nextRunAt: now + 60_000,
      lastRunAt: null, lastTaskId: null, lastError: null, createdAt: now, updatedAt: now, completedAt: null,
    })
    await first.conversationRoutes.save({
      connectorId: 'connector-legacy', conversationKey: 'chat-legacy-scope', topicId: 'topic-legacy-scope',
      activeAgentId: 'agent-legacy', selectedBy: { kind: 'system' }, updatedAt: now,
    })
    await first.proposals.save({
      proposalId: 'proposal-legacy-scope', topicId: 'topic-legacy-scope', title: 'Legacy proposal',
      motivation: 'm', goal: 'g', scope: 's', acceptanceCriteria: [], expectedOutputs: [], plan: [],
      risk: 'low', origin: 'user', sourceTurnIds: [], planVersion: 1, planDigest: 'sha256:legacy',
      status: 'draft', createdAt: now, updatedAt: now,
    })
    await first.workTasks.save({
      taskId: 'worktask-legacy-scope', topicId: 'topic-legacy-scope', title: 'Legacy work task',
      status: 'approved', createdFromTurnIds: [], approvedPlanVersion: 1, createdAt: now, updatedAt: now,
    })
    await first.taskExecutionGrants.save({
      grantId: 'grant-legacy-scope', granteeAgentId: 'agent-legacy', topicId: 'topic-legacy-scope',
      allowedRisk: 'low', expiresAt: now + 60_000, createdBy: 'owner', createdAt: now,
    })
    first.close()

    // Re-run migration 31 as if opening an existing v30 database.
    const legacyDb = new DatabaseSync(path)
    legacyDb.prepare('DELETE FROM schema_migrations WHERE version = 31').run()
    legacyDb.close()

    const migrated = SqliteStore.open(path)
    const expected = 'workspace-legacy-topic-legacy-scope'
    expect(await migrated.workspaces.get(expected)).toMatchObject({
      id: expected,
      name: 'Legacy scope',
      ownerPrincipalId: 'local-owner',
      defaultAgentId: 'agent-legacy',
      status: 'active',
    })
    expect((await migrated.workspaces.get(expected))?.root).toBeUndefined()
    expect(await migrated.agentSessions.get('session-legacy-scope')).toMatchObject({ workspaceId: expected })
    expect(await migrated.tasks.get(submitted.task.id)).toMatchObject({ workspaceId: expected })
    expect(await migrated.schedules.get('schedule-legacy-scope')).toMatchObject({ workspaceId: expected })
    expect(await migrated.conversationRoutes.get('connector-legacy', 'chat-legacy-scope')).toMatchObject({ workspaceId: expected })
    expect(await migrated.proposals.get('proposal-legacy-scope')).toMatchObject({ workspaceId: expected })
    expect(await migrated.workTasks.get('worktask-legacy-scope')).toMatchObject({ workspaceId: expected })
    expect(await migrated.taskExecutionGrants.get('grant-legacy-scope')).toMatchObject({ workspaceId: expected })
    expect(migrated.integrityReport()).toMatchObject({ ok: true, issues: [] })
    migrated.close()
  })

  it('persists Agent+Workspace session preferences across reopen', async () => {
    const path = await databasePath()
    const first = SqliteStore.open(path)
    await first.agentSessionPreferences.save({
      agentId: 'agent-pref', workspaceId: 'workspace-pref', sessionId: 'session-pref-1', updatedAt: 1_000,
    })
    await first.agentSessionPreferences.save({
      agentId: 'agent-pref', workspaceId: 'workspace-pref', sessionId: 'session-pref-2', updatedAt: 2_000,
    })
    expect(await first.agentSessionPreferences.get('agent-pref', 'workspace-pref')).toMatchObject({
      sessionId: 'session-pref-2',
    })
    first.close()

    const reopened = SqliteStore.open(path)
    expect(await reopened.agentSessionPreferences.get('agent-pref', 'workspace-pref')).toMatchObject({
      agentId: 'agent-pref', workspaceId: 'workspace-pref', sessionId: 'session-pref-2', updatedAt: 2_000,
    })
    expect(await reopened.agentSessionPreferences.listByWorkspace('workspace-pref')).toHaveLength(1)
    await reopened.agentSessionPreferences.delete('agent-pref', 'workspace-pref')
    expect(await reopened.agentSessionPreferences.get('agent-pref', 'workspace-pref')).toBeUndefined()
    reopened.close()
  })

  it('upgrades a populated v35 database to nullable topic_id contract without losing rows or columns', async () => {
    const path = await databasePath()
    const legacy = new DatabaseSync(path)
    legacy.exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL);`)
    for (const migration of SQLITE_STORE_MIGRATIONS.filter(item => item.version <= 35)) {
      if (migration.sql.trim() !== '') legacy.exec(migration.sql)
      migration.apply?.(legacy)
      legacy.prepare('INSERT INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
        .run(migration.version, migration.name, 1_000)
    }
    const tables = ['tasks', 'agent_sessions', 'schedules', 'task_proposals', 'work_tasks', 'task_execution_grants', 'conversation_routes'] as const
    const columnsBefore = Object.fromEntries(tables.map(table => [
      table,
      (legacy.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>).map(row => row.name),
    ])) as Record<(typeof tables)[number], string[]>
    const triggerCountBefore = (legacy.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'trigger'").get() as { count: number }).count
    for (const table of tables) {
      const topicColumn = (legacy.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string; notnull: number }>)
        .find(row => row.name === 'topic_id')
      expect(topicColumn?.notnull, `${table}.topic_id should be NOT NULL at v35`).toBe(1)
    }

    legacy.prepare(`
      INSERT INTO topics (id, conversation_key, display_no, title, workspace_key, status, active_task_id, created_at, updated_at, last_active_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('topic-v35', 'chat-v35', '1', 'Legacy V35', 'default', 'active', null, 1_000, 1_000, 1_000)
    legacy.prepare(`
      INSERT INTO tasks (id, topic_id, seq, status, priority, risk, request_hash, request_excerpt, attachments_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('task-v35', 'topic-v35', 1, 'queued', 'interactive', 'workspace-write', 'hash-v35', 'v35 task', '[]', 1_000, 1_000)
    legacy.prepare(`
      INSERT INTO agent_sessions (id, topic_id, agent_id, adapter_id, workspace_key, state, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('session-v35', 'topic-v35', 'agent-v35', 'opencode', 'default', 'idle', 1_000, 1_000)
    legacy.prepare(`
      INSERT INTO schedules (id, topic_id, title, request_text, status, trigger_kind, missed_run_policy, session_mode, priority, risk, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('schedule-v35', 'topic-v35', 'V35 schedule', 'run v35', 'active', 'interval', 'skip', 'new', 'interactive', 'workspace-write', 1_000, 1_000)
    legacy.prepare(`
      INSERT INTO task_proposals (proposal_id, topic_id, status, plan_version, plan_digest, data_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('proposal-v35', 'topic-v35', 'approved', 1, 'digest-v35', JSON.stringify({ proposalId: 'proposal-v35', topicId: 'topic-v35', title: 'V35 proposal' }), 1_000, 1_000)
    legacy.prepare(`
      INSERT INTO work_tasks (task_id, topic_id, status, approved_plan_version, data_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run('work-v35', 'topic-v35', 'approved', 1, JSON.stringify({ taskId: 'work-v35', topicId: 'topic-v35', title: 'V35 work' }), 1_000, 1_000)
    legacy.prepare(`
      INSERT INTO task_execution_grants (grant_id, topic_id, grantee_agent_id, expires_at, data_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run('grant-v35', 'topic-v35', 'agent-v35', 9_999, JSON.stringify({ grantId: 'grant-v35', topicId: 'topic-v35', granteeAgentId: 'agent-v35' }), 1_000)
    legacy.prepare(`
      INSERT INTO conversation_routes (connector_id, conversation_key, topic_id, active_agent_id, selected_by_kind, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run('connector-v35', 'chat-v35', 'topic-v35', 'agent-v35', 'user', 1_000)
    legacy.prepare(`
      INSERT INTO leases (id, task_id, topic_id, owner_id, acquired_at, heartbeat_at, expires_at, ttl_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('lease-v35', 'task-v35', 'topic-v35', 'worker-v35', 1_000, 1_000, 9_999, 1_000)
    legacy.close()

    const store = SqliteStore.open(path)
    expect(store.schemaVersion()).toBe(42)
    expect(await store.tasks.get('task-v35')).toMatchObject({ id: 'task-v35', topicId: 'topic-v35', status: 'queued' })
    expect(await store.agentSessions.get('session-v35')).toMatchObject({ topicId: 'topic-v35', agentId: 'agent-v35' })
    expect(await store.schedules.get('schedule-v35')).toMatchObject({ topicId: 'topic-v35', title: 'V35 schedule' })
    expect(await store.proposals.get('proposal-v35')).toMatchObject({ proposalId: 'proposal-v35', topicId: 'topic-v35' })
    expect(await store.workTasks.get('work-v35')).toMatchObject({ taskId: 'work-v35', topicId: 'topic-v35' })
    expect(await store.taskExecutionGrants.get('grant-v35')).toMatchObject({ grantId: 'grant-v35', topicId: 'topic-v35' })
    expect(await store.conversationRoutes.get('connector-v35', 'chat-v35')).toMatchObject({
      topicId: 'topic-v35', activeAgentId: 'agent-v35',
    })
    expect(await store.leases.findByTaskId('task-v35')).toMatchObject({
      topicId: 'topic-v35', ownerId: 'worker-v35',
    })
    store.close()

    // Contract and rollback drill: every v35 column survives, topic_id is now
    // nullable, null rows are accepted, but non-null dangling Topic ids still
    // fail the topic trigger. The new route/session trigger validates hard
    // Agent + Workspace scope rather than requiring a Topic label.
    const raw = new DatabaseSync(path)
    for (const table of tables) {
      const columnsAfter = (raw.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string; notnull: number }>)
      const expectedColumns = table === 'tasks'
        ? [
            ...columnsBefore[table]!,
            'title',
            'result_path',
            'origin_connector_id',
            'origin_principal_id',
            'origin_conversation_key',
            'origin_workspace_id',
            'origin_agent_session_id',
          ]
        : columnsBefore[table]
      expect(columnsAfter.map(row => row.name)).toEqual(expectedColumns)
      expect(columnsAfter.find(row => row.name === 'topic_id')?.notnull).toBe(0)
    }
    expect((raw.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'trigger'").get() as { count: number }).count)
      .toBe(triggerCountBefore)
    const topicColumnsAfter = (raw.prepare('PRAGMA table_info(topics)').all() as unknown as Array<{ name: string }>)
      .map(row => row.name)
    expect(topicColumnsAfter).not.toContain('conversation_key')
    expect(topicColumnsAfter).not.toContain('display_no')
    expect(topicColumnsAfter).not.toContain('workspace_key')
    expect(topicColumnsAfter).not.toContain('active_task_id')
    expect(topicColumnsAfter).not.toContain('concurrency_policy')
    raw.prepare(`
      INSERT INTO tasks (id, topic_id, seq, status, priority, risk, request_hash, request_excerpt, attachments_json, created_at, updated_at)
      VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('task-null-topic', 2, 'queued', 'interactive', 'workspace-write', 'hash-null', 'no topic', '[]', 2_000, 2_000)
    raw.prepare(`
      INSERT INTO agent_sessions (id, topic_id, agent_id, adapter_id, workspace_key, state, created_at, updated_at, workspace_id)
      VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)
    `).run('session-null-topic', 'agent-null-topic', 'opencode', 'default', 'idle', 2_000, 2_000, 'workspace-null-topic')
    raw.prepare(`
      INSERT INTO conversation_routes (connector_id, conversation_key, topic_id, active_agent_id, active_agent_session_id, selected_by_kind, updated_at, workspace_id)
      VALUES (?, ?, NULL, ?, ?, ?, ?, ?)
    `).run('connector-null-topic', 'chat-null-topic', 'agent-null-topic', 'session-null-topic', 'system', 2_000, 'workspace-null-topic')
    const leaseColumns = raw.prepare('PRAGMA table_info(leases)').all() as unknown as Array<{ name: string; notnull: number }>
    expect(leaseColumns.find(row => row.name === 'topic_id')?.notnull).toBe(0)
    raw.prepare(`
      INSERT INTO leases (id, task_id, topic_id, owner_id, acquired_at, heartbeat_at, expires_at, ttl_ms)
      VALUES (?, ?, NULL, ?, ?, ?, ?, ?)
    `).run('lease-null-topic', 'task-null-topic', 'owner-null-topic', 2_000, 2_000, 9_999, 1_000)
    expect(() => raw.prepare(`
      INSERT INTO tasks (id, topic_id, seq, status, priority, risk, request_hash, request_excerpt, attachments_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('task-bad-topic', 'missing-topic', 3, 'queued', 'interactive', 'workspace-write', 'hash-bad', 'bad topic', '[]', 2_000, 2_000))
      .toThrow('tasks.topic_id references missing topic')
    expect(() => raw.prepare(`
      INSERT INTO conversation_routes (connector_id, conversation_key, topic_id, active_agent_id, active_agent_session_id, selected_by_kind, updated_at, workspace_id)
      VALUES (?, ?, NULL, ?, ?, ?, ?, ?)
    `).run('connector-bad-workspace', 'chat-bad-workspace', 'agent-null-topic', 'session-null-topic', 'system', 2_000, 'workspace-other'))
      .toThrow('conversation_routes.active_agent_session_id references invalid agent session')
    raw.close()

    const reopened = SqliteStore.open(path)
    expect((await reopened.tasks.get('task-null-topic'))?.status).toBe('queued')
    expect((await reopened.agentSessions.get('session-null-topic'))?.agentId).toBe('agent-null-topic')
    expect((await reopened.conversationRoutes.get('connector-null-topic', 'chat-null-topic'))?.activeAgentSessionId)
      .toBe('session-null-topic')
    expect((await reopened.leases.findByTaskId('task-null-topic'))?.topicId).toBeUndefined()
    reopened.close()
  })

  it('creates a consistent VACUUM INTO backup that can be reopened', async () => {
    const path = await databasePath()
    const store = SqliteStore.open(path)
    const now = 1_000
    await store.topics.save({
      id: 'topic-backup', title: 'Backup',
      status: 'active',
      createdAt: now, updatedAt: now, lastActiveAt: now,
    })
    const backupPath = join(path, '..', 'backup.db')
    const result = await store.backupTo(backupPath)
    expect(result.bytes).toBeGreaterThan(0)
    expect((await stat(backupPath)).mode & 0o777).toBe(0o600)
    store.close()

    const reopened = SqliteStore.open(backupPath)
    expect(await reopened.topics.get('topic-backup')).toMatchObject({ title: 'Backup' })
    expect(reopened.schemaVersion()).toBe(42)
    reopened.close()
  })

  it('upgrades a populated v5 database and activates relationship triggers', async () => {
    const path = await databasePath()
    const legacy = new DatabaseSync(path)
    legacy.exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL);`)
    for (const migration of SQLITE_STORE_MIGRATIONS.filter(item => item.version <= 5)) {
      legacy.exec(migration.sql)
      legacy.prepare('INSERT INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
        .run(migration.version, migration.name, 1_000)
    }
    legacy.prepare(`
      INSERT INTO topics (id, conversation_key, display_no, title, workspace_key, status, active_task_id, created_at, updated_at, last_active_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('legacy-topic', 'legacy', '1', 'Legacy', 'default', 'active', null, 1_000, 1_000, 1_000)
    legacy.close()

    const store = SqliteStore.open(path)
    expect(store.schemaVersion()).toBe(42)
    expect(await store.topics.get('legacy-topic')).toMatchObject({ title: 'Legacy' })
    await expect(store.artifacts.save({
      id: 'bad-artifact', taskId: 'missing-task', kind: 'report', fileName: 'bad.md',
      bytes: 1, sha256: 'a'.repeat(64), storageRef: '.she/bad.md', createdAt: 1_000,
    })).rejects.toThrow('artifacts.task_id references missing task')
    store.close()
  })

  it('prunes old backup files while keeping the newest configured count', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-backups-'))
    cleanup.push(async () => rm(dir, { recursive: true, force: true }))
    const names = ['she-a.db', 'she-b.db', 'she-c.db']
    for (const [index, name] of names.entries()) {
      const path = join(dir, name)
      await writeFile(path, 'x')
      const at = new Date(1_000 + index * 10_000)
      await utimes(path, at, at)
    }
    const result = await pruneBackups(dir, 2)
    expect(result.kept).toHaveLength(2)
    expect(result.removed).toHaveLength(1)
    expect(result.removed[0]).toContain('she-a.db')
  })


  it('repairs the migration-version collision that left user_agent_grants missing', async () => {
    const path = await databasePath()
    const legacy = new DatabaseSync(path)
    legacy.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL);')
    for (const migration of SQLITE_STORE_MIGRATIONS.filter(item => item.version <= 23)) {
      legacy.exec(migration.sql)
      legacy.prepare('INSERT INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
        .run(migration.version, migration.name, 1_000)
    }
    legacy.close()

    const store = SqliteStore.open(path)
    expect(store.schemaVersion()).toBe(42)
    expect(await store.userAgentGrants.listAll()).toEqual([])
    expect(await store.conversationEntryRoutes.listAll()).toEqual([])
    await store.topics.save({
      id: 'topic-compat', title: 'Compat',
      status: 'active',
      createdAt: 1_000, updatedAt: 1_000, lastActiveAt: 1_000,
    })
    await store.conversationRoutes.save({
      connectorId: 'feishu-owner',
      conversationKey: 'chat-compat',
      topicId: 'topic-compat',
      activeAgentId: 'agent-compat',
      selectedBy: { kind: 'user', id: 'feishu:owner' },
      updatedAt: 2_000,
    })
    expect(await store.conversationRoutes.get('feishu-owner', 'chat-compat')).toMatchObject({
      activeAgentId: 'agent-compat',
    })
    store.close()
  })

  it('migrates approval-line entry routes out of the legacy conversation_routes table', async () => {
    const path = await databasePath()
    const legacy = new DatabaseSync(path)
    legacy.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL);')
    for (const migration of SQLITE_STORE_MIGRATIONS.filter(item => item.version <= 19)) {
      legacy.exec(migration.sql)
      legacy.prepare('INSERT INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
        .run(migration.version, migration.name, 1_000)
    }
    for (const version of [20, 21, 22, 23]) {
      legacy.prepare('INSERT INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
        .run(version, `approval-line migration ${String(version)}`, 1_000)
    }
    legacy.exec(`
      CREATE TABLE conversation_routes (
        id TEXT PRIMARY KEY,
        connector_id TEXT NOT NULL,
        platform_user_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        entry_agent_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        topic_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(connector_id, platform_user_id, conversation_id)
      );
    `)
    legacy.prepare(`
      INSERT INTO conversation_routes (id, connector_id, platform_user_id, conversation_id, entry_agent_id, mode, topic_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('route-approval', 'feishu-owner', 'feishu:user', 'chat-1', 'agent-a', 'direct', null, 1_000, 2_000)
    legacy.close()

    const store = SqliteStore.open(path)
    expect(store.schemaVersion()).toBe(42)
    expect(await store.conversationEntryRoutes.get('route-approval')).toMatchObject({
      connectorId: 'feishu-owner',
      platformUserId: 'feishu:user',
      conversationId: 'chat-1',
      entryAgentId: 'agent-a',
    })
    expect(await store.userAgentGrants.listAll()).toEqual([])
    store.close()
  })

  it('keyset-paginates aggregate events newest-first without gaps', async () => {
    const path = await databasePath()
    const store = SqliteStore.open(path)
    await store.events.append(Array.from({ length: 5 }, (_, index) => ({
      eventId: `event-page-${String(index + 1)}`,
      aggregateType: 'topic' as const,
      aggregateId: 'topic-page',
      type: 'topic.created' as const,
      occurredAt: 1_000 + index,
      payload: { topicId: 'topic-page', index },
    })))
    const first = await store.events.listByAggregatePageDesc('topic', 'topic-page', null, 2)
    expect(first.events.map(item => item.event.eventId)).toEqual(['event-page-5', 'event-page-4'])
    expect(first.hasMore).toBe(true)
    expect(first.nextCursor).toBe(first.events[1]?.cursor)
    const second = await store.events.listByAggregatePageDesc('topic', 'topic-page', first.nextCursor, 2)
    expect(second.events.map(item => item.event.eventId)).toEqual(['event-page-3', 'event-page-2'])
    expect(second.hasMore).toBe(true)
    const third = await store.events.listByAggregatePageDesc('topic', 'topic-page', second.nextCursor, 2)
    expect(third.events.map(item => item.event.eventId)).toEqual(['event-page-1'])
    expect(third.hasMore).toBe(false)
    expect(await store.events.listByAggregatePageDesc('topic', 'topic-page', third.nextCursor, 2))
      .toMatchObject({ events: [], hasMore: false })
    store.close()
  })
})
