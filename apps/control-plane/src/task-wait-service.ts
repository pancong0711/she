/** Durable task waiting registry and control-path wake-up helpers. */

import type {
  Clock,
  EventStore,
  IdGenerator,
  Task,
  TaskRepository,
  TaskStatus,
  TaskWait,
  TaskWaitKind,
  TaskWaitRepository,
  TaskWaitStatus,
} from '@she/core'
import { isTaskWaitingStatus, TASK_TERMINAL_STATUSES } from '@she/core'
import type { TaskService } from '@she/control'

export interface TaskWaitServiceDeps {
  readonly waits: TaskWaitRepository
  readonly tasks: TaskRepository
  readonly commands: TaskService
  readonly events: EventStore
  readonly ids: IdGenerator
  readonly clock: Clock
  /** Soft cap on concurrent active waits per Agent. Defaults to 50. */
  readonly maxWaitingPerAgent?: number
  /** Default reply wait timeout. Defaults to 5 minutes. */
  readonly defaultReplyTimeoutMs?: number
  /** Called after a task enters waiting_*; host releases its Agent execution slot. */
  readonly onEnterWaiting?: (task: Task, wait: TaskWait) => Promise<void> | void
  /** Called after a waiting task resumes; host may reacquire a best-effort slot. */
  readonly onLeaveWaiting?: (task: Task, wait: TaskWait) => Promise<void> | void
  /** Called once when a durable wait settles as expired (deadline timeout). */
  readonly onWaitExpired?: (wait: TaskWait) => void
}

export interface BeginTaskWaitInput {
  readonly taskId: string
  readonly kind: TaskWaitKind
  readonly refId: string
  readonly threadId?: string
  readonly reason?: string
  readonly deadlineAt?: number
  readonly sessionOccupied?: boolean
  /** When false, persist the wait but keep the task status unchanged. */
  readonly transitionTask?: boolean
}

export interface ResolveTaskWaitInput {
  readonly status: 'resolved' | 'expired' | 'cancelled'
  readonly reason?: string
  readonly resumeText?: string
  /** Status to move the owning task to when it is currently waiting. */
  readonly resumeTaskTo?: TaskStatus
  /** Error recorded when an expired wait moves the task to needs_attention. */
  readonly error?: { readonly code: string; readonly message: string; readonly retryable: boolean }
}

function waitingStatusForKind(kind: TaskWaitKind): TaskStatus {
  switch (kind) {
    case 'approval': return 'waiting_approval'
    case 'reply': return 'waiting_reply'
    case 'resource': return 'waiting_resource'
    case 'job': return 'waiting_job'
  }
}

function waitEventType(status: TaskWaitStatus): 'task.waiting' | 'task.wait_resolved' | 'task.wait_expired' {
  if (status === 'active') return 'task.waiting'
  if (status === 'expired') return 'task.wait_expired'
  return 'task.wait_resolved'
}

/**
 * Owns durable wait registrations. The order is deliberate: persist the wait
 * first, then move the Task to waiting_* and release execution resources. This
 * prevents a fast control event from arriving before the waiter exists.
 */
const CHILD_TASK_WAIT_REF_PREFIX = 'team-wait:'
const CHILD_TASK_WAIT_POLL_MS = 200

/** Compact resume prompt for both reply waits and delegated child task.report wakes. */
function waitResumeText(input: {
  readonly replyFrom: string
  readonly body: string
  readonly childTaskId?: string
  readonly taskReportMessageId?: string
  readonly childTaskReport?: boolean
}): string {
  return [
    '[SHE wait resolved]',
    `replyFrom: ${input.replyFrom}`,
    ...(input.childTaskId === undefined ? [] : [`childTaskId: ${input.childTaskId}`]),
    ...(input.taskReportMessageId === undefined ? [] : [`taskReportMessageId: ${input.taskReportMessageId}`]),
    input.childTaskReport === true
      ? 'Delegated child finished (automatic task.report). Continue the task; do not repeat it with team_send_message.'
      : 'Continue the task using this reply; do not repeat it with team_send_message.',
    '',
    input.body.trim(),
  ].join('\n')
}

