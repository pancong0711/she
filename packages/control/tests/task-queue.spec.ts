import { describe, expect, it } from 'vitest'
import {
  InMemoryArtifactRepository,
  InMemoryEventStore,
  InMemoryLeaseRepository,
  InMemoryTaskRepository,
  InMemoryTaskRequestStore,
  InMemoryTopicRepository,
  SequentialIdGenerator,
  TaskQueue,
  TaskService,
  TaskServiceError,
  type Task,
} from '@she/control'

class FixedClock {
  constructor(private value: number) {}
  now(): number {
    return this.value
  }
  advance(ms: number): void {
    this.value += ms
  }
}

function createHarness(options: { workspaceWriteLock?: boolean; defaultLeaseTtlMs?: number } = {}) {
  const clock = new FixedClock(1_000)
  const ids = new SequentialIdGenerator()
  const events = new InMemoryEventStore()
  const topics = new InMemoryTopicRepository()
  const tasks = new InMemoryTaskRepository()
  const artifacts = new InMemoryArtifactRepository()
  const requests = new InMemoryTaskRequestStore()
  const leases = new InMemoryLeaseRepository()
  const deps = { clock, ids, topics, tasks, artifacts, requests, events, leases }
  return {
    clock,
    ids,
    events,
    topics,
    tasks,
    requests,
    leases,
    service: new TaskService(deps),
    queue: new TaskQueue(deps, {
      defaultLeaseTtlMs: options.defaultLeaseTtlMs ?? 100,
      ...(options.workspaceWriteLock === undefined ? {} : { workspaceWriteLock: options.workspaceWriteLock }),
    }),
  }
}

