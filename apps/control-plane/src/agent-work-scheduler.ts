/** Per-Agent turn concurrency and observable work queue. */

import { availableParallelism } from 'node:os'
import type { Clock, EventStore, IdGenerator, Task, TaskRepository } from '@she/core'
import type { AgentInstanceView, AgentWorkItemView, AgentWorkView } from '@she/protocol'

const ACTIVE_STATUSES = new Set(['dispatching', 'submitted', 'running'])

export interface AgentWorkSchedulerDeps {
  readonly tasks: TaskRepository
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined> | AgentInstanceView | undefined
  readonly clock: Clock
  readonly ids?: IdGenerator
  readonly events?: EventStore
  /** Default CPU-derived concurrency when an Agent has no override. */
  readonly defaultConcurrency?: number
}

function workItem(task: Task, queuePosition?: number): AgentWorkItemView {
  return {
    taskId: task.id,
    topicId: task.topicId,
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

  constructor(private readonly deps: AgentWorkSchedulerDeps) {
    const configured = deps.defaultConcurrency ?? availableParallelism()
    this.defaultConcurrency = Number.isInteger(configured) && configured > 0 ? Math.min(configured, 64) : 1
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
      .filter(task => task.status === 'queued' && !reserved.has(task.id))
      .sort((left, right) => left.createdAt - right.createdAt || left.seq - right.seq)
      .map((task, index) => workItem(task, index + 1))
    const recent = tasks
      .filter(task => !ACTIVE_STATUSES.has(task.status) && task.status !== 'queued')
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .slice(0, 20)
      .map(task => workItem(task))
    return {
      agentId: id,
      configuredConcurrency: configured,
      effectiveConcurrency: configured,
      running,
      queued,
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
        topicId: task.topicId,
        state,
        running,
        limit,
      },
    }]).catch(() => undefined)
  }
}
