import { describe, expect, it } from 'vitest'
import { InMemoryEventStore, InMemoryTaskRepository, InMemoryTaskWaitRepository, SequentialIdGenerator } from '@she/control'
import type { Task } from '@she/core'
import type { AgentInstanceView } from '@she/protocol'
import { AgentWorkScheduler } from '../src/agent-work-scheduler.js'

function task(id: string, agentId: string, status: Task['status'], createdAt: number): Task {
  return {
    id,
    topicId: 'topic-1',
    seq: createdAt,
    status,
    priority: 'interactive',
    risk: 'workspace-write',
    requestHash: 'a'.repeat(64),
    requestExcerpt: id,
    idempotencyKey: null,
    attachments: [],
    originMessageId: null,
    lastReportMessageId: null,
    agentSessionId: null,
    sandboxName: null,
    agentId,
    reportArtifactId: null,
    error: null,
    createdAt,
    updatedAt: createdAt,
    startedAt: status === 'running' ? createdAt : null,
    finishedAt: null,
  }
}

async function setup(overrides: Partial<ConstructorParameters<typeof AgentWorkScheduler>[0]> = {}) {
  const tasks = new InMemoryTaskRepository()
  const events = new InMemoryEventStore()
  const ids = new SequentialIdGenerator()
  const agents = new Map<string, AgentInstanceView>([
    ['agent-a', {
      id: 'agent-a', displayName: 'Agent A', kind: 'opencode', adapterId: 'opencode', runtime: 'sandbox',
      health: 'healthy', enabled: true, capabilities: ['agent.prompt'], concurrencyLimit: 2,
    }],
    ['agent-b', {
      id: 'agent-b', displayName: 'Agent B', kind: 'opencode', adapterId: 'opencode', runtime: 'sandbox',
      health: 'healthy', enabled: true, capabilities: ['agent.prompt'],
    }],
  ])
  const scheduler = new AgentWorkScheduler({
    tasks,
    getAgent: agentId => agents.get(agentId),
    clock: { now: () => 10_000 },
    ids,
    events,
    defaultConcurrency: 4,
    ...overrides,
  })
  return { scheduler, tasks, events, ids }
}

describe('AgentWorkScheduler', () => {
  it('uses the per-agent limit and reserves slots without claiming tasks', async () => {
    const { scheduler, tasks, events } = await setup()
    const first = task('task-1', 'agent-a', 'queued', 1)
    const second = task('task-2', 'agent-a', 'queued', 2)
    const third = task('task-3', 'agent-a', 'queued', 3)
    await tasks.save(first)
    await tasks.save(second)
    await tasks.save(third)
    await expect(scheduler.reserve(first)).resolves.toBe(true)
    await expect(scheduler.reserve(second)).resolves.toBe(true)
    await expect(scheduler.reserve(third)).resolves.toBe(false)
    expect(scheduler.activeTaskIds('agent-a').sort()).toEqual(['task-1', 'task-2'])
    await scheduler.release(first)
    await expect(scheduler.reserve(third)).resolves.toBe(true)
    const work = await scheduler.work('agent-a')
    expect(work).toMatchObject({
      configuredConcurrency: 2,
      effectiveConcurrency: 2,
      running: [{ taskId: 'task-2' }, { taskId: 'task-3' }],
      queued: [{ taskId: 'task-1', queuePosition: 1 }],
    })
    expect((await events.readAfter(null)).events.map(item => item.event.type)).toEqual(expect.arrayContaining([
      'agent.work.started', 'agent.work.finished',
    ]))
  })

  it('exposes waiting tasks and durable waits without counting them as running slots, plus queue backpressure', async () => {
    const taskWaits = new InMemoryTaskWaitRepository()
    const { scheduler, tasks } = await setup({ taskWaits, maxQueuedTasks: 1 })
    await tasks.save(task('task-queued', 'agent-a', 'queued', 1))
    await tasks.save(task('task-queued-2', 'agent-a', 'queued', 2))
    await tasks.save(task('task-waiting', 'agent-a', 'waiting_approval', 3))
    await taskWaits.save({
      id: 'wait-1', taskId: 'task-waiting', agentId: 'agent-a', agentSessionId: null,
      kind: 'approval', refId: 'approval-1', sessionOccupied: true, status: 'active',
      createdAt: 3, updatedAt: 3, deadlineAt: 100,
    })
    const work = await scheduler.work('agent-a')
    expect(work).toMatchObject({
      running: [],
      waiting: [{ taskId: 'task-waiting', status: 'waiting_approval' }],
      activeWaits: [{ id: 'wait-1', kind: 'approval', sessionOccupied: true }],
      maxQueuedTasks: 1,
      queueFull: true,
    })
    expect(work.queued.map(item => item.taskId)).toEqual(['task-queued', 'task-queued-2'])
  })

  it('falls back to the CPU-derived default for Agents without an override', async () => {
    const { scheduler } = await setup()
    await expect(scheduler.configuredConcurrency('agent-b')).resolves.toBe(4)
  })
})
