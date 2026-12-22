import { describe, expect, it } from 'vitest'
import {
  InMemoryArtifactRepository,
  InMemoryEventStore,
  InMemoryLeaseRepository,
  InMemoryTaskRepository,
  InMemoryTaskRequestStore,
  InMemoryTopicRepository,
  SequentialIdGenerator,
  TaskService,
  TaskServiceError,
  TopicQueue,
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

function createHarness() {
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
    events,
    topics,
    tasks,
    leases,
    service: new TaskService(deps),
    queue: new TopicQueue(deps, { defaultLeaseTtlMs: 100 }),
  }
}

async function submitTwo(service: TaskService) {
  const first = await service.submit({
    conversationKey: 'chat-1',
    workspaceKey: 'workspace-1',
    request: 'first task',
  })
  const second = await service.submit({
    conversationKey: 'chat-1',
    workspaceKey: 'workspace-1',
    request: 'second task',
  })
  return { topicId: first.topic.id, first: first.task, second: second.task }
}

describe('TopicQueue', () => {
  it('claims one task at a time and marks the topic active', async () => {
    const { service, queue } = createHarness()
    const { topicId, first } = await submitTwo(service)

    const claimed = await queue.claimNext({ topicId, ownerId: 'worker-1' })
    expect(claimed?.task.id).toBe(first.id)
    expect(claimed?.task.status).toBe('dispatching')
    expect(claimed?.topic.activeTaskId).toBe(first.id)
    expect(claimed?.lease.ownerId).toBe('worker-1')
    expect(claimed?.lease.expiresAt).toBe(1_100)

    const blocked = await queue.claimNext({ topicId, ownerId: 'worker-2' })
    expect(blocked).toBeUndefined()
  })

  it('serializes concurrent claims for the same topic', async () => {
    const { service, queue } = createHarness()
    const { topicId } = await submitTwo(service)

    const results = await Promise.all([
      queue.claimNext({ topicId, ownerId: 'worker-1' }),
      queue.claimNext({ topicId, ownerId: 'worker-2' }),
      queue.claimNext({ topicId, ownerId: 'worker-3' }),
    ])
    expect(results.filter(Boolean)).toHaveLength(1)
  })

  it('leaves tasks queued when the Agent turn reservation is at capacity', async () => {
    const { service, queue, clock } = createHarness()
    const initial = await service.submit({ conversationKey: 'chat-agent-capacity', workspaceKey: 'workspace-1', request: 'bootstrap' })
    const first = await service.submit({ topicId: initial.topic.id, request: 'agent task 1', agentId: 'agent-a' })
    const second = await service.submit({ topicId: initial.topic.id, request: 'agent task 2', agentId: 'agent-a' })
    const bootstrap = await queue.claimNext({ topicId: initial.topic.id, ownerId: 'worker-0' })
    if (bootstrap === undefined) throw new Error('bootstrap claim expected')
    await service.transitionTask(bootstrap.task.id, 'failed', 'test')

    let reserved = false
    const claimed = await queue.claimNext({
      topicId: initial.topic.id,
      ownerId: 'worker-1',
      reserveAgentSlot: task => {
        if (task.agentId !== 'agent-a') return true
        if (reserved) return false
        reserved = true
        return true
      },
    })
    expect(claimed?.task.id).toBe(first.task.id)
    expect(await queue.claimNext({
      topicId: initial.topic.id,
      ownerId: 'worker-2',
      reserveAgentSlot: () => !reserved,
    })).toBeUndefined()
    expect((await service.getTask(second.task.id))?.status).toBe('queued')

    clock.advance(10)
    await service.transitionTask(first.task.id, 'failed', 'test')
    reserved = false
    expect((await queue.claimNext({ topicId: initial.topic.id, ownerId: 'worker-3' }))?.task.id).toBe(second.task.id)
  })

  it('enforces per-Agent concurrency across different Topics', async () => {
    const { service, queue, clock } = createHarness()
    const one = await service.submit({ conversationKey: 'chat-cap-a', workspaceKey: 'workspace-1', request: 'topic a', agentId: 'agent-a' })
    const two = await service.submit({ conversationKey: 'chat-cap-b', workspaceKey: 'workspace-1', request: 'topic b', agentId: 'agent-a' })
    const first = await queue.claimNext({
      topicId: one.topic.id,
      ownerId: 'worker-1',
      agentConcurrencyLimit: () => 1,
    })
    expect(first?.task.id).toBe(one.task.id)
    expect(await queue.claimNext({
      topicId: two.topic.id,
      ownerId: 'worker-2',
      agentConcurrencyLimit: () => 1,
    })).toBeUndefined()
    clock.advance(10)
    await service.transitionTask(first!.task.id, 'failed', 'test')
    expect((await queue.claimNext({
      topicId: two.topic.id,
      ownerId: 'worker-3',
      agentConcurrencyLimit: () => 1,
    }))?.task.id).toBe(two.task.id)
  })

  it('claims the next task after the current task reaches a terminal state', async () => {
    const { service, queue, clock } = createHarness()
    const { topicId, first, second } = await submitTwo(service)
    const claimed = await queue.claimNext({ topicId, ownerId: 'worker-1' })
    expect(claimed?.task.id).toBe(first.id)

    clock.advance(10)
    await service.transitionTask(first.id, 'failed', 'worker reported failure')
    const next = await queue.claimNext({ topicId, ownerId: 'worker-2' })
    expect(next?.task.id).toBe(second.id)
  })

  it('runs different sessions concurrently under per-session policy', async () => {
    const { service, queue, topics } = createHarness()
    const initial = await service.submit({ conversationKey: 'chat-lane', workspaceKey: 'workspace-1', request: 'bootstrap' })
    const topic = await topics.get(initial.topic.id)
    if (topic === undefined) throw new Error('topic expected')
    await topics.save({ ...topic, concurrencyPolicy: 'per-session' })
    const first = await service.submit({ topicId: topic.id, request: 'session a first', agentSessionId: 'session-a', sessionMode: 'reuse' })
    const second = await service.submit({ topicId: topic.id, request: 'session a second', agentSessionId: 'session-a', sessionMode: 'reuse' })
    const third = await service.submit({ topicId: topic.id, request: 'session b first', agentSessionId: 'session-b', sessionMode: 'reuse' })
    expect(first.task.laneKey).toBe('session:session-a')
    expect(third.task.laneKey).toBe('session:session-b')

    // Complete the bootstrap task first.
    const bootstrap = await queue.claimNext({ topicId: topic.id, ownerId: 'worker-0' })
    if (bootstrap === undefined) throw new Error('bootstrap claim expected')
    await service.transitionTask(bootstrap.task.id, 'failed', 'test')

    const a = await queue.claimNext({ topicId: topic.id, ownerId: 'worker-1' })
    const b = await queue.claimNext({ topicId: topic.id, ownerId: 'worker-2' })
    expect(a?.task.agentSessionId).toBe('session-a')
    expect(b?.task.agentSessionId).toBe('session-b')
    expect(await queue.claimNext({ topicId: topic.id, ownerId: 'worker-3' })).toBeUndefined()

    await service.transitionTask(a!.task.id, 'failed', 'test')
    const nextA = await queue.claimNext({ topicId: topic.id, ownerId: 'worker-4' })
    expect(nextA?.task.id).toBe(second.task.id)
  })

  it('serializes per-agent lanes while allowing another agent to run', async () => {
    const { service, queue, topics } = createHarness()
    const initial = await service.submit({ conversationKey: 'chat-agent-lane', workspaceKey: 'workspace-1', request: 'bootstrap' })
    const topic = await topics.get(initial.topic.id)
    if (topic === undefined) throw new Error('topic expected')
    await topics.save({ ...topic, concurrencyPolicy: 'per-agent' })
    const a1 = await service.submit({ topicId: topic.id, request: 'agent a 1', agentId: 'agent-a' })
    const a2 = await service.submit({ topicId: topic.id, request: 'agent a 2', agentId: 'agent-a' })
    const b1 = await service.submit({ topicId: topic.id, request: 'agent b 1', agentId: 'agent-b' })
    expect(a1.task.laneKey).toBe(`topic:${topic.id}:agent:agent-a`)
    expect(b1.task.laneKey).toBe(`topic:${topic.id}:agent:agent-b`)

    const bootstrap = await queue.claimNext({ topicId: topic.id, ownerId: 'worker-0' })
    if (bootstrap === undefined) throw new Error('bootstrap claim expected')
    await service.transitionTask(bootstrap.task.id, 'failed', 'test')
    const firstA = await queue.claimNext({ topicId: topic.id, ownerId: 'worker-1' })
    const firstB = await queue.claimNext({ topicId: topic.id, ownerId: 'worker-2' })
    expect(firstA?.task.id).toBe(a1.task.id)
    expect(firstB?.task.id).toBe(b1.task.id)
    expect(await queue.claimNext({ topicId: topic.id, ownerId: 'worker-3' })).toBeUndefined()
    await service.transitionTask(firstA!.task.id, 'failed', 'test')
    expect((await queue.claimNext({ topicId: topic.id, ownerId: 'worker-4' }))?.task.id).toBe(a2.task.id)
  })

  it('never runs two tasks for the same session concurrently, even in parallel policy', async () => {
    const { service, queue, topics } = createHarness()
    const initial = await service.submit({ conversationKey: 'chat-parallel', workspaceKey: 'workspace-1', request: 'bootstrap' })
    const topic = await topics.get(initial.topic.id)
    if (topic === undefined) throw new Error('topic expected')
    await topics.save({ ...topic, concurrencyPolicy: 'parallel' })
    const first = await service.submit({ topicId: topic.id, request: 'same session 1', agentSessionId: 'session-shared', sessionMode: 'reuse' })
    const second = await service.submit({ topicId: topic.id, request: 'same session 2', agentSessionId: 'session-shared', sessionMode: 'reuse' })
    expect(first.task.laneKey).not.toBe(second.task.laneKey)

    const bootstrap = await queue.claimNext({ topicId: topic.id, ownerId: 'worker-0' })
    if (bootstrap === undefined) throw new Error('bootstrap claim expected')
    await service.transitionTask(bootstrap.task.id, 'failed', 'test')
    const one = await queue.claimNext({ topicId: topic.id, ownerId: 'worker-1' })
    expect(one?.task.id).toBe(first.task.id)
    expect(await queue.claimNext({ topicId: topic.id, ownerId: 'worker-2' })).toBeUndefined()
    await service.transitionTask(one!.task.id, 'failed', 'test')
    expect((await queue.claimNext({ topicId: topic.id, ownerId: 'worker-3' }))?.task.id).toBe(second.task.id)
  })

  it('prioritizes a ready (resumed) task over older queued work', async () => {
    const { service, queue } = createHarness()
    const { topicId, first, second } = await submitTwo(service)
    const claimed = await queue.claimNext({ topicId, ownerId: 'worker-1' })
    expect(claimed?.task.id).toBe(first.id)
    await service.transitionTask(first.id, 'submitted', 'session')
    await service.transitionTask(first.id, 'running', 'prompt')
    await service.transitionTask(first.id, 'waiting_reply', 'awaiting_reply')
    await queue.releaseLease(claimed.lease.id, 'worker-1')
    await service.transitionTask(first.id, 'ready', 'reply_received')
    const resumed = await queue.claimNext({ topicId, ownerId: 'worker-2' })
    expect(resumed?.task.id).toBe(first.id)
    expect(resumed?.resumed).toBe(true)
    expect((await service.getTask(second.id))?.status).toBe('queued')
  })

  it('keeps the AgentSession occupied while waiting without letting a second session be blocked in parallel policy', async () => {
    const { service, queue, topics } = createHarness()
    const initial = await service.submit({ conversationKey: 'chat-waiting-lane', workspaceKey: 'workspace-1', request: 'bootstrap' })
    const topic = await topics.get(initial.topic.id)
    if (topic === undefined) throw new Error('topic expected')
    await topics.save({ ...topic, concurrencyPolicy: 'parallel' })
    const a1 = await service.submit({ topicId: topic.id, request: 'session a 1', agentSessionId: 'session-a', sessionMode: 'reuse' })
    const a2 = await service.submit({ topicId: topic.id, request: 'session a 2', agentSessionId: 'session-a', sessionMode: 'reuse' })
    const b1 = await service.submit({ topicId: topic.id, request: 'session b 1', agentSessionId: 'session-b', sessionMode: 'reuse' })
    const bootstrap = await queue.claimNext({ topicId: topic.id, ownerId: 'worker-0' })
    if (bootstrap === undefined) throw new Error('bootstrap claim expected')
    await service.transitionTask(bootstrap.task.id, 'failed', 'test')
    const first = await queue.claimNext({ topicId: topic.id, ownerId: 'worker-1' })
    expect(first?.task.id).toBe(a1.task.id)
    await service.transitionTask(first!.task.id, 'submitted', 'session')
    await service.transitionTask(first!.task.id, 'running', 'prompt')
    await service.transitionTask(first!.task.id, 'waiting_reply', 'awaiting_reply')
    await queue.releaseLease(first!.lease.id, 'worker-1')
    // Same session stays blocked while the other isolated session can run.
    const other = await queue.claimNext({ topicId: topic.id, ownerId: 'worker-2' })
    expect(other?.task.id).toBe(b1.task.id)
    expect(await queue.claimNext({ topicId: topic.id, ownerId: 'worker-3' })).toBeUndefined()
    expect((await service.getTask(a2.task.id))?.status).toBe('queued')
  })

  it('heartbeats only for the owner and extends expiry', async () => {
    const { service, queue, clock } = createHarness()
    const { topicId } = await submitTwo(service)
    const claimed = await queue.claimNext({ topicId, ownerId: 'worker-1' })
    if (claimed === undefined) throw new Error('claim expected')

    clock.advance(50)
    const renewed = await queue.heartbeat(claimed.lease.id, 'worker-1')
    expect(renewed.heartbeatAt).toBe(1_050)
    expect(renewed.expiresAt).toBe(1_150)
    await expect(queue.heartbeat(claimed.lease.id, 'worker-2')).rejects.toMatchObject({
      code: 'forbidden',
    })
  })

  it('recovers expired leases into needs_attention without silent redispatch', async () => {
    const { service, queue, clock } = createHarness()
    const { topicId, first, second } = await submitTwo(service)
    const claimed = await queue.claimNext({ topicId, ownerId: 'worker-1' })
    if (claimed === undefined) throw new Error('claim expected')

    clock.advance(101)
    await expect(queue.heartbeat(claimed.lease.id, 'worker-1')).rejects.toMatchObject({
      code: 'lease_expired',
    })
    const recovered = await queue.recoverExpiredLeases()
    expect(recovered).toHaveLength(1)
    expect(recovered[0]?.reason).toBe('lease_expired')
    expect(recovered[0]?.task?.status).toBe('needs_attention')
    expect(recovered[0]?.task?.error?.code).toBe('lease_expired')
    expect(recovered[0]?.topic?.activeTaskId).toBeNull()
    expect(await queue.getLease(claimed.lease.id)).toBeUndefined()

    const next = await queue.claimNext({ topicId, ownerId: 'worker-2' })
    expect(next?.task.id).toBe(second.id)
    expect(next?.task.id).not.toBe(first.id)
    expect(await service.getTask(first.id)).toMatchObject({ status: 'needs_attention' })
  })

  it('returns undefined for empty, paused and busy topics', async () => {
    const { service, queue, topics } = createHarness()
    const { topicId } = await submitTwo(service)

    expect(await queue.claimNext({ topicId: 'missing', ownerId: 'worker-1' })).toBeUndefined()

    const topic = await topics.get(topicId)
    if (topic === undefined) throw new Error('topic expected')
    await topics.save({ ...topic, status: 'paused' })
    expect(await queue.claimNext({ topicId, ownerId: 'worker-1' })).toBeUndefined()

    await topics.save({ ...topic, status: 'active' })
    const first = await queue.claimNext({ topicId, ownerId: 'worker-1' })
    expect(first).toBeDefined()
    expect(await queue.claimNext({ topicId, ownerId: 'worker-2' })).toBeUndefined()
  })

  it('releases a lease only for its owner', async () => {
    const { service, queue } = createHarness()
    const { topicId } = await submitTwo(service)
    const claimed = await queue.claimNext({ topicId, ownerId: 'worker-1' })
    if (claimed === undefined) throw new Error('claim expected')

    await expect(queue.releaseLease(claimed.lease.id, 'worker-2')).rejects.toMatchObject({
      code: 'forbidden',
    })
    await queue.releaseLease(claimed.lease.id, 'worker-1')
    expect(await queue.getLease(claimed.lease.id)).toBeUndefined()
  })

  it('validates claim input', async () => {
    const { queue } = createHarness()
    await expect(queue.claimNext({ topicId: '  ', ownerId: 'worker' })).rejects.toBeInstanceOf(TaskServiceError)
    await expect(queue.claimNext({ topicId: 'topic', ownerId: '' })).rejects.toBeInstanceOf(TaskServiceError)
  })
})
