/** On-demand communication/token metrics over the durable logs. */

import type {
  Clock,
  CommunicationMessage,
  CommunicationRepository,
  EventStore,
  StoredEvent,
  TaskWaitKind,
  TaskWaitRepository,
} from '@she/core'
import type {
  CommunicationAgentMetricsView,
  CommunicationDeliveryStatusView,
  CommunicationMetricsView,
  CommunicationTaskMetricsView,
  CommunicationThreadMetricsView,
  CommunicationWaitMetricsView,
} from '@she/protocol'

export interface CommunicationMetricsServiceDeps {
  readonly communications: CommunicationRepository
  readonly events: EventStore
  readonly clock: Clock
  readonly deliveryStatus?: () => CommunicationDeliveryStatusView
  readonly taskWaits?: Pick<TaskWaitRepository, 'list'>
  readonly modelProxySummary?: () => Promise<{
    readonly capabilities: number
    readonly requests: number
    readonly totalTokens: number
    readonly estimatedCostUsd: number
  } | undefined> | {
    readonly capabilities: number
    readonly requests: number
    readonly totalTokens: number
    readonly estimatedCostUsd: number
  } | undefined
}

function payloadBytes(message: CommunicationMessage): number {
  if (message.payload.type === 'text') return Buffer.byteLength(message.payload.text, 'utf8')
  if (message.payload.type === 'task-report') return Buffer.byteLength(message.payload.summary, 'utf8')
  return Buffer.byteLength(JSON.stringify(message.payload.json), 'utf8')
}

function isTaskReport(message: CommunicationMessage): boolean {
  return message.kind === 'task.report'
}

interface TaskAccumulator {
  messages: number
  reports: number
  bytes: number
  lastActivityAt: number
}

interface ThreadAccumulator {
  messages: number
  bytes: number
  agents: Set<string>
  lastMessageAt: number
}

interface AgentAccumulator {
  sent: number
  received: number
  bytes: number
  lastActivityAt: number
}

function usageTokens(events: readonly StoredEvent[]): { inputTokens: number; outputTokens: number; totalTokens: number } {
  let inputTokens = 0
  let outputTokens = 0
  let totalTokens = 0
  for (const stored of events) {
    if (stored.event.type !== 'task.agent_event') continue
    const payload = stored.event.payload as {
      readonly event?: {
        readonly kind?: string
        readonly inputTokens?: number
        readonly outputTokens?: number
        readonly totalTokens?: number
      }
    }
    if (payload.event?.kind !== 'usage') continue
    const input = Number.isSafeInteger(payload.event.inputTokens) && (payload.event.inputTokens ?? 0) > 0 ? payload.event.inputTokens! : 0
    const output = Number.isSafeInteger(payload.event.outputTokens) && (payload.event.outputTokens ?? 0) > 0 ? payload.event.outputTokens! : 0
    const total = Number.isSafeInteger(payload.event.totalTokens) && (payload.event.totalTokens ?? 0) > 0
      ? payload.event.totalTokens!
      : input + output
    inputTokens += input
    outputTokens += output
    totalTokens += total
  }
  return { inputTokens, outputTokens, totalTokens }
}

interface WaitAccumulator {
  active: number
  resolved: number
  expired: number
  cancelled: number
  durations: number[]
}

function emptyWaitAccumulator(): WaitAccumulator {
  return { active: 0, resolved: 0, expired: 0, cancelled: 0, durations: [] }
}

function average(values: readonly number[]): number {
  return values.length === 0 ? 0 : Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)
}

async function waitMetrics(waits: Pick<TaskWaitRepository, 'list'> | undefined): Promise<CommunicationWaitMetricsView | undefined> {
  if (waits === undefined) return undefined
  const rows = await waits.list({ limit: 5_000 })
  const kinds: TaskWaitKind[] = ['reply', 'approval', 'resource', 'job']
  const byKind = Object.fromEntries(kinds.map(kind => [kind, emptyWaitAccumulator()])) as Record<TaskWaitKind, WaitAccumulator>
  for (const wait of rows) {
    const item = byKind[wait.kind]
    item[wait.status] += 1
    if (wait.status !== 'active' && wait.resolvedAt !== undefined) {
      item.durations.push(Math.max(0, wait.resolvedAt - wait.createdAt))
    }
  }
  const total = emptyWaitAccumulator()
  for (const item of Object.values(byKind)) {
    total.active += item.active
    total.resolved += item.resolved
    total.expired += item.expired
    total.cancelled += item.cancelled
    total.durations.push(...item.durations)
  }
  return {
    active: total.active,
    resolved: total.resolved,
    expired: total.expired,
    cancelled: total.cancelled,
    averageWaitMs: average(total.durations),
    byKind: Object.fromEntries(kinds.map(kind => {
      const item = byKind[kind]
      return [kind, {
        active: item.active,
        resolved: item.resolved,
        expired: item.expired,
        cancelled: item.cancelled,
        averageWaitMs: average(item.durations),
      }]
    })) as CommunicationWaitMetricsView['byKind'],
  }
}

