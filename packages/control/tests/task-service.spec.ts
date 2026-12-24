import { describe, expect, it } from 'vitest'
import { eventCursor, parseEventCursor } from '@she/core'
import {
  InMemoryArtifactRepository,
  InMemoryEventStore,
  InMemoryTaskRepository,
  InMemoryTaskRequestStore,
  InMemoryTopicRepository,
  SequentialIdGenerator,
  TaskService,
  TaskServiceError,
  TimeOrderedIdGenerator,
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

function createService() {
  const clock = new FixedClock(1_000)
  const events = new InMemoryEventStore()
  const topics = new InMemoryTopicRepository()
  const service = new TaskService({
    clock,
    ids: new SequentialIdGenerator(),
    topics,
    tasks: new InMemoryTaskRepository(),
    artifacts: new InMemoryArtifactRepository(),
    requests: new InMemoryTaskRequestStore(),
    events,
  })
  return { service, events, clock, topics }
}

describe('event cursor', () => {
  it('round-trips and rejects malformed cursors', () => {
    expect(eventCursor(1)).toBe('evt:1')
    expect(parseEventCursor('evt:42')).toBe(42)
    expect(() => parseEventCursor('42')).toThrow()
    expect(() => parseEventCursor('evt:0')).toThrow()
  })
})

describe('TaskService', () => {
  it('queues a task against an explicit Topic label without auto-creating Topics', async () => {
    const { service, topics } = createService()
    await topics.save({
      id: 'topic-1', title: 'Topic 1', status: 'active',
      createdAt: 900, updatedAt: 900, lastActiveAt: 900,
    })
    const result = await service.submit({
      topicId: 'topic-1',
      request: '  implement the task service  ',
      idempotencyKey: 'idem-1',
      workTaskId: 'worktask-1',
    })

    expect(result.deduplicated).toBe(false)
    expect(result.task.workTaskId).toBe('worktask-1')
    expect(result.topic?.id).toBe('topic-1')
    expect(result.task.status).toBe('queued')
    expect(result.task.seq).toBe(1)
    expect(result.task.requestExcerpt).toBe('implement the task s')
    expect(result.events.map(item => item.event.type)).toEqual(['task.enqueued'])
  })

  it('persists an optional display title and shared-folder result path', async () => {
    const { service } = createService()
    const result = await service.submit({
      workspaceId: 'workspace-1',
      request: 'do delegated work',
      title: '  迁移脚本  ',
      resultPath: '/shared/agent-worker-shared/tasks/task-1/result.md',
    })
    expect(result.task).toMatchObject({
      title: '迁移脚本',
      resultPath: '/shared/agent-worker-shared/tasks/task-1/result.md',
    })
  })

  it('derives a bounded single-line title and stamps identity onto enqueued events', async () => {
    const { service, events, topics } = createService()
    await topics.save({
      id: 'topic-1', title: 'Topic 1', status: 'active',
      createdAt: 900, updatedAt: 900, lastActiveAt: 900,
    })
    const longLine = `${'任务标题'.repeat(30)}`
    const result = await service.submit({
      topicId: 'topic-1',
      request: `\n  ${longLine}\nsecond line`,
    })
    expect(result.task.title).toBeDefined()
    expect(Array.from(result.task.title!)).toHaveLength(80)
    expect(result.task.title).not.toContain('\n')
    expect(result.events[0]?.event.payload).toMatchObject({
      taskId: result.task.id,
      title: result.task.title,
      seq: result.task.seq,
      rootTaskId: result.task.id,
    })
  })

  it('falls back to the request-derived title when an explicit title is blank', async () => {
    const { service } = createService()
    const result = await service.submit({
      workspaceId: 'workspace-1',
      request: '  fallback title\nmore detail',
      title: '   ',
    })
    expect(result.task.title).toBe('fallback title')
  })

  it('persists immutable TaskOrigin and inherits it for delegated child tasks', async () => {
    const { service } = createService()
    const parent = await service.submit({
      workspaceId: 'workspace-origin',
      request: 'parent task',
      agentId: 'coordinator-1',
      originConnectorId: 'feishu-1',
      originPrincipalId: 'alice',
      originConversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
      originWorkspaceId: 'workspace-origin',
      originAgentSessionId: 'session-origin',
    })
    expect(parent.task).toMatchObject({
      originConnectorId: 'feishu-1',
      originPrincipalId: 'alice',
      originConversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
      originWorkspaceId: 'workspace-origin',
      originAgentSessionId: 'session-origin',
    })
    expect(parent.events[0]?.event.payload).toMatchObject({
      originConnectorId: 'feishu-1',
      originPrincipalId: 'alice',
      originConversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
    })

    const child = await service.submit({
      workspaceId: 'workspace-origin',
      parentTaskId: parent.task.id,
      request: 'worker child task',
      agentId: 'worker-1',
    })
    expect(child.task).toMatchObject({
      parentTaskId: parent.task.id,
      rootTaskId: parent.task.id,
      originConnectorId: 'feishu-1',
      originPrincipalId: 'alice',
      originConversationKey: 'connector:feishu-1:user:alice:conversation:chat-1',
      originWorkspaceId: 'workspace-origin',
    })
  })

  it('rejects conversationKey-only submission now that Topic auto-creation is removed', async () => {
    const { service, topics } = createService()
    await expect(service.submit({
      request: 'legacy only',
      conversationKey: 'chat-1',
    } as never)).rejects.toThrow(/workspaceId, topicId, teamGroupId or parentTaskId is required/)
    expect(await topics.listAll()).toHaveLength(0)
  })

  it('deduplicates by idempotency key without appending events', async () => {
    const { service, events } = createService()
    const input = {
      workspaceId: 'workspace-1',
      request: 'do work',
      idempotencyKey: 'idem-1',
    }
    const first = await service.submit(input)
    const second = await service.submit(input)

    expect(second.deduplicated).toBe(true)
    expect(second.task.id).toBe(first.task.id)
    expect(second.events).toEqual([])
    expect((await events.readAfter(null)).events).toHaveLength(1)
  })

  it('serializes task sequence within one Topic label', async () => {
    const { service, clock, topics } = createService()
    await topics.save({
      id: 'topic-1', title: 'Topic 1', status: 'active',
      createdAt: 900, updatedAt: 900, lastActiveAt: 900,
    })
    const first = await service.submit({ topicId: 'topic-1', request: 'first' })
    clock.advance(10)
    const second = await service.submit({ topicId: 'topic-1', request: 'second' })

    expect(second.topic?.id).toBe(first.topic?.id)
    expect(second.task.seq).toBe(2)
    expect(await topics.listAll()).toHaveLength(1)
  })

  it('submits directly into an existing topic with an explicit target', async () => {
    const { service, topics } = createService()
    await topics.save({
      id: 'topic-target', title: 'Target', status: 'active',
      createdAt: 900, updatedAt: 900, lastActiveAt: 900,
    })
    const first = await service.submit({ topicId: 'topic-target', request: 'create project' })
    const second = await service.submit({
      topicId: 'topic-target',
      request: 'second agent task',
      agentId: 'opencode-2',
      sandboxName: 'sbx-2',
      scheduleId: 'schedule-1',
      parentTaskId: first.task.id,
      laneKey: 'session:topic-target:opencode-2',
      sessionMode: 'reuse',
    })
    expect(second.topic?.id).toBe('topic-target')
    expect(second.task).toMatchObject({
      topicId: 'topic-target',
      agentId: 'opencode-2',
      sandboxName: 'sbx-2',
      scheduleId: 'schedule-1',
      parentTaskId: first.task.id,
      sessionMode: 'reuse',
    })
  })

  it('cancels a queued task and rejects repeated cancellation', async () => {
    const { service, events, clock } = createService()
    const created = await service.submit({
      workspaceId: 'workspace-1',
      request: 'cancel me',
    })
    clock.advance(5)
    const cancelled = await service.cancelTask(created.task.id, 'user requested')

    expect(cancelled.task.status).toBe('cancelled')
    expect(cancelled.task.finishedAt).toBe(1_005)
    expect(cancelled.event?.event.type).toBe('task.status_changed')
    await expect(service.cancelTask(created.task.id)).rejects.toBeInstanceOf(TaskServiceError)

    const page = await events.readAfter(eventCursor(1))
    expect(page.events).toHaveLength(1)
    expect(page.events[0]?.event.type).toBe('task.status_changed')
  })

  it('rejects empty requests and missing tasks', async () => {
    const { service } = createService()
    await expect(
      service.submit({ workspaceId: 'workspace-1', request: '   ' }),
    ).rejects.toBeInstanceOf(TaskServiceError)
    await expect(service.cancelTask('missing')).rejects.toBeInstanceOf(TaskServiceError)
  })
  it('does not reuse ids after a simulated control-plane restart', () => {
    const first = new TimeOrderedIdGenerator()
    const second = new TimeOrderedIdGenerator()
    const ids = new Set<string>()
    for (let index = 0; index < 20; index += 1) ids.add(first.next('task'))
    for (let index = 0; index < 20; index += 1) ids.add(second.next('task'))
    expect(ids.size).toBe(40)
    expect([...ids].every(id => id.startsWith('task-'))).toBe(true)
  })

})
