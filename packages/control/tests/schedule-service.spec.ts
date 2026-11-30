import { describe, expect, it } from 'vitest'
import type { Schedule, Task, Topic } from '@she/core'
import {
  InMemoryEventStore,
  InMemoryScheduleRepository,
  InMemoryScheduleRunRepository,
  InMemoryTaskRepository,
  InMemoryTopicRepository,
  ScheduleService,
  SequentialIdGenerator,
} from '@she/control'
import type { SubmitTaskRequest, SubmitTaskResponse } from '@she/protocol'

class FixedClock {
  constructor(private value: number) {}
  now(): number { return this.value }
  advance(ms: number): void { this.value += ms }
}

function topic(now: number): Topic {
  return {
    id: 'topic-1', conversationKey: 'pwa:test', displayNo: '1', title: 'Project',
    workspaceKey: 'default', status: 'active', activeTaskId: null,
    createdAt: now, updatedAt: now, lastActiveAt: now,
  }
}

function response(taskId: string): SubmitTaskResponse {
  return {
    task: {
      taskId,
      topicId: 'topic-1',
      seq: 1,
      status: 'queued',
      priority: 'background',
      risk: 'workspace-write',
      excerpt: 'scheduled work',
      createdAt: 1,
      updatedAt: 1,
    },
    topicId: 'topic-1',
    sessionMode: 'new',
    deduplicated: false,
  }
}

async function harness() {
  const clock = new FixedClock(1_700_000_000_000)
  const ids = new SequentialIdGenerator()
  const topics = new InMemoryTopicRepository()
  const schedules = new InMemoryScheduleRepository()
  const runs = new InMemoryScheduleRunRepository()
  const tasks = new InMemoryTaskRepository()
  const events = new InMemoryEventStore()
  await topics.save(topic(clock.now()))
  const submitted: SubmitTaskRequest[] = []
  const service = new ScheduleService({
    clock,
    ids,
    topics,
    schedules,
    runs,
    tasks,
    events,
    dispatcher: {
      async submit(input) {
        submitted.push(input)
        return response(`task-${submitted.length}`)
      },
    },
    missedGraceMs: 60_000,
  })
  return { clock, topics, schedules, runs, tasks, events, submitted, service }
}

