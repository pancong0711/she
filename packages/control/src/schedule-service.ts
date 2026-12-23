/** Durable Schedule -> standard Task dispatch service. */

import type {
  Clock,
  EventStore,
  IdGenerator,
  Schedule,
  ScheduleRepository,
  ScheduleRun,
  ScheduleRunRepository,
  SchedulerLease,
  SchedulerLeaseRepository,
  TaskRepository,
  TopicRepository,
  UnitOfWork,
} from '@she/core'
import type {
  CreateScheduleRequest,
  ScheduleDetailView,
  ScheduleRunView,
  ScheduleTriggerView,
  ScheduleView,
  SubmitTaskRequest,
  SubmitTaskResponse,
  UpdateScheduleRequest,
} from '@she/protocol'
import { nextScheduleRunAt, ScheduleTimeError, validateScheduleTrigger } from './schedule-time.js'

export type ScheduleServiceErrorCode = 'invalid_request' | 'not_found' | 'conflict'

export class ScheduleServiceError extends Error {
  readonly code: ScheduleServiceErrorCode

  constructor(code: ScheduleServiceErrorCode, message: string) {
    super(message)
    this.name = 'ScheduleServiceError'
    this.code = code
  }
}

export interface ScheduleTaskDispatcher {
  submit(input: SubmitTaskRequest): Promise<SubmitTaskResponse>
}

export interface ScheduleServiceDeps {
  readonly clock: Clock
  readonly ids: IdGenerator
  readonly topics: TopicRepository
  readonly schedules: ScheduleRepository
  readonly runs: ScheduleRunRepository
  readonly tasks: TaskRepository
  readonly events: EventStore
  readonly dispatcher: ScheduleTaskDispatcher
  /** Recurring runs overdue by more than this are skipped when policy is `skip`. Default 60s. */
  readonly missedGraceMs?: number
  readonly unitOfWork?: UnitOfWork
  /** Optional dual-write resolver for additive Schedule.workspaceId. */
  readonly workspaceIdForTopic?: (topic: import('@she/core').Topic) => Promise<string | undefined> | string | undefined
}

export interface TickScheduleResult {
  readonly due: number
  readonly dispatched: number
  readonly skipped: number
  readonly failed: number
  readonly paused: number
}

export interface SchedulerLoopStatus {
  readonly enabled: boolean
  readonly leader: boolean
  readonly ownerId: string
  readonly lastTickAt: number | null
  readonly lastError: string | null
  readonly updatedAt: number
}

function triggerOf(view: ScheduleTriggerView): Schedule['trigger'] {
  if (view.type === 'cron') return { type: 'cron', expression: view.expression.trim(), timezone: view.timezone.trim() || 'UTC' }
  if (view.type === 'interval') {
    return {
      type: 'interval',
      everyMs: view.everyMs,
      ...(view.startAt === undefined ? {} : { startAt: view.startAt }),
    }
  }
  return { type: 'once', at: view.at }
}

function triggerView(trigger: Schedule['trigger']): ScheduleTriggerView {
  if (trigger.type === 'cron') {
    return { type: 'cron', expression: trigger.expression, timezone: trigger.timezone }
  }
  if (trigger.type === 'interval') {
    return {
      type: 'interval',
      everyMs: trigger.everyMs,
      ...(trigger.startAt === undefined ? {} : { startAt: trigger.startAt }),
    }
  }
  return { type: 'once', at: trigger.at }
}

function excerpt(value: string, length = 40): string {
  return Array.from(value.trim()).slice(0, length).join('')
}

function validateRequestValue(value: string): string {
  const request = value.trim()
  if (request === '') throw new ScheduleServiceError('invalid_request', 'schedule request must not be empty')
  return request
}

function validateTitle(value: string): string {
  const title = value.trim()
  if (title === '') throw new ScheduleServiceError('invalid_request', 'schedule title must not be empty')
  if (Array.from(title).length > 200) throw new ScheduleServiceError('invalid_request', 'schedule title is too long')
  return title
}

function validateTarget(input: {
  readonly agentId?: string | null
  readonly agentSessionId?: string | null
  readonly sessionMode?: 'new' | 'reuse' | 'resume'
}): Pick<Schedule, 'agentId' | 'agentSessionId' | 'sessionMode'> {
  const agentId = input.agentId?.trim() || undefined
  const agentSessionId = input.agentSessionId?.trim() || undefined
  if (agentSessionId !== undefined && input.sessionMode === 'new') {
    throw new ScheduleServiceError('invalid_request', 'sessionMode=new cannot be combined with agentSessionId')
  }
  return {
    ...(agentId === undefined ? {} : { agentId }),
    ...(agentSessionId === undefined ? {} : { agentSessionId }),
    sessionMode: input.sessionMode ?? (agentSessionId === undefined ? 'new' : 'reuse'),
  }
}

