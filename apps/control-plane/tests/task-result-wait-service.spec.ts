import { describe, expect, it } from 'vitest'
import {
  InMemoryArtifactRepository,
  InMemoryEventStore,
  InMemoryTaskRepository,
  InMemoryTaskRequestStore,
  InMemoryTopicRepository,
  SequentialIdGenerator,
  TaskService,
} from '@she/control'
import type { Clock, SheDomainEvent, StoredEvent } from '@she/core'
import {
  extractLatestTaskReplyText,
  TASK_REPLY_TEXT_MAX_CHARS,
  TaskTerminalResultService,
  TaskResultWaitAbortedError,
} from '../src/task-result-wait-service.js'

async function harness(options: { readonly terminalStatus?: 'succeeded' | 'queued' } = {}) {
  const tasks = new InMemoryTaskRepository()
  const events = new InMemoryEventStore()
  const clock: Clock = { now: () => 10_000 }
  const ids = new SequentialIdGenerator()
  const commands = new TaskService({
    clock,
    ids,
    topics: new InMemoryTopicRepository(),
    tasks,
    artifacts: new InMemoryArtifactRepository(),
    requests: new InMemoryTaskRequestStore(),
    events,
  })
  const submitted = await commands.submit({ request: 'hello', agentId: 'sandbox:sbx-codex:codex', workspaceId: 'workspace-1' })
  const task = submitted.task
  if (options.terminalStatus === 'succeeded') {
    await tasks.save({ ...task, status: 'succeeded', startedAt: 9_000, finishedAt: 10_000, updatedAt: 10_000 })
  }
  return { task, tasks, events, commands }
}

function event(
  eventId: string,
  taskId: string,
  type: SheDomainEvent['type'],
  payload: unknown,
  occurredAt = 10_000,
): SheDomainEvent {
  return { eventId, aggregateType: 'task', aggregateId: taskId, type, occurredAt, payload } as SheDomainEvent
}

async function appendEvents(events: InMemoryEventStore, taskId: string, items: readonly SheDomainEvent[]) {
  return await events.append([...items])
}

describe('extractLatestTaskReplyText', () => {
  it('keeps only text deltas after the latest user message turn boundary', async () => {
    const taskId = 'task-1'
    const stored = [
      { sequence: 1, cursor: 'evt:1', event: event('e1', taskId, 'task.user_message', { taskId, text: 'first' }) },
      { sequence: 2, cursor: 'evt:2', event: event('e2', taskId, 'task.agent_event', { taskId, event: { kind: 'text-delta', text: 'old turn ' } }) },
      { sequence: 3, cursor: 'evt:3', event: event('e3', taskId, 'task.agent_event', { taskId, event: { kind: 'tool-call', toolName: 'bash', status: 'completed' } }) },
      { sequence: 4, cursor: 'evt:4', event: event('e4', taskId, 'task.agent_event', { taskId, event: { kind: 'reasoning-delta', text: 'hidden' } }) },
      { sequence: 5, cursor: 'evt:5', event: event('e5', taskId, 'task.user_message', { taskId, text: 'resume prompt' }) },
      { sequence: 6, cursor: 'evt:6', event: event('e6', taskId, 'task.agent_event', { taskId, event: { kind: 'text-delta', text: 'final ' } }) },
      { sequence: 7, cursor: 'evt:7', event: event('e7', taskId, 'task.agent_event', { taskId, event: { kind: 'text-delta', text: 'answer' } }) },
    ] as unknown as StoredEvent<SheDomainEvent>[]
    expect(extractLatestTaskReplyText(stored)).toEqual({ text: 'final answer', truncated: false })
  })

  it('returns undefined when the final turn has no visible text', async () => {
    const taskId = 'task-2'
    const stored = [
      { sequence: 1, cursor: 'evt:1', event: event('e1', taskId, 'task.user_message', { taskId, text: 'question' }) },
      { sequence: 2, cursor: 'evt:2', event: event('e2', taskId, 'task.agent_event', { taskId, event: { kind: 'text-delta', text: 'early' } }) },
      { sequence: 3, cursor: 'evt:3', event: event('e3', taskId, 'task.user_message', { taskId, text: 'resume' }) },
    ] as unknown as StoredEvent<SheDomainEvent>[]
    expect(extractLatestTaskReplyText(stored)).toBeUndefined()
  })

  it('truncates oversized replies to the host bound', async () => {
    const taskId = 'task-3'
    const huge = 'x'.repeat(TASK_REPLY_TEXT_MAX_CHARS + 100)
    const stored = [
      { sequence: 1, cursor: 'evt:1', event: event('e1', taskId, 'task.user_message', { taskId, text: 'q' }) },
      { sequence: 2, cursor: 'evt:2', event: event('e2', taskId, 'task.agent_event', { taskId, event: { kind: 'text-delta', text: huge } }) },
    ] as unknown as StoredEvent<SheDomainEvent>[]
    const result = extractLatestTaskReplyText(stored)
    expect(result?.truncated).toBe(true)
    expect(result?.text).toHaveLength(TASK_REPLY_TEXT_MAX_CHARS)
  })
})

