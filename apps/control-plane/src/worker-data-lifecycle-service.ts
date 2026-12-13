/** Durable worker task-data lifecycle leases and janitor. */

import type {
  AgentGroupRepository,
  Clock,
  EventStore,
  IdGenerator,
  SheDomainEvent,
  Task,
  TaskRepository,
  WorkerDataLease,
  WorkerDataLeaseRepository,
  WorkerDataPolicy,
} from '@she/core'
import type { AgentInstanceView, WorkerDataLeaseView } from '@she/protocol'

export interface WorkerDataLifecycleDeps {
  readonly clock: Clock
  readonly ids: IdGenerator
  readonly groups: AgentGroupRepository
  readonly leases: WorkerDataLeaseRepository
  readonly tasks: TaskRepository
  readonly events: EventStore
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined>
  readonly scrubData: (sandboxName: string, policy: WorkerDataPolicy) => Promise<void>
  /** Optional safety barrier such as an active group backup hold. */
  readonly beforeScrub?: (lease: WorkerDataLease) => Promise<void>
  readonly pollIntervalMs?: number
  readonly retryDelayMs?: number
  readonly maxAttempts?: number
}

export interface WorkerDataLifecycleStatus {
  readonly state: 'idle' | 'running' | 'error' | 'stopped'
  readonly lastReapedLeaseId?: string
  readonly lastError?: string
  readonly updatedAt: number
}

function leaseView(lease: WorkerDataLease): WorkerDataLeaseView {
  return {
    id: lease.id,
    schema: 1,
    taskId: lease.taskId,
    ...(lease.groupId === undefined ? {} : { groupId: lease.groupId }),
    ...(lease.workerGrantId === undefined ? {} : { workerGrantId: lease.workerGrantId }),
    agentId: lease.agentId,
    ...(lease.sandboxName === undefined ? {} : { sandboxName: lease.sandboxName }),
    state: lease.state,
    policy: lease.policy,
    createdAt: lease.createdAt,
    sealedAt: lease.sealedAt,
    expiresAt: lease.expiresAt,
    ...(lease.cleanedAt === undefined ? {} : { cleanedAt: lease.cleanedAt }),
    attempts: lease.attempts,
    ...(lease.lastError === undefined ? {} : { lastError: lease.lastError }),
  }
}

/**
 * Shared workers are cleaned only after the report/artifact path has settled.
 * The lease is durable so a control-plane restart cannot silently forget an
 * outstanding cleanup obligation.
 */
export class WorkerDataLifecycleService {
  private readonly controller = new AbortController()
  private loopPromise: Promise<void> | undefined
  private state: WorkerDataLifecycleStatus['state'] = 'idle'
  private lastReapedLeaseId: string | undefined
  private lastError: string | undefined
  private updatedAt: number

  constructor(private readonly deps: WorkerDataLifecycleDeps) {
    this.updatedAt = deps.clock.now()
    const interval = deps.pollIntervalMs ?? 15_000
    if (!Number.isInteger(interval) || interval < 1_000) throw new Error('worker data janitor pollIntervalMs must be at least 1000ms')
  }

  status(): WorkerDataLifecycleStatus {
    return {
      state: this.state,
      ...(this.lastReapedLeaseId === undefined ? {} : { lastReapedLeaseId: this.lastReapedLeaseId }),
      ...(this.lastError === undefined ? {} : { lastError: this.lastError }),
      updatedAt: this.updatedAt,
    }
  }

  async list(): Promise<readonly WorkerDataLeaseView[]> {
    return (await this.deps.leases.listAll()).map(leaseView)
  }

