/**
 * Global scope-based TaskQueue.
 *
 * The queue derives its serialization barriers from the hard execution scopes:
 *
 * - AgentSession: one active/occupying task per session (hard serial);
 * - Workspace: at most one actively executing non-read-only task per
 *   workspace (project write lock; waiting tasks do not hold the lock);
 * - Agent: optional per-Agent concurrency limit and slot reservation;
 * - Task: one lease per task and at most one dispatcher.
 *
 * Topic is treated as an optional tag/snapshot and is never consulted for
 * claim eligibility.
 */

import {
  isLeaseExpired,
  type Clock,
  type IdGenerator,
  type LeaseRepository,
  type Task,
  type TaskLease,
  type TaskRepository,
  type TaskStatus,
  type Topic,
  type TopicId,
  type TopicRepository,
  type UnitOfWork,
  type WorkspaceId,
} from '@she/core'
import { TaskService, TaskServiceError, type TaskServiceDeps } from './task-service.js'

const ACTIVE_TASK_STATUSES = new Set<TaskStatus>(['dispatching', 'submitted', 'running'])
// Waiting tasks keep their AgentSession reserved but release Agent execution
// slots and Workspace write locks.
const OCCUPYING_TASK_STATUSES = new Set<TaskStatus>([
  'dispatching', 'submitted', 'running',
  'waiting_reply', 'waiting_approval', 'waiting_resource', 'waiting_job',
])
const RUNNABLE_TASK_STATUSES = new Set<TaskStatus>(['queued', 'ready'])
const PRIORITY_RANK: Readonly<Record<Task['priority'], number>> = {
  interactive: 0,
  background: 1,
  batch: 2,
}

export interface TaskQueueOptions {
  /** Default lease duration for claims and heartbeats. Defaults to 5 minutes. */
  readonly defaultLeaseTtlMs?: number
  /**
   * Serialize actively executing non-read-only tasks that share a workspace.
   * Defaults to true. Set false to fall back to Session/Agent limits only.
   */
  readonly workspaceWriteLock?: boolean
}

export interface TaskQueueClaimInput {
  readonly ownerId: string
  /** Optional override of the queue's default lease TTL. */
  readonly leaseTtlMs?: number
  /** Return the effective per-Agent concurrency limit. */
  readonly agentConcurrencyLimit?: (agentId: string) => Promise<number> | number
  /** Reserve an Agent turn slot before the task is claimed. */
  readonly reserveAgentSlot?: (task: Task) => Promise<boolean> | boolean
  /** Release a reservation if claiming fails after it was acquired. */
  readonly releaseAgentSlot?: (task: Task) => Promise<void> | void
  /** Optional claim filters; omit for global queue dispatch. */
  readonly topicId?: TopicId
  readonly workspaceId?: WorkspaceId
  readonly agentId?: string
}

export interface TaskQueueClaimResult {
  readonly task: Task
  /** Present when the Topic label row still exists; never required for claims. */
  readonly topic: Topic | undefined
  readonly lease: TaskLease
  /** True when a previously waiting task was promoted to `ready`. */
  readonly resumed?: boolean
}

export interface TaskQueueRecoveredLease {
  readonly lease: TaskLease
  readonly task: Task | undefined
  readonly topic: Topic | undefined
  readonly reason: 'lease_expired' | 'worker_restarted' | 'task_missing' | 'task_not_active'
}

export interface TaskQueueDeps extends TaskServiceDeps {
  readonly leases: LeaseRepository
}

function workspaceIdOf(task: Task): string | undefined {
  const workspaceId = task.workspaceId?.trim()
  return workspaceId === undefined || workspaceId === '' ? undefined : workspaceId
}

/**
 * True when a task writes to its Workspace root scope.
 *
 * Read-only tasks and tasks explicitly scoped to their Agent personal shared
 * folder do not hold the Workspace write lock; they remain serialized by
 * AgentSession and limited by per-Agent concurrency.
 */