export class TaskWaitService {
  private readonly maxWaitingPerAgent: number
  private readonly defaultReplyTimeoutMs: number
  private readonly waitResolutionListeners = new Map<string, Set<(wait: TaskWait) => void>>()

  constructor(private readonly deps: TaskWaitServiceDeps) {
    const max = deps.maxWaitingPerAgent ?? 50
    this.maxWaitingPerAgent = Number.isInteger(max) && max > 0 ? max : 50
    const timeout = deps.defaultReplyTimeoutMs ?? 5 * 60_000
    this.defaultReplyTimeoutMs = Number.isFinite(timeout) && timeout > 0 ? timeout : 5 * 60_000
  }

  /** Persist a wait, optionally move the task to waiting_*, then release the slot. */
  async begin(input: BeginTaskWaitInput): Promise<TaskWait> {
    const task = await this.deps.tasks.get(input.taskId)
    if (task === undefined) throw new Error(`task not found: ${input.taskId}`)
    if (TASK_TERMINAL_STATUSES.has(task.status)) throw new Error(`cannot wait on terminal task ${task.id} (${task.status})`)

    // A task can only wait on one reply at a time; approval/resource/job waits
    // are idempotent by their external reference.
    const existing = input.kind === 'reply'
      ? (await this.deps.waits.list({ taskId: task.id, kind: 'reply', status: 'active', limit: 1 }))[0]
      : await this.deps.waits.findActiveByRef(input.kind, input.refId)
    if (existing !== undefined) return existing

    const activeCount = await this.deps.waits.countActive(task.agentId)
    if (activeCount >= this.maxWaitingPerAgent) {
      throw new Error(`agent_waiting_limit_exceeded: agent ${task.agentId} has ${String(activeCount)} active waits (limit ${String(this.maxWaitingPerAgent)})`)
    }

    const now = this.deps.clock.now()
    const deadlineAt = input.deadlineAt
      ?? (input.kind === 'reply' ? now + this.defaultReplyTimeoutMs : undefined)
    const wait: TaskWait = {
      id: this.deps.ids.next('task-wait'),
      taskId: task.id,
      agentId: task.agentId ?? '',
      agentSessionId: task.agentSessionId,
      kind: input.kind,
      refId: input.refId,
      ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      sessionOccupied: input.sessionOccupied ?? true,
      status: 'active',
      createdAt: now,
      ...(deadlineAt === undefined ? {} : { deadlineAt }),
      updatedAt: now,
    }
    await this.deps.waits.save(wait)

    if (input.transitionTask !== false) {
      const target = waitingStatusForKind(input.kind)
      if (task.status !== target && task.status === 'running') {
        await this.deps.commands.transitionTask(task, target, `waiting_${input.kind}`)
      }
      await this.deps.onEnterWaiting?.(task, wait)
    }
    await this.appendWaitEvent(wait, 'task.waiting', undefined, input.reason)
    return wait
  }

  /** Register a reply wait while the current active prompt is still finishing. */
  async beginReply(input: {
    readonly taskId: string
    readonly messageId: string
    readonly threadId?: string
    readonly deadlineAt?: number
    readonly reason?: string
  }): Promise<TaskWait | undefined> {
    const task = await this.deps.tasks.get(input.taskId)
    if (task === undefined || TASK_TERMINAL_STATUSES.has(task.status)) return undefined
    if (task.agentId === undefined || task.agentId === '') return undefined
    return await this.begin({
      taskId: task.id,
      kind: 'reply',
      refId: input.messageId,
      ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      ...(input.deadlineAt === undefined ? {} : { deadlineAt: input.deadlineAt }),
      sessionOccupied: true,
      // The prompt is still active; TaskRunner enters waiting_reply at turn end.
      transitionTask: false,
    })
  }