export class ScheduleService {
  private readonly missedGraceMs: number

  constructor(private readonly deps: ScheduleServiceDeps) {
    this.missedGraceMs = deps.missedGraceMs ?? 60_000
    if (!Number.isFinite(this.missedGraceMs) || this.missedGraceMs < 0) {
      throw new ScheduleServiceError('invalid_request', 'missedGraceMs must not be negative')
    }
  }

  private async atomic<T>(fn: () => Promise<T>): Promise<T> {
    return this.deps.unitOfWork === undefined ? await fn() : await this.deps.unitOfWork.run(fn)
  }

  async list(filter: { readonly topicId?: string; readonly status?: string; readonly limit?: number; readonly offset?: number } = {}): Promise<readonly ScheduleView[]> {
    const limit = filter.limit ?? 100
    const offset = filter.offset ?? 0
    const schedules = await this.deps.schedules.listPage({
      ...(filter.topicId === undefined ? {} : { topicId: filter.topicId }),
      ...(filter.status === undefined ? {} : { status: filter.status as Schedule['status'] }),
      limit,
      offset,
    })
    const views: ScheduleView[] = []
    for (const schedule of schedules) views.push(await this.toView(schedule))
    return views
  }

  async get(scheduleId: string): Promise<ScheduleDetailView | undefined> {
    const schedule = await this.deps.schedules.get(scheduleId)
    if (schedule === undefined) return undefined
    return {
      schedule: await this.toView(schedule),
      runs: await this.runViews(await this.deps.runs.listBySchedule(schedule.id, 100)),
    }
  }

  async listRuns(scheduleId: string): Promise<readonly ScheduleRunView[]> {
    const schedule = await this.deps.schedules.get(scheduleId)
    if (schedule === undefined) throw new ScheduleServiceError('not_found', `schedule not found: ${scheduleId}`)
    return await this.runViews(await this.deps.runs.listBySchedule(scheduleId, 100))
  }