export function taskWritesWorkspace(task: Task): boolean {
  if (task.workspaceWriteIntent === 'personal-shared-folder') return false
  return workspaceIdOf(task) !== undefined && task.risk !== 'read-only'
}

function holdsWorkspaceWriteLock(task: Task): boolean {
  return ACTIVE_TASK_STATUSES.has(task.status) && taskWritesWorkspace(task)
}

function compareCandidates(left: Task, right: Task): number {
  return Number(right.status === 'ready') - Number(left.status === 'ready')
    || PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority]
    || left.createdAt - right.createdAt
    || left.seq - right.seq
    || left.id.localeCompare(right.id)
}

function matchesFilters(task: Task, input: TaskQueueClaimInput): boolean {
  if (input.topicId !== undefined && task.topicId !== input.topicId) return false
  if (input.workspaceId !== undefined && workspaceIdOf(task) !== input.workspaceId) return false
  if (input.agentId !== undefined && task.agentId !== input.agentId) return false
  return true
}

/**
 * Global scope-based dispatch queue.
 *
 * Claims are serialized in-process with a global mutex and, when the store
 * supplies a UnitOfWork, re-validated inside one transaction so concurrent
 * workers cannot double-claim or violate Session/Workspace barriers.
 */
export class TaskQueue {
  private readonly defaultLeaseTtlMs: number
  private readonly workspaceWriteLock: boolean
  private readonly taskService: TaskService
  private tail: Promise<void> = Promise.resolve()

  constructor(private readonly deps: TaskQueueDeps, options: TaskQueueOptions = {}) {
    this.defaultLeaseTtlMs = options.defaultLeaseTtlMs ?? 5 * 60_000
    this.workspaceWriteLock = options.workspaceWriteLock ?? true
    if (!Number.isFinite(this.defaultLeaseTtlMs) || this.defaultLeaseTtlMs < 1) {
      throw new TaskServiceError('invalid_request', 'defaultLeaseTtlMs must be positive')
    }
    this.taskService = new TaskService(deps)
  }

  private async atomic<T>(fn: () => Promise<T>): Promise<T> {
    return this.deps.unitOfWork === undefined ? await fn() : await this.deps.unitOfWork.run(fn)
  }

  private async loadTasks(statuses: readonly TaskStatus[]): Promise<readonly Task[]> {
    if (this.deps.tasks.listByStatuses !== undefined) {
      return await this.deps.tasks.listByStatuses(statuses)
    }
    const wanted = new Set(statuses)
    return (await this.deps.tasks.listAll()).filter(task => wanted.has(task.status))
  }