  /**
   * Register a durable wait for a Team Coordinator that ended its turn while
   * delegated child tasks are still active. The parent is moved to
   * waiting_reply by TaskRunner after registration; the child task.report
   * resolves this wait and promotes the parent back to ready.
   */
  async beginDelegatedChildrenWait(input: {
    readonly taskId: string
    readonly childTaskIds: readonly string[]
    readonly deadlineAt?: number
  }): Promise<TaskWait | undefined> {
    const task = await this.deps.tasks.get(input.taskId)
    if (task === undefined || TASK_TERMINAL_STATUSES.has(task.status)) return undefined
    return await this.begin({
      taskId: task.id,
      kind: 'reply',
      refId: `delegated-children:${task.id}`,
      reason: `delegated_children_active:${String(input.childTaskIds.length)}`,
      ...(input.deadlineAt === undefined ? {} : { deadlineAt: input.deadlineAt }),
      sessionOccupied: true,
      // TaskRunner moves the task to waiting_reply at the completed turn edge.
      transitionTask: false,
    })
  }

  async beginApproval(input: {
    readonly taskId: string
    readonly approvalId: string
    readonly deadlineAt?: number
    readonly reason?: string
  }): Promise<TaskWait> {
    return await this.begin({
      taskId: input.taskId,
      kind: 'approval',
      refId: input.approvalId,
      ...(input.deadlineAt === undefined ? {} : { deadlineAt: input.deadlineAt }),
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      sessionOccupied: true,
      transitionTask: true,
    })
  }

  /** Resolve an approval wait from the control path, then let the prompt resume. */
  async resolveApproval(approvalId: string, status: 'resolved' | 'expired' | 'cancelled'): Promise<TaskWait | undefined> {
    const wait = await this.deps.waits.findActiveByRef('approval', approvalId)
    if (wait === undefined) return undefined
    // The ACP permission request lives inside the active prompt; when the
    // decision reaches the runtime, that same turn resumes. Expiry/cancel also
    // replies to the runtime, so the task returns to running and settles based
    // on the agent outcome rather than hanging in waiting_approval.
    return await this.settle(wait, {
      status,
      reason: status === 'resolved' ? 'approval_resolved' : `approval_${status}`,
      resumeTaskTo: 'running',
    })
  }

  /** Resolve a reply wait and mark the task ready for the worker to resume. */
  async resolveReply(input: {
    readonly parentMessageId: string
    readonly threadId?: string
    readonly responseText: string
    readonly senderAgentId?: string
  }): Promise<TaskWait | undefined> {
    const wait = (await this.deps.waits.findActiveByRef('reply', input.parentMessageId))
      ?? (input.threadId === undefined
        ? undefined
        : (await this.deps.waits.list({ kind: 'reply', status: 'active', limit: 50 }))
          .find(item => item.threadId === input.threadId))
    if (wait === undefined) return undefined
    const task = await this.deps.tasks.get(wait.taskId)
    const resumeText = waitResumeText({
      replyFrom: input.senderAgentId ?? 'unknown',
      body: input.responseText,
    })
    const taskStatus = task?.status
    const resumeTaskTo: TaskStatus | undefined = taskStatus === 'waiting_reply'
      ? 'ready'
      : taskStatus === 'running'
        // The original prompt is still active. Do not enqueue a second turn;
        // the queued coordination response itself will wake the mailbox.
        ? undefined
        : undefined
    return await this.settle(wait, {
      status: 'resolved',
      reason: 'reply_received',
      resumeText,
      ...(resumeTaskTo === undefined ? {} : { resumeTaskTo }),
    })
  }

  /**
   * Resolve an active reply wait when a child task finishes and its automatic
   * task.report arrives. `task.report` has no reply message id, so the child's
   * parentTaskId is the correlation key back to the waiting Coordinator task.
   * Only waiting_reply is promoted; if the parent turn is still running its
   * wait remains active and the mailbox delivery path will retry later.
   */
  async resolveReplyForTaskReport(input: {
    readonly childTaskId: string
    readonly summary: string
    readonly senderAgentId?: string
    readonly messageId?: string
  }): Promise<TaskWait | undefined> {
    const child = await this.deps.tasks.get(input.childTaskId)
    if (child?.parentTaskId === undefined) return undefined
    const parent = await this.deps.tasks.get(child.parentTaskId)
    if (parent?.status !== 'waiting_reply') return undefined
    const wait = (await this.deps.waits.list({
      taskId: parent.id,
      kind: 'reply',
      status: 'active',
      limit: 1,
    }))[0]
    if (wait === undefined) return undefined
    const resumeText = waitResumeText({
      replyFrom: input.senderAgentId ?? 'worker',
      body: input.summary,
      childTaskId: child.id,
      ...(input.messageId === undefined ? {} : { taskReportMessageId: input.messageId }),
      childTaskReport: true,
    })
    return await this.settle(wait, {
      status: 'resolved',
      reason: 'task_report_received',
      resumeText,
      resumeTaskTo: 'ready',
    })
  }