describe('TaskQueue v2', () => {
  it('claims a task even when its Topic label is archived', async () => {
    const { service, queue, topics } = createHarness()
    await topics.save({
      id: 'topic-archived', title: 'Archived label', status: 'active',
      createdAt: 900, updatedAt: 900, lastActiveAt: 900,
    })
    const submitted = await service.submit({
      topicId: 'topic-archived',
      workspaceId: 'workspace-1',
      request: 'run without active topic',
    })
    const topic = await topics.get('topic-archived')
    if (topic === undefined) throw new Error('topic expected')
    await topics.save({ ...topic, status: 'archived' })

    const claimed = await queue.claimNext({ ownerId: 'worker-1' })
    expect(claimed?.task.id).toBe(submitted.task.id)
    expect(claimed?.task.status).toBe('dispatching')
    expect(claimed?.topic?.status).toBe('archived')
  })

  it('claims a task whose Topic row is missing entirely (topicId is a tag snapshot)', async () => {
    const { service, tasks, requests, queue, ids, clock } = createHarness()
    const template = await service.submit({ workspaceId: 'workspace-1', request: 'template' })
    await service.cancelTask(template.task.id, 'template cleanup')
    const orphan: Task = {
      ...template.task,
      id: ids.next('task'),
      topicId: 'topic-missing-row',
      seq: 1,
      status: 'queued',
      createdAt: clock.now() + 10,
      updatedAt: clock.now() + 10,
    }
    await tasks.save(orphan)
    await requests.put(orphan.id, 'orphan task request')

    const claimed = await queue.claimNext({ ownerId: 'worker-1' })
    expect(claimed?.task.id).toBe(orphan.id)
    expect(claimed?.topic).toBeUndefined()
  })

  it('serializes the same AgentSession across different Topics and Workspaces', async () => {
    const { service, queue, clock } = createHarness()
    const first = await service.submit({
      workspaceId: 'workspace-1',
      request: 'session first', agentId: 'agent-a', agentSessionId: 'session-shared', sessionMode: 'reuse',
    })
    const second = await service.submit({
      workspaceId: 'workspace-2',
      request: 'session second', agentId: 'agent-a', agentSessionId: 'session-shared', sessionMode: 'reuse',
    })

    const claimed = await queue.claimNext({ ownerId: 'worker-1' })
    expect(claimed?.task.id).toBe(first.task.id)
    expect(await queue.claimNext({ ownerId: 'worker-2' })).toBeUndefined()
    clock.advance(10)
    await service.transitionTask(first.task.id, 'failed', 'test')
    expect((await queue.claimNext({ ownerId: 'worker-3' }))?.task.id).toBe(second.task.id)
  })

  it('holds a Workspace write lock for active writers while read-only tasks may run', async () => {
    const { service, queue, clock } = createHarness()
    const writerOne = await service.submit({
      workspaceId: 'workspace-shared',
      request: 'write one', agentId: 'agent-a', agentSessionId: 'session-a', sessionMode: 'reuse',
      risk: 'workspace-write',
    })
    const writerTwo = await service.submit({
      workspaceId: 'workspace-shared',
      request: 'write two', agentId: 'agent-b', agentSessionId: 'session-b', sessionMode: 'reuse',
      risk: 'workspace-write',
    })
    const reader = await service.submit({
      workspaceId: 'workspace-shared',
      request: 'read only', agentId: 'agent-c', agentSessionId: 'session-c', sessionMode: 'reuse',
      risk: 'read-only',
    })

    const first = await queue.claimNext({ ownerId: 'worker-1' })
    expect(first?.task.id).toBe(writerOne.task.id)

    // The second writer is blocked by the Workspace write lock; the read-only
    // task in the same Workspace can still run because it holds no write lock.
    const second = await queue.claimNext({ ownerId: 'worker-2' })
    expect(second?.task.id).toBe(reader.task.id)
    expect(await queue.claimNext({ ownerId: 'worker-3' })).toBeUndefined()
    expect((await service.getTask(writerTwo.task.id))?.status).toBe('queued')

    clock.advance(10)
    await service.transitionTask(writerOne.task.id, 'failed', 'test')
    // A read-only task does not hold the write lock, so the next writer can run.
    expect((await queue.claimNext({ ownerId: 'worker-4' }))?.task.id).toBe(writerTwo.task.id)
  })

  it('lets personal-shared-folder workers bypass the Workspace write lock while root writers stay serialized', async () => {
    const { service, queue } = createHarness()
    const rootOne = await service.submit({
      workspaceId: 'workspace-shared',
      request: 'root writer one', agentId: 'agent-root-1', agentSessionId: 'session-root-1', sessionMode: 'reuse',
      workspaceWriteIntent: 'workspace-root',
    })
    const rootTwo = await service.submit({
      workspaceId: 'workspace-shared',
      request: 'root writer two', agentId: 'agent-root-2', agentSessionId: 'session-root-2', sessionMode: 'reuse',
      workspaceWriteIntent: 'workspace-root',
    })
    const workerOne = await service.submit({
      workspaceId: 'workspace-shared',
      request: 'worker personal folder one', agentId: 'agent-worker-1', agentSessionId: 'session-worker-1', sessionMode: 'reuse',
      workspaceWriteIntent: 'personal-shared-folder',
    })
    const workerTwo = await service.submit({
      workspaceId: 'workspace-shared',
      request: 'worker personal folder two', agentId: 'agent-worker-2', agentSessionId: 'session-worker-2', sessionMode: 'reuse',
      workspaceWriteIntent: 'personal-shared-folder',
    })

    // The root writer holds the Workspace lock. Both personal-folder workers
    // may still claim concurrently on their own Sessions, while the second
    // root writer stays queued.
    expect((await queue.claimNext({ ownerId: 'worker-a' }))?.task.id).toBe(rootOne.task.id)
    expect((await queue.claimNext({ ownerId: 'worker-b' }))?.task.id).toBe(workerOne.task.id)
    expect((await queue.claimNext({ ownerId: 'worker-c' }))?.task.id).toBe(workerTwo.task.id)
    expect(await queue.claimNext({ ownerId: 'worker-d' })).toBeUndefined()
    expect(await service.getTask(rootTwo.task.id)).toMatchObject({
      status: 'queued',
      workspaceWriteIntent: 'workspace-root',
    })

    await service.transitionTask(rootOne.task.id, 'failed', 'root done')
    expect((await queue.claimNext({ ownerId: 'worker-e' }))?.task.id).toBe(rootTwo.task.id)
  })

  it('allows parallel writers in different Workspaces and with the lock disabled', async () => {
    const { service, queue } = createHarness()
    const one = await service.submit({
      workspaceId: 'workspace-1',
      request: 'workspace one', agentId: 'agent-a', agentSessionId: 'session-a', sessionMode: 'reuse',
    })
    const two = await service.submit({
      workspaceId: 'workspace-2',
      request: 'workspace two', agentId: 'agent-b', agentSessionId: 'session-b', sessionMode: 'reuse',
    })
    expect((await queue.claimNext({ ownerId: 'worker-1' }))?.task.id).toBe(one.task.id)
    expect((await queue.claimNext({ ownerId: 'worker-2' }))?.task.id).toBe(two.task.id)

    const unlocked = createHarness({ workspaceWriteLock: false })
    const u1 = await unlocked.service.submit({
      workspaceId: 'workspace-shared',
      request: 'u1', agentId: 'agent-a', agentSessionId: 'session-a', sessionMode: 'reuse',
    })
    const u2 = await unlocked.service.submit({
      workspaceId: 'workspace-shared',
      request: 'u2', agentId: 'agent-b', agentSessionId: 'session-b', sessionMode: 'reuse',
    })
    expect((await unlocked.queue.claimNext({ ownerId: 'worker-1' }))?.task.id).toBe(u1.task.id)
    expect((await unlocked.queue.claimNext({ ownerId: 'worker-2' }))?.task.id).toBe(u2.task.id)
  })

  it('enforces per-Agent concurrency across different Topics', async () => {
    const { service, queue, clock } = createHarness()
    const one = await service.submit({
      workspaceId: 'workspace-1',
      request: 'topic a', agentId: 'agent-a', agentSessionId: 'session-a', sessionMode: 'reuse',
    })
    const two = await service.submit({
      workspaceId: 'workspace-1',
      request: 'topic b', agentId: 'agent-a', agentSessionId: 'session-b', sessionMode: 'reuse',
    })

    const first = await queue.claimNext({ ownerId: 'worker-1', agentConcurrencyLimit: () => 1 })
    expect(first?.task.id).toBe(one.task.id)
    expect(await queue.claimNext({ ownerId: 'worker-2', agentConcurrencyLimit: () => 1 })).toBeUndefined()
    clock.advance(10)
    await service.transitionTask(first!.task.id, 'failed', 'test')
    expect((await queue.claimNext({ ownerId: 'worker-3', agentConcurrencyLimit: () => 1 }))?.task.id).toBe(two.task.id)
  })

  it('prioritizes a ready resumed task and recovers expired leases into needs_attention', async () => {
    const { service, queue, clock } = createHarness()
    const one = await service.submit({ workspaceId: 'workspace-1', request: 'first', agentSessionId: 'session-1', sessionMode: 'reuse' })
    const two = await service.submit({ workspaceId: 'workspace-1', request: 'second', agentSessionId: 'session-2', sessionMode: 'reuse' })

    const claimed = await queue.claimNext({ ownerId: 'worker-1' })
    expect(claimed?.task.id).toBe(one.task.id)
    await service.transitionTask(one.task.id, 'submitted', 'session')
    await service.transitionTask(one.task.id, 'running', 'prompt')
    await service.transitionTask(one.task.id, 'waiting_reply', 'awaiting')
    await queue.releaseLease(claimed!.lease.id, 'worker-1')
    await service.transitionTask(one.task.id, 'ready', 'reply_received')

    const resumed = await queue.claimNext({ ownerId: 'worker-2' })
    expect(resumed?.task.id).toBe(one.task.id)
    expect(resumed?.resumed).toBe(true)

    clock.advance(101)
    const recovered = await queue.recoverExpiredLeases()
    expect(recovered).toHaveLength(1)
    expect(recovered[0]?.task?.status).toBe('needs_attention')
    expect(await queue.getLease(resumed!.lease.id)).toBeUndefined()
    expect((await service.getTask(two.task.id))?.status).toBe('queued')
  })

  it('recovers unexpired leases left by a previous worker process on startup', async () => {
    const { service, queue, tasks, leases, clock } = createHarness()
    const submitted = await service.submit({ workspaceId: 'workspace-1', request: 'orphan on restart' })
    const claimed = await queue.claimNext({ ownerId: 'old-worker', leaseTtlMs: 60_000 })
    expect(claimed?.lease.expiresAt).toBeGreaterThan(clock.now())
    expect(await leases.findByTaskId(claimed!.task.id)).toBeDefined()

    const recovered = await queue.recoverOrphanedLeases()
    expect(recovered).toHaveLength(1)
    expect(recovered[0]).toMatchObject({ reason: 'worker_restarted', task: { status: 'needs_attention' } })
    expect(await leases.findByTaskId(submitted.task.id)).toBeUndefined()
    expect((await tasks.get(submitted.task.id))?.status).toBe('needs_attention')
  })

  it('validates claim input and supports optional filters', async () => {
    const { service, queue } = createHarness()
    await expect(queue.claimNext({ ownerId: '  ' })).rejects.toBeInstanceOf(TaskServiceError)
    const first = await service.submit({ workspaceId: 'workspace-1', request: 'one' })
    const second = await service.submit({ workspaceId: 'workspace-2', request: 'two' })
    const claimed = await queue.claimNext({ ownerId: 'worker-1', workspaceId: 'workspace-2' })
    expect(claimed?.task.id).toBe(second.task.id)
    expect((await service.getTask(first.task.id))?.status).toBe('queued')
  })
})