describe('TaskTerminalResultService', () => {
  it('returns terminal task snapshot with the final-turn reply text', async () => {
    const { task, tasks, events } = await harness({ terminalStatus: 'succeeded' })
    await appendEvents(events, task.id, [
      event('e1', task.id, 'task.user_message', { taskId: task.id, text: 'question' }),
      event('e2', task.id, 'task.agent_event', { taskId: task.id, event: { kind: 'text-delta', text: 'the answer' } }),
    ])
    const service = new TaskTerminalResultService({ tasks, events, clock: { now: () => 10_000 } })
    const result = await service.wait(task.id, { timeoutMs: 1_000 })
    expect(result).toMatchObject({
      terminal: true,
      timedOut: false,
      replyText: 'the answer',
      replyTruncated: false,
      task: { taskId: task.id, status: 'succeeded' },
    })
  })

  it('returns timedOut:false when a waiting task becomes terminal during the wait', async () => {
    const { task, tasks, events } = await harness()
    let now = 10_000
    let polls = 0
    const clock: Clock = { now: () => now }
    const service = new TaskTerminalResultService({
      tasks,
      events,
      clock,
      pollMs: 100,
      sleep: async ms => {
        now += ms
        polls += 1
        if (polls === 2) {
          await tasks.save({ ...task, status: 'succeeded', updatedAt: now })
          await appendEvents(events, task.id, [
            event('e1', task.id, 'task.user_message', { taskId: task.id, text: 'q' }),
            event('e2', task.id, 'task.agent_event', { taskId: task.id, event: { kind: 'text-delta', text: 'late answer' } }),
          ])
        }
      },
    })
    const result = await service.wait(task.id, { timeoutMs: 500 })
    expect(result).toMatchObject({ terminal: true, timedOut: false, replyText: 'late answer' })
  })

  it('returns the current snapshot with timedOut:true after the bounded window', async () => {
    const { task, tasks, events } = await harness()
    let now = 10_000
    const service = new TaskTerminalResultService({
      tasks,
      events,
      clock: { now: () => now },
      pollMs: 100,
      defaultTimeoutMs: 250,
      sleep: async ms => { now += ms },
    })
    const result = await service.wait(task.id)
    expect(result).toMatchObject({ terminal: false, timedOut: true, task: { taskId: task.id, status: 'queued' } })
    expect(result.replyText).toBeUndefined()
  })

  it('rejects for a missing task and aborts when the signal fires', async () => {
    const { task, tasks, events } = await harness()
    const service = new TaskTerminalResultService({
      tasks,
      events,
      clock: { now: () => 10_000 },
      pollMs: 100,
      sleep: async (ms, signal) => {
        if (signal?.aborted === true) throw new TaskResultWaitAbortedError()
        await new Promise(resolve => setTimeout(resolve, ms))
      },
    })
    await expect(service.wait('missing-task')).rejects.toMatchObject({ code: 'not_found' })
    const controller = new AbortController()
    const pending = service.wait(task.id, { timeoutMs: 5_000, signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toBeInstanceOf(TaskResultWaitAbortedError)
  })
})