  /** Notify in-process blocking waiters after a durable wait settles. */
  private notifyResolution(wait: TaskWait): void {
    const listeners = this.waitResolutionListeners.get(wait.id)
    if (listeners === undefined) return
    this.waitResolutionListeners.delete(wait.id)
    for (const listener of [...listeners]) listener(wait)
  }

  /** Resolve a child-task wait when its task reaches a terminal status. */
  async resolveChildWait(childTaskId: string, childStatus?: TaskStatus): Promise<TaskWait | undefined> {
    const wait = await this.deps.waits.findActiveByRef('job', `${CHILD_TASK_WAIT_REF_PREFIX}${childTaskId}`)
    if (wait === undefined) return undefined
    return await this.settle(wait, {
      status: 'resolved',
      reason: childStatus === undefined ? 'child_task_terminal' : `child_task_${childStatus}`,
    })
  }

  /**
   * Block the calling host tool turn until a delegated child task reaches a
   * terminal state, the wait is cancelled (for example parent task cancel),
   * or the bounded deadline expires. A DurableWait row is persisted for
   * observability/cancellation while an event-driven listener plus a small
   * task-state fallback replaces Agent-side sleep/read_result polling.
   */
  async waitForChildTask(input: {
    readonly childTaskId: string
    readonly parentTaskId: string
    readonly timeoutMs?: number
    readonly signal?: AbortSignal
  }): Promise<{ readonly wait?: TaskWait; readonly task: Task; readonly timedOut: boolean }> {
    const child = await this.deps.tasks.get(input.childTaskId)
    if (child === undefined) throw new Error(`task not found: ${input.childTaskId}`)
    if (TASK_TERMINAL_STATUSES.has(child.status)) {
      return { task: child, timedOut: false }
    }
    const parent = await this.deps.tasks.get(input.parentTaskId)
    if (parent === undefined) throw new Error(`parent task not found: ${input.parentTaskId}`)
    if (TASK_TERMINAL_STATUSES.has(parent.status)) {
      throw new Error(`cannot wait from terminal parent task ${parent.id} (${parent.status})`)
    }
    const requested = input.timeoutMs ?? 120_000
    const timeoutMs = Number.isFinite(requested)
      ? Math.max(100, Math.min(600_000, Math.floor(requested)))
      : 120_000
    const deadlineAt = this.deps.clock.now() + timeoutMs
    const wait = await this.begin({
      taskId: parent.id,
      kind: 'job',
      refId: `${CHILD_TASK_WAIT_REF_PREFIX}${child.id}`,
      deadlineAt,
      reason: 'waiting_for_child_task',
      sessionOccupied: false,
      // The parent prompt is still active inside the blocking tool call.
      transitionTask: false,
    })

    let stopped = false
    let pollTimer: NodeJS.Timeout | undefined
    const schedulePoll = (): void => {
      pollTimer = setTimeout(() => {
        void (async () => {
          if (stopped) return
          const latest = await this.deps.tasks.get(child.id).catch(() => undefined)
          if (latest !== undefined && TASK_TERMINAL_STATUSES.has(latest.status)) {
            await this.resolveChildWait(child.id, latest.status).catch(() => undefined)
            return
          }
          if (!stopped) schedulePoll()
        })()
      }, CHILD_TASK_WAIT_POLL_MS)
      pollTimer.unref?.()
    }
    schedulePoll()
    try {
      const resolved = await this.awaitResolution(wait.id, input.signal)
      stopped = true
      if (pollTimer !== undefined) clearTimeout(pollTimer)
      const latest = await this.deps.tasks.get(child.id) ?? child
      return {
        wait: resolved ?? wait,
        task: latest,
        timedOut: resolved?.status === 'expired',
      }
    } finally {
      stopped = true
      if (pollTimer !== undefined) clearTimeout(pollTimer)
    }
  }