export class CommunicationMetricsService {
  constructor(private readonly deps: CommunicationMetricsServiceDeps) {}

  async snapshot(query: { readonly limit?: number } = {}): Promise<CommunicationMetricsView> {
    const limit = Math.max(1, Math.min(50, Math.trunc(query.limit ?? 10)))
    const messages = await this.deps.communications.list({ limit: 5_000 })
    const tasks = new Map<string, TaskAccumulator>()
    const threads = new Map<string, ThreadAccumulator>()
    const agents = new Map<string, AgentAccumulator>()
    let bytes = 0
    let taskReports = 0

    for (const message of messages) {
      const size = payloadBytes(message)
      bytes += size
      if (isTaskReport(message)) taskReports += 1
      if (message.sender.agentId !== undefined) {
        const current = agents.get(message.sender.agentId) ?? { sent: 0, received: 0, bytes: 0, lastActivityAt: 0 }
        current.sent += 1
        current.bytes += size
        current.lastActivityAt = Math.max(current.lastActivityAt, message.createdAt)
        agents.set(message.sender.agentId, current)
      }
      if (message.recipient.agentId !== undefined) {
        const current = agents.get(message.recipient.agentId) ?? { sent: 0, received: 0, bytes: 0, lastActivityAt: 0 }
        current.received += 1
        current.bytes += size
        current.lastActivityAt = Math.max(current.lastActivityAt, message.createdAt)
        agents.set(message.recipient.agentId, current)
      }
      const taskId = message.correlation.taskId
      if (taskId !== undefined) {
        const current = tasks.get(taskId) ?? { messages: 0, reports: 0, bytes: 0, lastActivityAt: 0 }
        current.messages += 1
        if (isTaskReport(message)) current.reports += 1
        current.bytes += size
        current.lastActivityAt = Math.max(current.lastActivityAt, message.createdAt)
        tasks.set(taskId, current)
      }
      const threadId = message.correlation.threadId
      if (threadId !== undefined) {
        const current = threads.get(threadId) ?? { messages: 0, bytes: 0, agents: new Set<string>(), lastMessageAt: 0 }
        current.messages += 1
        current.bytes += size
        if (message.sender.agentId !== undefined) current.agents.add(message.sender.agentId)
        if (message.recipient.agentId !== undefined) current.agents.add(message.recipient.agentId)
        current.lastMessageAt = Math.max(current.lastMessageAt, message.createdAt)
        threads.set(threadId, current)
      }
    }

    const taskViews: CommunicationTaskMetricsView[] = []
    let totalInputTokens = 0
    let totalOutputTokens = 0
    let totalTokens = 0
    for (const [taskId, item] of [...tasks.entries()].slice(0, 200)) {
      const events = await this.deps.events.listByAggregate('task', taskId, 500)
      const usage = usageTokens(events)
      totalInputTokens += usage.inputTokens
      totalOutputTokens += usage.outputTokens
      totalTokens += usage.totalTokens
      taskViews.push({
        taskId,
        messages: item.messages,
        reports: item.reports,
        bytes: item.bytes,
        ...usage,
        lastActivityAt: item.lastActivityAt,
      })
    }
    taskViews.sort((left, right) =>
      (right.totalTokens / 1_000 + right.messages) - (left.totalTokens / 1_000 + left.messages)
      || right.bytes - left.bytes)

    const threadViews: CommunicationThreadMetricsView[] = [...threads.entries()].map(([threadId, item]) => ({
      threadId,
      messages: item.messages,
      bytes: item.bytes,
      agents: [...item.agents].sort(),
      lastMessageAt: item.lastMessageAt,
    }))
    threadViews.sort((left, right) => right.messages - left.messages || right.bytes - left.bytes)

    const agentViews: CommunicationAgentMetricsView[] = [...agents.entries()].map(([agentId, item]) => ({
      agentId,
      sent: item.sent,
      received: item.received,
      bytes: item.bytes,
      lastActivityAt: item.lastActivityAt,
    }))
    agentViews.sort((left, right) =>
      (right.sent + right.received) - (left.sent + left.received) || right.bytes - left.bytes)

    const modelProxy = this.deps.modelProxySummary === undefined
      ? undefined
      : await Promise.resolve(this.deps.modelProxySummary())
    const waits = await waitMetrics(this.deps.taskWaits)
    return {
      generatedAt: this.deps.clock.now(),
      scannedMessages: messages.length,
      totals: {
        messages: messages.length,
        bytes,
        taskReports,
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        totalTokens,
      },
      topTasks: taskViews.slice(0, limit),
      topThreads: threadViews.slice(0, limit),
      topAgents: agentViews.slice(0, limit),
      ...(this.deps.deliveryStatus === undefined ? {} : { delivery: this.deps.deliveryStatus() }),
      ...(waits === undefined ? {} : { waits }),
      ...(modelProxy === undefined ? {} : { modelProxy }),
    }
  }
}
