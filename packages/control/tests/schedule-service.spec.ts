import { describe, expect, it } from 'vitest'
import type { Schedule, Task, Topic } from '@she/core'
import {
  InMemoryEventStore,
  InMemoryScheduleRepository,
  InMemoryScheduleRunRepository,
  InMemoryTaskRepository,
  InMemoryTopicRepository,
  InMemoryWorkspaceRepository,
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

async function harness(overrides: {
  readonly ensureUnfiledTopicId?: () => Promise<string | undefined> | string | undefined
  readonly workspaces?: InMemoryWorkspaceRepository
  readonly groups?: { get(id: string): Promise<{ readonly id: string } | undefined> }
  readonly workspaceIdForTopic?: (topic: { readonly id: string }) => Promise<string | undefined> | string | undefined
} = {}) {
  const clock = new FixedClock(1_700_000_000_000)
  const ids = new SequentialIdGenerator()
  const topics = new InMemoryTopicRepository()
  const schedules = new InMemoryScheduleRepository()
  const runs = new InMemoryScheduleRunRepository()
  const tasks = new InMemoryTaskRepository()
  const events = new InMemoryEventStore()
  await topics.save(topic(clock.now()))
  const submitted: SubmitTaskRequest[] = []
  const internals: Array<{ readonly teamGroupId?: string } | undefined> = []
  const service = new ScheduleService({
    clock,
    ids,
    topics,
    schedules,
    runs,
    tasks,
    events,
    dispatcher: {
      async submit(input, internal) {
        submitted.push(input)
        internals.push(internal)
        return response(`task-${submitted.length}`)
      },
    },
    missedGraceMs: 60_000,
    ...(overrides.ensureUnfiledTopicId === undefined ? {} : { ensureUnfiledTopicId: overrides.ensureUnfiledTopicId }),
    ...(overrides.workspaces === undefined ? {} : { workspaces: overrides.workspaces }),
    ...(overrides.groups === undefined ? {} : { groups: overrides.groups }),
    ...(overrides.workspaceIdForTopic === undefined ? {} : { workspaceIdForTopic: overrides.workspaceIdForTopic }),
  })
  return { clock, topics, schedules, runs, tasks, events, submitted, internals, service }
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
  it('keeps running and does not pause schedules when their Topic label is archived', async () => {
    const { clock, service, topics, schedules, submitted } = await harness()
    const detail = await service.create({
      topicId: 'topic-1',
      title: 'Archived label',
      request: 'still runs',
      trigger: { type: 'interval', everyMs: 60_000 },
    })
    const currentTopic = await topics.get('topic-1')
    await topics.save({ ...currentTopic!, status: 'archived' })
    clock.advance(detail.schedule.nextRunAt! - clock.now())
    const result = await service.tickDue()
    expect(result).toMatchObject({ paused: 0, dispatched: 1, failed: 0 })
    expect(submitted).toHaveLength(1)
    expect((await schedules.get(detail.schedule.id))?.status).toBe('active')
    const manual = await service.runNow(detail.schedule.id)
    expect(manual.runs[0]).toMatchObject({ cause: 'manual', status: 'dispatched' })
    expect(submitted).toHaveLength(2)
  })

  it('creates a schedule without a Topic and binds Workspace + Team scope', async () => {
    const now = 1_700_000_000_000
    const workspaces = new InMemoryWorkspaceRepository()
    await workspaces.save({
      id: 'workspace-1', name: 'Project', ownerPrincipalId: 'local-owner',
      status: 'active', createdAt: now, updatedAt: now,
    })
    const unfiled: Topic = {
      id: 'topic-system-unfiled', conversationKey: '__unfiled__', displayNo: null,
      title: '未归类', workspaceKey: 'default', status: 'active', activeTaskId: null,
      concurrencyPolicy: 'per-session', createdAt: now, updatedAt: now, lastActiveAt: now,
    }
    const { service, topics, submitted, internals, schedules } = await harness({
      workspaces,
      groups: { get: async id => id === 'team-1' ? { id } : undefined },
      ensureUnfiledTopicId: () => unfiled.id,
      workspaceIdForTopic: topic => topic.id === unfiled.id ? 'workspace-unfiled' : 'workspace-1',
    })
    await topics.save(unfiled)
    const detail = await service.create({
      workspaceId: 'workspace-1',
      teamGroupId: 'team-1',
      title: 'Workspace scoped',
      request: 'run scoped work',
      trigger: { type: 'interval', everyMs: 60_000 },
      agentId: 'agent-1',
    })
    expect(detail.schedule).toMatchObject({
      topicId: 'topic-system-unfiled',
      workspaceId: 'workspace-1',
      teamGroupId: 'team-1',
    })
    expect(await service.list({ workspaceId: 'workspace-1' })).toHaveLength(1)
    expect(await service.list({ teamGroupId: 'team-1' })).toHaveLength(1)
    expect(await service.list({ topicId: 'topic-1' })).toHaveLength(0)
    const dueAt = detail.schedule.nextRunAt!
    const clock = (service as unknown as { deps: { clock: FixedClock } }).deps.clock
    clock.advance(dueAt - clock.now())
    await service.tickDue()
    expect(submitted[0]).toMatchObject({
      topicId: 'topic-system-unfiled',
      workspaceId: 'workspace-1',
    })
    expect(internals[0]).toEqual({ teamGroupId: 'team-1' })
    expect((await schedules.get(detail.schedule.id))?.workspaceId).toBe('workspace-1')
  })

  it('allows attaching an archived Topic label on create and clears/updates scope for tags', async () => {
    const { clock, service, topics, schedules } = await harness({
      ensureUnfiledTopicId: () => 'topic-system-unfiled',
    })
    await topics.save({
      ...topic(clock.now()),
      id: 'topic-system-unfiled',
      conversationKey: '__unfiled__',
      displayNo: null,
      title: '未归类',
    })
    const secondTopic = { ...topic(clock.now()), id: 'topic-2', title: 'Other', status: 'archived' as const }
    await topics.save(secondTopic)
    const detail = await service.create({
      topicId: 'topic-2',
      title: 'Archived label create',
      request: 'can still schedule',
      trigger: { type: 'interval', everyMs: 60_000 },
    })
    expect(detail.schedule.topicId).toBe('topic-2')
    const updated = await service.update(detail.schedule.id, {
      topicId: null,
      workspaceId: null,
      teamGroupId: null,
    })
    expect(updated.schedule.topicId).toBe('topic-system-unfiled')
    expect(updated.schedule.workspaceId).toBeUndefined()
    expect(updated.schedule.teamGroupId).toBeUndefined()
    expect((await schedules.get(detail.schedule.id))?.updatedAt).toBe(clock.now())
  })

})