  /** Await an already-persisted wait's settlement (event-driven, bounded). */
  async awaitResolution(waitId: string, signal?: AbortSignal): Promise<TaskWait | undefined> {
    const current = await this.deps.waits.get(waitId)
    if (current === undefined || current.status !== 'active') return current
    if (signal?.aborted === true) {
      await this.settle(current, { status: 'cancelled', reason: 'wait_aborted' })
      return await this.deps.waits.get(waitId)
    }
    return await new Promise<TaskWait | undefined>(resolve => {
      let finished = false
      let timer: NodeJS.Timeout | undefined
      const finish = (wait: TaskWait | undefined): void => {
        if (finished) return
        finished = true
        if (timer !== undefined) clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        this.waitResolutionListeners.get(waitId)?.delete(onSettled)
        resolve(wait)
      }
      const onSettled = (wait: TaskWait): void => finish(wait)
      const onAbort = (): void => {
        void this.settle(current, { status: 'cancelled', reason: 'wait_aborted' })
          .then(wait => finish(wait))
          .catch(() => finish(undefined))
      }
      const listeners = this.waitResolutionListeners.get(waitId) ?? new Set<(wait: TaskWait) => void>()
      listeners.add(onSettled)
      this.waitResolutionListeners.set(waitId, listeners)
      if (current.deadlineAt !== undefined) {
        timer = setTimeout(() => {
          void this.settle(current, { status: 'expired', reason: 'wait_timeout' })
            .then(wait => finish(wait))
            .catch(() => finish(undefined))
        }, Math.max(1, current.deadlineAt - this.deps.clock.now()))
        timer.unref?.()
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      // Close the race between the first read and listener registration.
      void this.deps.waits.get(waitId).then(latest => {
        if (latest?.status !== 'active') finish(latest)
      })
    })
  }

  /** Return the latest reply resume prompt for a task promoted to ready. */
  async resumePromptForTask(taskId: string): Promise<string | undefined> {
    const waits = await this.deps.waits.list({ taskId, kind: 'reply', status: 'resolved', limit: 20 })
    return [...waits].reverse().find(wait => wait.resumeText !== undefined && wait.resumeText.trim() !== '')?.resumeText
  }

  /** True only when a reply would actually resume a task currently waiting_reply. */
  async hasActiveReplyWait(input: {
    readonly parentMessageId: string
    readonly threadId?: string
  }): Promise<boolean> {
    const wait = (await this.deps.waits.findActiveByRef('reply', input.parentMessageId))
      ?? (input.threadId === undefined
        ? undefined
        : (await this.deps.waits.list({ kind: 'reply', status: 'active', limit: 50 }))
          .find(item => item.threadId === input.threadId))
    if (wait === undefined) return false
    const task = await this.deps.tasks.get(wait.taskId)
    return task?.status === 'waiting_reply'
  }

  /**
   * True while a durable wait reserves this AgentSession. Mailbox delivery
   * must not start a second prompt on the same session; the wait's control
   * event will resume the task instead.
   */
  async isSessionOccupied(sessionId: string): Promise<boolean> {
    const waits = await this.deps.waits.list({ agentSessionId: sessionId, status: 'active', limit: 20 })
    for (const wait of waits) {
      if (!wait.sessionOccupied) continue
      const task = await this.deps.tasks.get(wait.taskId)
      if (task === undefined || TASK_TERMINAL_STATUSES.has(task.status)) continue
      if (task.status === 'running' || isTaskWaitingStatus(task.status) || task.status === 'ready') return true
    }
    return false
  }

  /** Active wait for a task (used by TaskRunner at turn settlement). */
  async activeForTask(taskId: string): Promise<TaskWait | undefined> {
    return (await this.deps.waits.list({ taskId, status: 'active', limit: 10 }))[0]
  }

  async list(query: Parameters<TaskWaitRepository['list']>[0]): Promise<readonly TaskWait[]> {
    return await this.deps.waits.list(query)
  }

  /** Cancel all active waits for a task (task cancellation path). */
  async cancelForTask(taskId: string, reason = 'task cancelled'): Promise<readonly TaskWait[]> {
    const active = await this.deps.waits.list({ taskId, status: 'active', limit: 100 })
    const cancelled: TaskWait[] = []
    for (const wait of active) {
      const settled = await this.settle(wait, { status: 'cancelled', reason })
      if (settled !== undefined) cancelled.push(settled)
    }
    return cancelled
  }

  /**
   * Expire overdue non-approval waits. Approval TTL is owned by the Approval
   * Kernel/ApprovalExpiryWorker and already replies to the runtime.
   */
  async expireDue(now = this.deps.clock.now()): Promise<readonly TaskWait[]> {
    const active = await this.deps.waits.list({ status: 'active', limit: 500 })
    const expired: TaskWait[] = []
    for (const wait of active) {
      if (wait.kind === 'approval') continue
      if (wait.deadlineAt === undefined || wait.deadlineAt > now) continue
      const task = await this.deps.tasks.get(wait.taskId)
      const stillWaiting = task !== undefined && isTaskWaitingStatus(task.status)
      const settled = await this.settle(wait, {
        status: 'expired',
        reason: 'wait_timeout',
        ...(stillWaiting
          ? {
              resumeTaskTo: 'needs_attention' as const,
              error: {
                code: 'wait_timeout',
                message: `waiting ${wait.kind} timed out (ref ${wait.refId})`,
                retryable: true,
              },
            }
          : {}),
      })
      if (settled !== undefined) expired.push(settled)
    }
    return expired
  }

  private async settle(wait: TaskWait, input: ResolveTaskWaitInput): Promise<TaskWait | undefined> {
    const current = await this.deps.waits.get(wait.id)
    if (current === undefined || current.status !== 'active') return undefined
    const now = this.deps.clock.now()
    const settled: TaskWait = {
      ...current,
      status: input.status,
      ...(input.resumeText === undefined ? {} : { resumeText: input.resumeText }),
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      resolvedAt: now,
      updatedAt: now,
    }
    await this.deps.waits.save(settled)
    if (input.status === 'expired') {
      try { this.deps.onWaitExpired?.(settled) } catch { /* metrics must not fail settlement */ }
    }

    let task = await this.deps.tasks.get(settled.taskId)
    const canResume = task !== undefined
      && input.resumeTaskTo !== undefined
      && isTaskWaitingStatus(task.status)
    if (canResume && task !== undefined && input.resumeTaskTo !== undefined) {
      try {
        const moved = await this.deps.commands.transitionTask(task, input.resumeTaskTo, input.reason ?? `wait_${input.status}`, {
          ...(input.error === undefined ? {} : { error: input.error }),
        })
        task = moved.task
        // Only a resumed active prompt needs a best-effort Agent execution
        // slot back; `ready` is scheduled normally and `needs_attention` is
        // terminal.
        if (input.resumeTaskTo === 'running') await this.deps.onLeaveWaiting?.(task, settled)
      } catch {
        // Status may have been cancelled/transitioned concurrently; the
        // durable wait is still settled and visible in audit.
      }
    }
    await this.appendWaitEvent(settled, waitEventType(settled.status), now - settled.createdAt, input.reason)
    this.notifyResolution(settled)
    return settled
  }

  private async appendWaitEvent(
    wait: TaskWait,
    type: 'task.waiting' | 'task.wait_resolved' | 'task.wait_expired',
    durationMs: number | undefined,
    reason?: string,
  ): Promise<void> {
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'task',
      aggregateId: wait.taskId,
      type,
      occurredAt: this.deps.clock.now(),
      payload: {
        waitId: wait.id,
        taskId: wait.taskId,
        agentId: wait.agentId,
        ...(wait.agentSessionId === null ? {} : { agentSessionId: wait.agentSessionId }),
        kind: wait.kind,
        refId: wait.refId,
        ...(wait.threadId === undefined ? {} : { threadId: wait.threadId }),
        status: wait.status,
        sessionOccupied: wait.sessionOccupied,
        ...(wait.deadlineAt === undefined ? {} : { deadlineAt: wait.deadlineAt }),
        ...(durationMs === undefined ? {} : { durationMs }),
        ...(reason === undefined && wait.reason === undefined ? {} : { reason: reason ?? wait.reason }),
      },
    }])
  }
}