describe('ScheduleService', () => {
  it('creates a cron schedule and dispatches one standard task per occurrence', async () => {
    const { clock, service, submitted, schedules, runs } = await harness()
    const detail = await service.create({
      topicId: 'topic-1',
      title: 'Daily report',
      request: 'write the daily report',
      trigger: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC' },
      agentId: 'host:opencode-default',
      sessionMode: 'new',
    })
    expect(detail.schedule.nextRunAt).not.toBeNull()
    const dueAt = detail.schedule.nextRunAt!
    clock.advance(dueAt - clock.now())
    const result = await service.tickDue()
    expect(result).toMatchObject({ due: 1, dispatched: 1, skipped: 0, failed: 0 })
    expect(submitted).toHaveLength(1)
    expect(submitted[0]).toMatchObject({
      topicId: 'topic-1',
      request: 'write the daily report',
      agentId: 'host:opencode-default',
      idempotencyKey: `schedule:${detail.schedule.id}:${dueAt}`,
      scheduleId: detail.schedule.id,
    })
    const updated = await schedules.get(detail.schedule.id)
    expect(updated?.lastTaskId).toBe('task-1')
    expect(updated?.nextRunAt).toBeGreaterThan(clock.now())
    expect(await runs.listBySchedule(detail.schedule.id)).toMatchObject([
      { status: 'dispatched', taskId: 'task-1', scheduledFor: dueAt },
    ])
  })

  it('does not dispatch the same scheduledFor twice after a simulated replay', async () => {
    const { clock, service, schedules, submitted } = await harness()
    const detail = await service.create({
      topicId: 'topic-1',
      title: 'Idempotent',
      request: 'do once',
      trigger: { type: 'interval', everyMs: 3_600_000 },
    })
    const dueAt = detail.schedule.nextRunAt!
    clock.advance(dueAt - clock.now())
    await service.tickDue()
    const updated = await schedules.get(detail.schedule.id)
    await schedules.save({ ...updated!, nextRunAt: dueAt })
    await service.tickDue()
    expect(submitted).toHaveLength(1)
  })

  it('skips a missed recurring run when policy is skip and records history', async () => {
    const { clock, service, schedules, runs, submitted } = await harness()
    const detail = await service.create({
      topicId: 'topic-1',
      title: 'Missed',
      request: 'skip stale work',
      trigger: { type: 'interval', everyMs: 60_000 },
      missedRunPolicy: 'skip',
    })
    const dueAt = detail.schedule.nextRunAt!
    clock.advance(10 * 60_000)
    const result = await service.tickDue()
    expect(result.skipped).toBe(1)
    expect(result.dispatched).toBe(0)
    expect(submitted).toHaveLength(0)
    const updated = await schedules.get(detail.schedule.id)
    expect(updated?.nextRunAt).toBeGreaterThan(clock.now())
    expect(await runs.listBySchedule(detail.schedule.id)).toMatchObject([
      { status: 'skipped', scheduledFor: dueAt },
    ])
  })

  it('supports pause, resume and manual run-now without changing nextRunAt', async () => {
    const { clock, service, schedules, submitted } = await harness()
    const detail = await service.create({
      topicId: 'topic-1',
      title: 'Manual',
      request: 'run now',
      trigger: { type: 'interval', everyMs: 3_600_000 },
    })
    const nextRunAt = detail.schedule.nextRunAt
    const paused = await service.pause(detail.schedule.id)
    expect(paused.schedule.status).toBe('paused')
    await service.resume(detail.schedule.id)
    const manual = await service.runNow(detail.schedule.id)
    expect(submitted).toHaveLength(1)
    expect(manual.runs[0]).toMatchObject({ cause: 'manual', status: 'dispatched', taskId: 'task-1' })
    expect((await schedules.get(detail.schedule.id))?.nextRunAt).toBe(nextRunAt)
    expect(clock.now()).toBe(1_700_000_000_000)
  })

  it('marks a one-shot schedule completed after dispatch and rejects past triggers', async () => {
    const { clock, service, schedules } = await harness()
    const at = clock.now() + 60_000
    const detail = await service.create({
      topicId: 'topic-1',
      title: 'Once',
      request: 'run once',
      trigger: { type: 'once', at },
    })
    clock.advance(60_000)
    await service.tickDue()
    const updated = await schedules.get(detail.schedule.id) as Schedule
    expect(updated.status).toBe('completed')
    expect(updated.nextRunAt).toBeNull()
    await expect(service.create({
      topicId: 'topic-1',
      title: 'Past',
      request: 'too late',
      trigger: { type: 'once', at: clock.now() - 1 },
    })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('advances a failed recurring run and exposes the error for diagnostics', async () => {
    const { clock, service, schedules, tasks } = await harness()
    const detail = await service.create({
      topicId: 'topic-1',
      title: 'Failure',
      request: 'fail dispatch',
      trigger: { type: 'interval', everyMs: 60_000 },
    })
    // Swap in a failing dispatcher for this isolated service instance.
    const failing = new ScheduleService({
      clock,
      ids: new SequentialIdGenerator(),
      topics: (service as unknown as { deps: { topics: InMemoryTopicRepository } }).deps.topics,
      schedules,
      runs: new InMemoryScheduleRunRepository(),
      tasks,
      events: new InMemoryEventStore(),
      dispatcher: { async submit() { throw new Error('agent unavailable') } },
    })
    clock.advance(detail.schedule.nextRunAt! - clock.now())
    const result = await failing.tickDue()
    expect(result.failed).toBe(1)
    const updated = await schedules.get(detail.schedule.id)
    expect(updated?.lastError).toContain('agent unavailable')
    expect(updated?.nextRunAt).toBeGreaterThan(clock.now())
  })
  it('auto-pauses due schedules when their topic is no longer active', async () => {
    const { clock, service, topics, schedules, submitted } = await harness()
    const detail = await service.create({
      topicId: 'topic-1',
      title: 'Paused topic',
      request: 'should not run',
      trigger: { type: 'interval', everyMs: 60_000 },
    })
    const currentTopic = await topics.get('topic-1')
    await topics.save({ ...currentTopic!, status: 'paused' })
    clock.advance(detail.schedule.nextRunAt! - clock.now())
    const result = await service.tickDue()
    expect(result.paused).toBe(1)
    expect(result.dispatched).toBe(0)
    expect(submitted).toHaveLength(0)
    expect((await schedules.get(detail.schedule.id))?.status).toBe('paused')
    await expect(service.runNow(detail.schedule.id)).rejects.toMatchObject({ code: 'conflict' })
  })

})