  private runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.tail
    const current = previous.then(operation, operation)
    const settled = current.then(() => undefined, () => undefined)
    this.tail = settled
    void settled.finally(() => {
      if (this.tail === settled) this.tail = Promise.resolve()
    })
    return current
  }

  /**
   * Claim the next runnable task globally.
   *
   * Cancelled/archived/paused Topics never block a claim. Returns `undefined`
   * when no runnable task can currently pass the Session, Workspace and Agent
   * barriers.
   */
  async claimNext(input: TaskQueueClaimInput): Promise<TaskQueueClaimResult | undefined> {
    const ownerId = input.ownerId.trim()
    if (ownerId === '') throw new TaskServiceError('invalid_request', 'ownerId must not be empty')
    const ttlMs = input.leaseTtlMs ?? this.defaultLeaseTtlMs
    if (!Number.isFinite(ttlMs) || ttlMs < 1) {
      throw new TaskServiceError('invalid_request', 'leaseTtlMs must be positive')
    }

    return await this.runExclusive(async () => {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const occupying = await this.loadTasks([...OCCUPYING_TASK_STATUSES])
        const runnable = await this.loadTasks([...RUNNABLE_TASK_STATUSES])
        const activeSessions = new Set(
          occupying.flatMap(task => task.agentSessionId === null ? [] : [task.agentSessionId]),
        )
        const writeLockedWorkspaces = new Set(
          this.workspaceWriteLock
            ? occupying.filter(holdsWorkspaceWriteLock).flatMap(task => {
                const workspaceId = workspaceIdOf(task)
                return workspaceId === undefined ? [] : [workspaceId]
              })
            : [],
        )
        const candidates = runnable
          .filter(task => matchesFilters(task, input))
          .sort(compareCandidates)

        // Probe Agent runtimes and reserve an in-memory slot before opening
        // the write transaction. Only pure DB reads/writes happen inside.
        let selected: { readonly task: Task; readonly agentLimit?: number; readonly resumed: boolean } | undefined
        for (const task of candidates) {
          if (task.agentSessionId !== null && activeSessions.has(task.agentSessionId)) continue
          const workspaceId = workspaceIdOf(task)
          if (this.workspaceWriteLock && workspaceId !== undefined && taskWritesWorkspace(task)
            && writeLockedWorkspaces.has(workspaceId)) continue

          let agentLimit: number | undefined
          if (task.agentId !== undefined && task.agentId.trim() !== '' && input.agentConcurrencyLimit !== undefined) {
            agentLimit = Math.max(1, Math.floor(await input.agentConcurrencyLimit(task.agentId)))
            const activeForAgent = await this.deps.tasks.countActiveByAgent(task.agentId)
            if (activeForAgent >= agentLimit) continue
          }
          const existingLease = await this.deps.leases.findByTaskId(task.id)
          if (existingLease !== undefined && !isLeaseExpired(existingLease, this.deps.clock.now())) continue
          if (input.reserveAgentSlot !== undefined && !(await input.reserveAgentSlot(task))) continue
          selected = { task, ...(agentLimit === undefined ? {} : { agentLimit }), resumed: task.status === 'ready' }
          break
        }

        if (selected === undefined) return undefined

        try {
          const result = await this.atomic(async (): Promise<TaskQueueClaimResult | undefined> => {
            const currentRunnable = (await this.loadTasks([...RUNNABLE_TASK_STATUSES]))
              .find(task => task.id === selected.task.id)
            if (currentRunnable === undefined) return undefined
            const currentOccupying = await this.loadTasks([...OCCUPYING_TASK_STATUSES])
            if (currentRunnable.agentSessionId !== null
              && currentOccupying.some(task => task.agentSessionId === currentRunnable.agentSessionId)) {
              return undefined
            }
            if (this.workspaceWriteLock) {
              const workspaceId = workspaceIdOf(currentRunnable)
              if (workspaceId !== undefined && taskWritesWorkspace(currentRunnable)
                && currentOccupying.some(task => holdsWorkspaceWriteLock(task) && workspaceIdOf(task) === workspaceId)) {
                return undefined
              }
            }
            if (selected.agentLimit !== undefined && currentRunnable.agentId !== undefined && currentRunnable.agentId.trim() !== '') {
              if (await this.deps.tasks.countActiveByAgent(currentRunnable.agentId) >= selected.agentLimit) return undefined
            }
            const existingLease = await this.deps.leases.findByTaskId(currentRunnable.id)
            if (existingLease !== undefined && !isLeaseExpired(existingLease, this.deps.clock.now())) return undefined

            const now = this.deps.clock.now()
            const lease: TaskLease = {
              id: this.deps.ids.next('lease'),
              taskId: currentRunnable.id,
              ...(currentRunnable.topicId === undefined ? {} : { topicId: currentRunnable.topicId }),
              ownerId,
              acquiredAt: now,
              heartbeatAt: now,
              expiresAt: now + ttlMs,
              ttlMs,
            }
            const transitioned = await this.taskService.transitionTask(currentRunnable, 'dispatching', 'claimed')
            await this.deps.leases.save(lease)
            return {
              task: transitioned.task,
              topic: transitioned.task.topicId === undefined ? undefined : await this.deps.topics.get(transitioned.task.topicId),
              lease,
              ...(selected.resumed ? { resumed: true } : {}),
            }
          })
          if (result !== undefined) return result
          await input.releaseAgentSlot?.(selected.task)
        } catch (error) {
          await input.releaseAgentSlot?.(selected.task)
          throw error
        }
      }
      return undefined
    })
  }

  /** Extend a live lease; heartbeats after expiry fail with `lease_expired`. */
  async heartbeat(leaseId: string, ownerId: string, at = this.deps.clock.now()): Promise<TaskLease> {
    return await this.atomic(async () => {
      const lease = await this.deps.leases.get(leaseId)
      if (lease === undefined) throw new TaskServiceError('not_found', `lease not found: ${leaseId}`)
      if (lease.ownerId !== ownerId) {
        throw new TaskServiceError('forbidden', `lease ${leaseId} is owned by another worker`)
      }
      if (isLeaseExpired(lease, at)) {
        throw new TaskServiceError('lease_expired', `lease ${leaseId} has expired`)
      }
      const updated: TaskLease = {
        ...lease,
        heartbeatAt: at,
        expiresAt: at + lease.ttlMs,
      }
      await this.deps.leases.save(updated)
      return updated
    })
  }

  /**
   * Recover expired leases by moving their tasks to `needs_attention`.
   * Deliberately never silently re-dispatches tasks with possible side effects.
   */
  async recoverExpiredLeases(at = this.deps.clock.now()): Promise<readonly TaskQueueRecoveredLease[]> {
    return await this.recoverLeases(await this.deps.leases.listExpired(at), 'lease_expired')
  }

  /**
   * Startup recovery: this process has no in-flight turns yet, so every
   * persisted lease belongs to a previous process incarnation. Recover them
   * immediately instead of waiting for the lease TTL to expire.
   */
  async recoverOrphanedLeases(): Promise<readonly TaskQueueRecoveredLease[]> {
    return await this.recoverLeases(
      await this.deps.leases.listExpired(Number.MAX_SAFE_INTEGER),
      'worker_restarted',
    )
  }

  private async recoverLeases(leases: readonly TaskLease[], reason: 'lease_expired' | 'worker_restarted'): Promise<readonly TaskQueueRecoveredLease[]> {
    return await this.atomic(async () => {
      const recovered: TaskQueueRecoveredLease[] = []
      for (const lease of leases) {
        const currentLease = await this.deps.leases.get(lease.id)
        if (currentLease === undefined) continue
        const task = await this.deps.tasks.get(currentLease.taskId)
        if (task === undefined) {
          await this.deps.leases.delete(currentLease.id)
          recovered.push({ lease: currentLease, task: undefined, topic: undefined, reason: 'task_missing' })
          continue
        }
        if (!ACTIVE_TASK_STATUSES.has(task.status)) {
          await this.deps.leases.delete(currentLease.id)
          recovered.push({
            lease: currentLease,
            task,
            topic: task.topicId === undefined ? undefined : await this.deps.topics.get(task.topicId),
            reason: 'task_not_active',
          })
          continue
        }
        const result = await this.taskService.transitionTask(task, 'needs_attention', reason, {
          error: {
            code: reason,
            message: reason === 'worker_restarted'
              ? `task lease ${currentLease.id} orphaned by a worker restart`
              : `task lease ${currentLease.id} expired`,
            retryable: true,
          },
        })
        await this.deps.leases.delete(currentLease.id)
        recovered.push({
          lease: currentLease,
          task: result.task,
          topic: result.topic ?? (result.task.topicId === undefined
            ? undefined
            : await this.deps.topics.get(result.task.topicId)),
          reason,
        })
      }
      return recovered
    })
  }

  /** Read a lease by id (read-only diagnostic helper). */
  async getLease(leaseId: string): Promise<TaskLease | undefined> {
    return this.deps.leases.get(leaseId)
  }

  /** Release a lease after the owner has finished. */
  async releaseLease(leaseId: string, ownerId: string): Promise<void> {
    return await this.atomic(async () => {
      const lease = await this.deps.leases.get(leaseId)
      if (lease === undefined) return
      if (lease.ownerId !== ownerId) {
        throw new TaskServiceError('forbidden', `lease ${leaseId} is owned by another worker`)
      }
      await this.deps.leases.delete(leaseId)
    })
  }
}
