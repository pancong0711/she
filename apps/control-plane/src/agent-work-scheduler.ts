/** Per-Agent turn concurrency and observable work queue. */

import { availableParallelism } from 'node:os'
import type { Clock, EventStore, IdGenerator, Task, TaskRepository, TaskWaitRepository } from '@she/core'
import type { AgentInstanceView, AgentWorkItemView, AgentWorkView } from '@she/protocol'

const ACTIVE_STATUSES = new Set(['dispatching', 'submitted', 'running'])
const WAITING_STATUSES = new Set(['waiting_reply', 'waiting_approval', 'waiting_resource', 'waiting_job'])
const DEFAULT_MAX_QUEUED_TASKS = 5

export interface AgentWorkSchedulerDeps {
  readonly tasks: TaskRepository
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined> | AgentInstanceView | undefined
  readonly clock: Clock
  readonly ids?: IdGenerator
  readonly events?: EventStore
  /** Default CPU-derived concurrency when an Agent has no override. */
  readonly defaultConcurrency?: number
  /** Durable waiting registrations exposed in Agent work inspection. */
  readonly taskWaits?: Pick<TaskWaitRepository, 'list'>
  /** Per-Agent queued-task cap; 0 means unlimited. Defaults to 5. */
  readonly maxQueuedTasks?: number
}

function workItem(task: Task, queuePosition?: number): AgentWorkItemView {
  return {
    taskId: task.id,
    ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
    status: task.status,
    agentId: task.agentId ?? '',
    ...(task.agentSessionId === null ? {} : { agentSessionId: task.agentSessionId }),
    title: task.requestExcerpt,
    ...(queuePosition === undefined ? {} : { queuePosition }),
    createdAt: task.createdAt,
    ...(task.startedAt === null ? {} : { startedAt: task.startedAt }),
    ...(task.finishedAt === null ? {} : { finishedAt: task.finishedAt }),
  }
}

/**
 * Reserves at most `effectiveConcurrency(agentId)` task slots for one Agent.
 *
 * Tasks that cannot reserve remain `queued` in the task repository. This class
 * deliberately does not claim them, so queue positions stay observable.
 */
export class AgentWorkScheduler {
  private readonly active = new Map<string, Set<string>>()
  private readonly defaultConcurrency: number
  private readonly maxQueuedTasks: number

  constructor(private readonly deps: AgentWorkSchedulerDeps) {
    const configured = deps.defaultConcurrency ?? availableParallelism()
    this.defaultConcurrency = Number.isInteger(configured) && configured > 0 ? Math.min(configured, 64) : 1
    const maxQueued = deps.maxQueuedTasks ?? DEFAULT_MAX_QUEUED_TASKS
    this.maxQueuedTasks = Number.isInteger(maxQueued) && maxQueued >= 0 ? maxQueued : DEFAULT_MAX_QUEUED_TASKS
  }

  async configuredConcurrency(agentId: string): Promise<number> {
    const agent = await this.deps.getAgent(agentId)
    const requested = agent?.concurrencyLimit ?? this.defaultConcurrency
    return Number.isInteger(requested) && requested > 0 ? Math.min(requested, 64) : this.defaultConcurrency
  }

  async effectiveConcurrency(agentId: string): Promise<number> {
    return await this.configuredConcurrency(agentId)
  }

  async reserve(task: Task): Promise<boolean> {
    const agentId = task.agentId?.trim()
    if (agentId === undefined || agentId === '') return true
    const limit = await this.effectiveConcurrency(agentId)
    const running = this.active.get(agentId) ?? new Set<string>()
    if (running.has(task.id)) return true
    if (running.size >= limit) return false
    running.add(task.id)
    this.active.set(agentId, running)
    await this.append(task, 'started', running.size, limit)
    return true
  }

  async release(task: Task): Promise<void> {
    const agentId = task.agentId?.trim()
    if (agentId === undefined || agentId === '') return
    const running = this.active.get(agentId)
    if (running === undefined || !running.delete(task.id)) return
    if (running.size === 0) this.active.delete(agentId)
    await this.append(task, 'finished', running.size, await this.effectiveConcurrency(agentId))
  }

  async work(agentId: string): Promise<AgentWorkView> {
    const id = agentId.trim()
    const configured = await this.configuredConcurrency(id)
    const tasks = this.deps.tasks.listByAgent !== undefined
      ? await this.deps.tasks.listByAgent(id)
      : (await this.deps.tasks.listAll()).filter(task => task.agentId === id)
    const reserved = this.active.get(id) ?? new Set<string>()
    const running = tasks
      .filter(task => ACTIVE_STATUSES.has(task.status) || reserved.has(task.id))
      .sort((left, right) => (left.startedAt ?? left.createdAt) - (right.startedAt ?? right.createdAt))
      .map(task => workItem(task))
    const queued = tasks
      .filter(task => (task.status === 'queued' || task.status === 'ready') && !reserved.has(task.id))
      .sort((left, right) =>
        Number(right.status === 'ready') - Number(left.status === 'ready')
        || left.createdAt - right.createdAt
        || left.seq - right.seq)
      .map((task, index) => workItem(task, index + 1))
    const waiting = tasks
      .filter(task => WAITING_STATUSES.has(task.status))
      .sort((left, right) => left.createdAt - right.createdAt || left.seq - right.seq)
      .map(task => workItem(task))
    const activeWaits = this.deps.taskWaits === undefined
      ? []
      : (await this.deps.taskWaits.list({ agentId: id, status: 'active', limit: 100 })).map(wait => ({
          id: wait.id,
          taskId: wait.taskId,
          agentId: wait.agentId,
          ...(wait.agentSessionId === null ? {} : { agentSessionId: wait.agentSessionId }),
          kind: wait.kind,
          refId: wait.refId,
          ...(wait.threadId === undefined ? {} : { threadId: wait.threadId }),
          ...(wait.reason === undefined ? {} : { reason: wait.reason }),
          sessionOccupied: wait.sessionOccupied,
          status: wait.status,
          createdAt: wait.createdAt,
          ...(wait.deadlineAt === undefined ? {} : { deadlineAt: wait.deadlineAt }),
          ...(wait.resolvedAt === undefined ? {} : { resolvedAt: wait.resolvedAt }),
        }))
    const recent = tasks
      .filter(task =>
        !ACTIVE_STATUSES.has(task.status)
        && !WAITING_STATUSES.has(task.status)
        && task.status !== 'queued'
        && task.status !== 'ready')
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .slice(0, 20)
      .map(task => workItem(task))
    return {
      agentId: id,
      configuredConcurrency: configured,
      effectiveConcurrency: configured,
      running,
      queued,
      waiting,
      activeWaits,
      maxQueuedTasks: this.maxQueuedTasks,
      queueFull: this.maxQueuedTasks > 0 && queued.filter(task => task.status === 'queued').length >= this.maxQueuedTasks,
      recent,
      updatedAt: this.deps.clock.now(),
    }
  }

  activeTaskIds(agentId: string): readonly string[] {
    return [...(this.active.get(agentId.trim()) ?? [])]
  }

  private async append(task: Task, state: 'started' | 'finished', running: number, limit: number): Promise<void> {
    if (this.deps.events === undefined || this.deps.ids === undefined) return
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'agent_work',
      aggregateId: task.agentId ?? task.id,
      type: state === 'started' ? 'agent.work.started' : 'agent.work.finished',
      occurredAt: this.deps.clock.now(),
      payload: {
        agentId: task.agentId ?? '',
        taskId: task.id,
        ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
        state,
        running,
        limit,
      },
    }]).catch(() => undefined)
  }
}
