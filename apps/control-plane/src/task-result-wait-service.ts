/**
 * Bounded wait for one Task's terminal result plus final-turn reply extraction.
 *
 * Headless channel adapters (for example `dws --channel custom --agent-cmd`)
 * submit a normal gateway message and then need the assistant reply as plain
 * text for stdout. The normal `/v1/events` stream is push-oriented and may
 * replay a long task history; this service offers a bounded, scoped lookup of
 * the latest terminal outcome instead.
 */

import type { Clock, EventStore, SheDomainEvent, StoredEvent, Task, TaskRepository } from '@she/core'
import { TASK_TERMINAL_STATUSES } from '@she/core'
import { TopicManagementError } from '@she/control'
import type { TaskWaitResultView } from '@she/protocol'
import { topicTaskView } from './topic-query-service.js'

/** Hard cap for the reply text returned to a channel adapter. */
export const TASK_REPLY_TEXT_MAX_CHARS = 32_000

/** Bound on task events inspected when reconstructing the latest reply. */
const TASK_REPLY_EVENT_LIMIT = 10_000

const DEFAULT_WAIT_TIMEOUT_MS = 30_000
const MAX_WAIT_TIMEOUT_MS = 120_000
const DEFAULT_POLL_MS = 250

export interface TaskReplyText {
  readonly text: string
  readonly truncated: boolean
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

/**
 * Reconstruct the assistant-visible reply of the task's final agent turn from
 * persisted `task.agent_event` text deltas. The last `task.user_message` event
 * is the turn boundary: a task resumed after a durable wait executes another
 * turn in the same task, and earlier turns must not leak into the chat reply.
 */
export function extractLatestTaskReplyText(events: readonly StoredEvent<SheDomainEvent>[]): TaskReplyText | undefined {
  let start = 0
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index]?.event.type === 'task.user_message') {
      start = index + 1
      break
    }
  }
  let text = ''
  for (let index = start; index < events.length; index += 1) {
    const event = events[index]?.event
    if (event?.type !== 'task.agent_event') continue
    const payload = recordOf(event.payload)
    const agentEvent = recordOf(payload.event)
    if (agentEvent.kind !== 'text-delta' || typeof agentEvent.text !== 'string') continue
    text += agentEvent.text
  }
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  const characters = Array.from(trimmed)
  if (characters.length <= TASK_REPLY_TEXT_MAX_CHARS) return { text: trimmed, truncated: false }
  return {
    text: characters.slice(0, TASK_REPLY_TEXT_MAX_CHARS).join(''),
    truncated: true,
  }
}

export class TaskResultWaitAbortedError extends Error {
  constructor() {
    super('task result wait aborted')
    this.name = 'TaskResultWaitAbortedError'
  }
}

export interface TaskResultWaitDeps {
  readonly tasks: TaskRepository
  readonly events: EventStore
  readonly clock: Clock
  readonly defaultTimeoutMs?: number
  readonly maxTimeoutMs?: number
  readonly pollMs?: number
  /** Test seam; defaults to an abortable timer. */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

export interface TaskResultWaitOptions {
  /** How long this HTTP call may block before returning `timedOut:true`. */
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : fallback
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new TaskResultWaitAbortedError())
      return
    }
    let settled = false
    const cleanup = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      if (error === undefined) resolve()
      else reject(error)
    }
    const onAbort = (): void => finish(new TaskResultWaitAbortedError())
    const timer = setTimeout(() => finish(), Math.max(1, ms))
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export class TaskTerminalResultService {
  private readonly defaultTimeoutMs: number
  private readonly maxTimeoutMs: number
  private readonly pollMs: number
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>

  constructor(private readonly deps: TaskResultWaitDeps) {
    this.defaultTimeoutMs = positiveInteger(deps.defaultTimeoutMs, DEFAULT_WAIT_TIMEOUT_MS)
    this.maxTimeoutMs = Math.max(this.defaultTimeoutMs, positiveInteger(deps.maxTimeoutMs, MAX_WAIT_TIMEOUT_MS))
    this.pollMs = Math.max(1, positiveInteger(deps.pollMs, DEFAULT_POLL_MS))
    this.sleep = deps.sleep ?? abortableSleep
  }

  /**
   * Wait up to the bounded timeout for `taskId` to reach a terminal status and
   * return the latest assistant reply when one was persisted.
   */
  async wait(taskId: string, options: TaskResultWaitOptions = {}): Promise<TaskWaitResultView> {
    const requestedTimeout = options.timeoutMs !== undefined && Number.isFinite(options.timeoutMs)
      ? Math.trunc(options.timeoutMs)
      : this.defaultTimeoutMs
    const timeoutMs = Math.max(1, Math.min(this.maxTimeoutMs, requestedTimeout))
    const deadline = this.deps.clock.now() + timeoutMs
    for (;;) {
      if (options.signal?.aborted === true) throw new TaskResultWaitAbortedError()
      const task = await this.deps.tasks.get(taskId)
      if (task === undefined) throw new TopicManagementError('not_found', `task not found: ${taskId}`)
      if (TASK_TERMINAL_STATUSES.has(task.status)) return await this.terminalResult(task)
      const remaining = deadline - this.deps.clock.now()
      if (remaining <= 0) {
        return {
          task: topicTaskView(task),
          terminal: false,
          timedOut: true,
        }
      }
      await this.sleep(Math.min(this.pollMs, remaining), options.signal)
    }
  }

  private async terminalResult(task: Task): Promise<TaskWaitResultView> {
    const events = await this.loadTaskEvents(task.id)
    const reply = extractLatestTaskReplyText(events)
    return {
      task: topicTaskView(task),
      terminal: true,
      timedOut: false,
      ...(reply === undefined ? {} : { replyText: reply.text, replyTruncated: reply.truncated }),
    }
  }

  private async loadTaskEvents(taskId: string): Promise<readonly StoredEvent<SheDomainEvent>[]> {
    const store = this.deps.events
    if (store.listLatestByAggregate !== undefined) {
      return await store.listLatestByAggregate('task', taskId, TASK_REPLY_EVENT_LIMIT)
    }
    return await store.listByAggregate('task', taskId, TASK_REPLY_EVENT_LIMIT)
  }
}