  async create(input: CreateScheduleRequest): Promise<ScheduleDetailView> {
    return await this.atomic(async () => {
    const topicId = input.topicId.trim()
    if (topicId === '') throw new ScheduleServiceError('invalid_request', 'topicId must not be empty')
    const topic = await this.deps.topics.get(topicId)
    if (topic === undefined) throw new ScheduleServiceError('not_found', `topic not found: ${topicId}`)
    if (topic.status !== 'active') {
      throw new ScheduleServiceError('conflict', `topic ${topic.id} is ${topic.status}; schedules require an active topic`)
    }
    const request = validateRequestValue(input.request)
    const now = this.deps.clock.now()
    const trigger = triggerOf(input.trigger)
    try {
      validateScheduleTrigger(trigger, now)
    } catch (error) {
      if (error instanceof ScheduleTimeError) throw new ScheduleServiceError('invalid_request', error.message)
      throw error
    }
    const target = validateTarget(input)
    const requestedWorkspaceId = input.workspaceId?.trim() || undefined
    const workspaceId = requestedWorkspaceId ?? await this.deps.workspaceIdForTopic?.(topic)
    const scheduleId = this.deps.ids.next('schedule')
    const nextRunAt = nextScheduleRunAt(trigger, now - 1, now)
    if (nextRunAt === null) throw new ScheduleServiceError('invalid_request', 'schedule has no future occurrence')
    const schedule: Schedule = {
      id: scheduleId,
      topicId,
      ...(workspaceId === undefined ? {} : { workspaceId }),
      title: validateTitle(input.title || excerpt(request)),
      request,
      status: 'active',
      trigger,
      missedRunPolicy: input.missedRunPolicy ?? 'run_once',
      ...target,
      priority: input.priority ?? 'background',
      risk: input.risk ?? 'workspace-write',
      nextRunAt,
      lastRunAt: null,
      lastTaskId: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    }
    await this.deps.schedules.save(schedule)
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'schedule',
      aggregateId: schedule.id,
      type: 'schedule.created',
      occurredAt: now,
      payload: {
        scheduleId: schedule.id,
        topicId: schedule.topicId,
        ...(schedule.workspaceId === undefined ? {} : { workspaceId: schedule.workspaceId }),
        triggerKind: schedule.trigger.type,
        nextRunAt: schedule.nextRunAt,
      },
    }])
    return await this.requireDetail(schedule.id)
  
    })}

  async update(scheduleId: string, input: UpdateScheduleRequest): Promise<ScheduleDetailView> {
    return await this.atomic(async () => {
    const current = await this.deps.schedules.get(scheduleId)
    if (current === undefined) throw new ScheduleServiceError('not_found', `schedule not found: ${scheduleId}`)
    const now = this.deps.clock.now()
    const changedFields: string[] = []
    let trigger = current.trigger
    if (input.trigger !== undefined) {
      trigger = triggerOf(input.trigger)
      try {
        validateScheduleTrigger(trigger, now)
      } catch (error) {
        if (error instanceof ScheduleTimeError) throw new ScheduleServiceError('invalid_request', error.message)
        throw error
      }
      changedFields.push('trigger')
    }
    let title = current.title
    if (input.title !== undefined) {
      title = validateTitle(input.title)
      if (title !== current.title) changedFields.push('title')
    }
    let request = current.request
    if (input.request !== undefined) {
      request = validateRequestValue(input.request)
      if (request !== current.request) changedFields.push('request')
    }
    let missedRunPolicy = current.missedRunPolicy
    if (input.missedRunPolicy !== undefined) {
      missedRunPolicy = input.missedRunPolicy
      if (missedRunPolicy !== current.missedRunPolicy) changedFields.push('missedRunPolicy')
    }
    const target = validateTarget({
      agentId: input.agentId === undefined ? (current.agentId ?? null) : input.agentId,
      agentSessionId: input.agentSessionId === undefined ? (current.agentSessionId ?? null) : input.agentSessionId,
      sessionMode: input.sessionMode ?? current.sessionMode,
    })
    if (target.agentId !== current.agentId || target.agentSessionId !== current.agentSessionId
      || target.sessionMode !== current.sessionMode) changedFields.push('target')
    const priority = input.priority ?? current.priority
    const risk = input.risk ?? current.risk
    if (priority !== current.priority) changedFields.push('priority')
    if (risk !== current.risk) changedFields.push('risk')
    const shouldRecompute = input.trigger !== undefined || (current.status === 'active' && current.nextRunAt === null)
    const nextRunAt = shouldRecompute
      ? nextScheduleRunAt(trigger, now - 1, now)
      : current.nextRunAt
    const updated: Schedule = {
      ...current,
      title,
      request,
      trigger,
      missedRunPolicy,
      ...target,
      priority,
      risk,
      nextRunAt,
      updatedAt: now,
      completedAt: current.status === 'completed' ? current.completedAt : null,
    }
    await this.deps.schedules.save(updated)
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'schedule',
      aggregateId: updated.id,
      type: 'schedule.updated',
      occurredAt: now,
      payload: {
        scheduleId: updated.id,
        topicId: updated.topicId,
        status: updated.status,
        changedFields,
      },
    }])
    return await this.requireDetail(updated.id)
  
    })}

  async pause(scheduleId: string): Promise<ScheduleDetailView> {
    return await this.atomic(async () => {
    const schedule = await this.deps.schedules.get(scheduleId)
    if (schedule === undefined) throw new ScheduleServiceError('not_found', `schedule not found: ${scheduleId}`)
    if (schedule.status === 'completed') throw new ScheduleServiceError('conflict', 'completed schedules cannot be paused')
    if (schedule.status === 'paused') return await this.requireDetail(scheduleId)
    const now = this.deps.clock.now()
    await this.deps.schedules.save({ ...schedule, status: 'paused', updatedAt: now })
    await this.eventsUpdated(schedule.id, schedule.topicId, 'paused', ['status'], now)
    return await this.requireDetail(scheduleId)
  
    })}

  async resume(scheduleId: string): Promise<ScheduleDetailView> {
    return await this.atomic(async () => {
    const schedule = await this.deps.schedules.get(scheduleId)
    if (schedule === undefined) throw new ScheduleServiceError('not_found', `schedule not found: ${scheduleId}`)
    if (schedule.status === 'completed') throw new ScheduleServiceError('conflict', 'completed schedules cannot be resumed')
    const now = this.deps.clock.now()
    const nextRunAt = schedule.nextRunAt !== null && schedule.nextRunAt > now
      ? schedule.nextRunAt
      : nextScheduleRunAt(schedule.trigger, now - 1, now)
    if (nextRunAt === null) throw new ScheduleServiceError('conflict', 'schedule has no future occurrence')
    await this.deps.schedules.save({ ...schedule, status: 'active', nextRunAt, updatedAt: now })
    await this.eventsUpdated(schedule.id, schedule.topicId, 'active', ['status'], now)
    return await this.requireDetail(scheduleId)
  
    })}

  async runNow(scheduleId: string): Promise<ScheduleDetailView> {
    return await this.atomic(async () => {
    const schedule = await this.deps.schedules.get(scheduleId)
    if (schedule === undefined) throw new ScheduleServiceError('not_found', `schedule not found: ${scheduleId}`)
    if (schedule.status === 'completed') throw new ScheduleServiceError('conflict', 'completed schedules cannot be run manually')
    const topic = await this.deps.topics.get(schedule.topicId)
    if (topic === undefined) throw new ScheduleServiceError('not_found', `topic not found: ${schedule.topicId}`)
    if (topic.status !== 'active') {
      throw new ScheduleServiceError('conflict', `topic ${topic.id} is ${topic.status}; resume the topic before running the schedule`)
    }
    const now = this.deps.clock.now()
    let scheduledFor = now
    let claimed = await this.claimManualRun(schedule, scheduledFor, now)
    while (!claimed.created) {
      scheduledFor += 1
      claimed = await this.claimManualRun(schedule, scheduledFor, now)
    }
    await this.dispatchRun(schedule, claimed.run, now, false)
    return await this.requireDetail(scheduleId)
  
    })}

  /** Process all due schedules once. Safe to call repeatedly; occurrence claims are idempotent. */
  async tickDue(now = this.deps.clock.now()): Promise<TickScheduleResult> {
    return await this.atomic(async () => {
    const due = await this.deps.schedules.listDue(now)
    let dispatched = 0
    let skipped = 0
    let failed = 0
    let paused = 0
    for (const schedule of due) {
      const topic = await this.deps.topics.get(schedule.topicId)
      if (topic === undefined || topic.status !== 'active') {
        const reason = topic === undefined
          ? `topic not found: ${schedule.topicId}`
          : `topic is ${topic.status}`
        await this.deps.schedules.save({
          ...schedule,
          status: 'paused',
          lastError: reason,
          updatedAt: now,
        })
        await this.eventsUpdated(schedule.id, schedule.topicId, 'paused', ['status'], now)
        paused += 1
        continue
      }
      const scheduledFor = schedule.nextRunAt
      if (scheduledFor === null) continue
      const recurring = schedule.trigger.type !== 'once'
      const overdue = now - scheduledFor
      if (recurring && schedule.missedRunPolicy === 'skip' && overdue > this.missedGraceMs) {
        const run = await this.claimRun(schedule, scheduledFor, 'scheduled', now)
        const skippedRun: ScheduleRun = {
          ...run,
          status: 'skipped',
          error: `missed run skipped (${overdue}ms overdue)`,
          updatedAt: now,
        }
        await this.deps.runs.save(skippedRun)
        await this.advanceSchedule(schedule, scheduledFor, now, null, skippedRun.error)
        await this.eventsRun(skippedRun)
        skipped += 1
        continue
      }
      const run = await this.claimRun(schedule, scheduledFor, 'scheduled', now)
      if (run.status === 'dispatched' && run.taskId !== null) {
        await this.advanceSchedule(schedule, scheduledFor, now, run.taskId, null)
        continue
      }
      try {
        await this.dispatchRun(schedule, run, now, true)
        dispatched += 1
      } catch {
        failed += 1
      }
    }
    return { due: due.length, dispatched, skipped, failed, paused }
  
    })}

  private async dispatchRun(
    schedule: Schedule,
    run: ScheduleRun,
    now: number,
    advance: boolean,
  ): Promise<ScheduleRun> {
    const idempotencyKey = `schedule:${schedule.id}:${run.scheduledFor}`
    try {
      const submitted = await this.deps.dispatcher.submit({
        request: schedule.request,
        topicId: schedule.topicId,
        ...(schedule.agentId === undefined ? {} : { agentId: schedule.agentId }),
        ...(schedule.agentSessionId === undefined ? {} : { agentSessionId: schedule.agentSessionId }),
        sessionMode: schedule.sessionMode,
        idempotencyKey,
        scheduleId: schedule.id,
      })
      const dispatchedRun: ScheduleRun = {
        ...run,
        status: 'dispatched',
        taskId: submitted.task.taskId,
        error: null,
        updatedAt: now,
      }
      await this.deps.runs.save(dispatchedRun)
      if (advance) await this.advanceSchedule(schedule, run.scheduledFor, now, submitted.task.taskId, null)
      else await this.recordManualDispatch(schedule, submitted.task.taskId, now)
      await this.eventsRun(dispatchedRun)
      return dispatchedRun
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const failedRun: ScheduleRun = {
        ...run,
        status: 'failed',
        error: message,
        updatedAt: now,
      }
      await this.deps.runs.save(failedRun)
      if (advance) await this.advanceSchedule(schedule, run.scheduledFor, now, null, message)
      else await this.recordManualDispatch(schedule, null, now, message)
      await this.eventsRun(failedRun)
      throw error
    }
  }

  private async claimManualRun(schedule: Schedule, scheduledFor: number, now: number): Promise<{ run: ScheduleRun; created: boolean }> {
    return await this.deps.runs.claim({
      id: this.deps.ids.next('srun'),
      scheduleId: schedule.id,
      scheduledFor,
      cause: 'manual',
      status: 'claimed',
      taskId: null,
      error: null,
      createdAt: now,
      updatedAt: now,
    })
  }

  private async claimRun(
    schedule: Schedule,
    scheduledFor: number,
    cause: 'scheduled' | 'manual',
    now: number,
  ): Promise<ScheduleRun> {
    const result = await this.deps.runs.claim({
      id: this.deps.ids.next('srun'),
      scheduleId: schedule.id,
      scheduledFor,
      cause,
      status: 'claimed',
      taskId: null,
      error: null,
      createdAt: now,
      updatedAt: now,
    })
    return result.run
  }

  private async advanceSchedule(
    schedule: Schedule,
    scheduledFor: number,
    now: number,
    taskId: string | null,
    error: string | null,
  ): Promise<void> {
    const oneShot = schedule.trigger.type === 'once'
    const nextRunAt = oneShot
      ? null
      : nextScheduleRunAt(schedule.trigger, scheduledFor, now)
    const updated: Schedule = {
      ...schedule,
      status: oneShot ? 'completed' : schedule.status,
      nextRunAt,
      lastRunAt: now,
      lastTaskId: taskId ?? schedule.lastTaskId,
      lastError: error,
      updatedAt: now,
      completedAt: oneShot ? now : schedule.completedAt,
    }
    await this.deps.schedules.save(updated)
  }

  private async recordManualDispatch(schedule: Schedule, taskId: string | null, now: number, error: string | null = null): Promise<void> {
    await this.deps.schedules.save({
      ...schedule,
      lastRunAt: now,
      lastTaskId: taskId ?? schedule.lastTaskId,
      lastError: error,
      updatedAt: now,
    })
  }

  private async eventsUpdated(scheduleId: string, topicId: string, status: string, changedFields: readonly string[], now: number): Promise<void> {
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'schedule',
      aggregateId: scheduleId,
      type: 'schedule.updated',
      occurredAt: now,
      payload: { scheduleId, topicId, status, changedFields },
    }])
  }

  private async eventsRun(run: ScheduleRun): Promise<void> {
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'schedule',
      aggregateId: run.scheduleId,
      type: 'schedule.run',
      occurredAt: run.updatedAt,
      payload: {
        scheduleId: run.scheduleId,
        runId: run.id,
        scheduledFor: run.scheduledFor,
        cause: run.cause,
        status: run.status,
        ...(run.taskId === null ? {} : { taskId: run.taskId }),
        ...(run.error === null ? {} : { error: run.error }),
      },
    }])
  }

  private async runViews(runs: readonly ScheduleRun[]): Promise<readonly ScheduleRunView[]> {
    const result: ScheduleRunView[] = []
    for (const run of runs) {
      const task = run.taskId === null ? undefined : await this.deps.tasks.get(run.taskId)
      result.push(runView(run, task?.status))
    }
    return result
  }

  private async toView(schedule: Schedule): Promise<ScheduleView> {
    const [topic, lastTask] = await Promise.all([
      this.deps.topics.get(schedule.topicId),
      schedule.lastTaskId === null ? Promise.resolve(undefined) : this.deps.tasks.get(schedule.lastTaskId),
    ])
    return {
      id: schedule.id,
      topicId: schedule.topicId,
      ...(schedule.workspaceId === undefined ? {} : { workspaceId: schedule.workspaceId }),
      ...(topic === undefined ? {} : { topicTitle: topic.title }),
      title: schedule.title,
      request: schedule.request,
      status: schedule.status,
      trigger: triggerView(schedule.trigger),
      missedRunPolicy: schedule.missedRunPolicy,
      ...(schedule.agentId === undefined ? {} : { agentId: schedule.agentId }),
      ...(schedule.agentSessionId === undefined ? {} : { agentSessionId: schedule.agentSessionId }),
      sessionMode: schedule.sessionMode,
      priority: schedule.priority,
      risk: schedule.risk,
      nextRunAt: schedule.nextRunAt,
      lastRunAt: schedule.lastRunAt,
      lastTaskId: schedule.lastTaskId,
      ...(lastTask === undefined ? {} : { lastTaskStatus: lastTask.status }),
      lastError: schedule.lastError,
      createdAt: schedule.createdAt,
      updatedAt: schedule.updatedAt,
      completedAt: schedule.completedAt,
    }
  }

  private async requireDetail(scheduleId: string): Promise<ScheduleDetailView> {
    const detail = await this.get(scheduleId)
    if (detail === undefined) throw new ScheduleServiceError('not_found', `schedule disappeared: ${scheduleId}`)
    return detail
  }
}