  async onTaskTerminal(task: Task): Promise<WorkerDataLeaseView | undefined> {
    if (!['succeeded', 'failed', 'cancelled', 'interrupted'].includes(task.status)) return undefined
    if (task.agentId === undefined || task.targetGroupId === undefined) return undefined
    const existing = await this.deps.leases.getByTaskId(task.id)
    if (existing !== undefined) return leaseView(existing)
    const group = await this.deps.groups.get(task.targetGroupId)
    const policy = group?.dataPolicy
    if (policy === undefined || policy.mode === 'persistent') return undefined
    const agent = await this.deps.getAgent(task.agentId)
    if (agent?.sandboxName === undefined || agent.sandboxName === '') return undefined
    const now = this.deps.clock.now()
    const lease: WorkerDataLease = {
      id: this.deps.ids.next('worker-data-lease'),
      schema: 1,
      taskId: task.id,
      groupId: task.targetGroupId,
      ...(task.workerGrantId === undefined ? {} : { workerGrantId: task.workerGrantId }),
      agentId: task.agentId,
      sandboxName: agent.sandboxName,
      state: 'sealed',
      policy,
      createdAt: now,
      sealedAt: now,
      expiresAt: now + policy.retentionMs,
      attempts: 0,
    }
    await this.deps.leases.save(lease)
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'worker_data',
      aggregateId: lease.id,
      type: 'worker_data.sealed',
      occurredAt: now,
      payload: {
        leaseId: lease.id,
        taskId: lease.taskId,
        agentId: lease.agentId,
        ...(lease.sandboxName === undefined ? {} : { sandboxName: lease.sandboxName }),
        expiresAt: lease.expiresAt,
      },
    } satisfies SheDomainEvent])
    return leaseView(lease)
  }

  async reapDue(): Promise<readonly WorkerDataLeaseView[]> {
    if (this.state !== 'running') this.state = 'running'
    const now = this.deps.clock.now()
    const due = await this.deps.leases.listDue(now, 20)
    const reaped: WorkerDataLeaseView[] = []
    for (const lease of due) {
      const result = await this.reapLease(lease, now)
      if (result !== undefined) reaped.push(result)
    }
    this.updatedAt = this.deps.clock.now()
    if (this.state === 'running') this.state = 'idle'
    return reaped
  }

  async reapLeaseById(id: string): Promise<WorkerDataLeaseView> {
    const lease = await this.deps.leases.get(id)
    if (lease === undefined) throw new Error(`worker data lease not found: ${id}`)
    const result = await this.reapLease(lease, this.deps.clock.now())
    if (result === undefined) throw new Error(`worker data lease is not eligible for cleanup: ${id}`)
    return result
  }

  private async reapLease(lease: WorkerDataLease, now: number): Promise<WorkerDataLeaseView | undefined> {
    if (lease.state === 'cleaned' || lease.state === 'failed') return undefined
    if (lease.expiresAt > now) return undefined
    if (lease.sandboxName === undefined || lease.sandboxName === '') {
      return await this.failLease(lease, 'worker sandbox name is missing', now, false)
    }
    const active = (await this.deps.tasks.summarizeActiveByAgent()).find(load => load.agentId === lease.agentId)
    if ((active?.activeTasks ?? 0) > 0) {
      const deferred = { ...lease, expiresAt: now + (this.deps.pollIntervalMs ?? 15_000) }
      await this.deps.leases.save(deferred)
      return leaseView(deferred)
    }
    const pending: WorkerDataLease = { ...lease, state: 'cleanup_pending', attempts: lease.attempts + 1 }
    await this.deps.leases.save(pending)
    try {
      await this.deps.beforeScrub?.(lease)
      await this.deps.scrubData(lease.sandboxName, lease.policy)
      const cleanedAt = this.deps.clock.now()
      const cleaned: WorkerDataLease = {
        ...pending,
        state: 'cleaned',
        cleanedAt,
      }
      await this.deps.leases.save(cleaned)
      this.lastReapedLeaseId = cleaned.id
      this.lastError = undefined
      await this.deps.events.append([{
        eventId: this.deps.ids.next('event'),
        aggregateType: 'worker_data',
        aggregateId: cleaned.id,
        type: 'worker_data.cleaned',
        occurredAt: cleanedAt,
        payload: {
          leaseId: cleaned.id,
          taskId: cleaned.taskId,
          agentId: cleaned.agentId,
          ...(cleaned.sandboxName === undefined ? {} : { sandboxName: cleaned.sandboxName }),
          attempts: cleaned.attempts,
        },
      } satisfies SheDomainEvent])
      return leaseView(cleaned)
    } catch (error) {
      return await this.failLease(pending, error instanceof Error ? error.message : String(error), now, true)
    }
  }

  private async failLease(lease: WorkerDataLease, error: string, now: number, retryable: boolean): Promise<WorkerDataLeaseView> {
    const maxAttempts = this.deps.maxAttempts ?? 5
    const terminal = !retryable || lease.attempts >= maxAttempts
    const next: WorkerDataLease = {
      ...lease,
      state: terminal ? 'failed' : 'sealed',
      expiresAt: terminal ? lease.expiresAt : now + (this.deps.retryDelayMs ?? 60_000),
      lastError: error,
    }
    await this.deps.leases.save(next)
    this.lastError = error
    this.updatedAt = now
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'worker_data',
      aggregateId: next.id,
      type: 'worker_data.cleanup_failed',
      occurredAt: now,
      payload: {
        leaseId: next.id,
        taskId: next.taskId,
        agentId: next.agentId,
        ...(next.sandboxName === undefined ? {} : { sandboxName: next.sandboxName }),
        attempts: next.attempts,
        terminal,
        error,
      },
    } satisfies SheDomainEvent])
    return leaseView(next)
  }

  start(): void {
    if (this.loopPromise !== undefined) return
    this.state = 'idle'
    this.loopPromise = this.loop()
  }

  async stop(): Promise<void> {
    this.controller.abort()
    await this.loopPromise?.catch(() => undefined)
    this.loopPromise = undefined
    this.state = 'stopped'
    this.updatedAt = this.deps.clock.now()
  }

  private async loop(): Promise<void> {
    while (!this.controller.signal.aborted) {
      try {
        await this.reapDue()
      } catch (error) {
        this.state = 'error'
        this.lastError = error instanceof Error ? error.message : String(error)
        this.updatedAt = this.deps.clock.now()
      }
      await new Promise<void>(resolvePromise => {
        const timer = setTimeout(resolvePromise, this.deps.pollIntervalMs ?? 15_000)
        timer.unref()
      })
    }
  }
}