function runView(run: ScheduleRun, taskStatus?: string): ScheduleRunView {
  return {
    id: run.id,
    scheduleId: run.scheduleId,
    scheduledFor: run.scheduledFor,
    cause: run.cause,
    status: run.status,
    taskId: run.taskId,
    ...(taskStatus === undefined ? {} : { taskStatus }),
    error: run.error,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
  }
}

export interface SchedulerLoopOptions {
  readonly pollIntervalMs?: number
  readonly leaseTtlMs?: number
  readonly ownerId: string
}

/** One-process scheduler leader loop backed by a durable lease. */
export class SchedulerLoop {
  private readonly pollIntervalMs: number
  private readonly leaseTtlMs: number
  private readonly ownerId: string
  private timer: ReturnType<typeof setInterval> | undefined
  private running = false
  private leader = false
  private lastTickAt: number | null = null
  private lastError: string | null = null
  private statusUpdatedAt = 0

  constructor(
    private readonly service: ScheduleService,
    private readonly leases: SchedulerLeaseRepository,
    private readonly clock: Clock,
    options: SchedulerLoopOptions,
  ) {
    this.pollIntervalMs = options.pollIntervalMs ?? 5_000
    this.leaseTtlMs = options.leaseTtlMs ?? 30_000
    this.ownerId = options.ownerId
    if (this.ownerId.trim() === '') throw new ScheduleServiceError('invalid_request', 'scheduler ownerId must not be empty')
    if (!Number.isFinite(this.pollIntervalMs) || this.pollIntervalMs < 1) {
      throw new ScheduleServiceError('invalid_request', 'scheduler pollIntervalMs must be positive')
    }
    if (!Number.isFinite(this.leaseTtlMs) || this.leaseTtlMs < this.pollIntervalMs) {
      throw new ScheduleServiceError('invalid_request', 'scheduler leaseTtlMs must be at least pollIntervalMs')
    }
    this.statusUpdatedAt = this.clock.now()
  }

  async start(): Promise<void> {
    if (this.timer !== undefined) return
    await this.tick()
    this.timer = setInterval(() => { void this.tick() }, this.pollIntervalMs)
    this.timer.unref?.()
  }

  async stop(): Promise<void> {
    if (this.timer !== undefined) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    if (this.leader) {
      await this.leases.delete('scheduler:leader').catch(() => undefined)
      this.leader = false
    }
  }

  async tick(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      const now = this.clock.now()
      const lease: SchedulerLease = {
        id: 'scheduler:leader',
        ownerId: this.ownerId,
        acquiredAt: now,
        heartbeatAt: now,
        expiresAt: now + this.leaseTtlMs,
        ttlMs: this.leaseTtlMs,
      }
      const current = await this.leases.get(lease.id)
      this.leader = await this.leases.tryAcquire({
        ...lease,
        acquiredAt: current?.ownerId === this.ownerId ? current.acquiredAt : now,
      }, now)
      if (this.leader) {
        await this.service.tickDue(now)
        this.lastTickAt = now
      }
      this.lastError = null
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error)
    } finally {
      this.statusUpdatedAt = this.clock.now()
      this.running = false
    }
  }

  status(): SchedulerLoopStatus {
    return {
      enabled: true,
      leader: this.leader,
      ownerId: this.ownerId,
      lastTickAt: this.lastTickAt,
      lastError: this.lastError,
      updatedAt: this.statusUpdatedAt,
    }
  }
}
