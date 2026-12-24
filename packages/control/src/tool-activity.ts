/** Host-side aggregation and dedupe for tool-call telemetry. */

import type {
  TaskToolActivitySummary,
  TaskToolActivityToolView,
  TaskToolCallActivityView,
} from '@she/protocol'

export interface ToolActivityEventSource {
  readonly occurredAt?: number
  readonly payload?: unknown
  /** Stored domain-event shape (`{ event: { occurredAt, payload } }`). */
  readonly event?: {
    readonly occurredAt?: number
    readonly payload?: unknown
  }
}

interface MutableToolCall {
  readonly key: string
  toolCallId?: string
  toolName: string
  status: 'started' | 'completed' | 'failed'
  startedAt: number
  endedAt?: number
  durationMs?: number
  eventCount: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function asText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function normalizedStatus(value: unknown): 'started' | 'completed' | 'failed' {
  return value === 'completed' ? 'completed' : value === 'failed' ? 'failed' : 'started'
}

function toolCallFromEvent(source: ToolActivityEventSource): {
  readonly toolCallId?: string
  readonly toolName: string
  readonly status: 'started' | 'completed' | 'failed'
  readonly startedAt?: number
  readonly endedAt?: number
  readonly durationMs?: number
  readonly occurredAt: number
} | undefined {
  const outer = isRecord(source.event) ? source.event : source
  const payload = isRecord(outer.payload) ? outer.payload : undefined
  const agentEvent = payload !== undefined && isRecord(payload.event) ? payload.event : undefined
  if (agentEvent?.kind !== 'tool-call') return undefined
  const occurredAt = asNumber(outer.occurredAt) ?? 0
  const toolCallId = asText(agentEvent.toolCallId)
  const startedAt = asNumber(agentEvent.startedAt)
  const endedAt = asNumber(agentEvent.endedAt)
  const durationMs = asNumber(agentEvent.durationMs)
  return {
    ...(toolCallId === undefined ? {} : { toolCallId }),
    toolName: asText(agentEvent.toolName) ?? 'tool',
    status: normalizedStatus(agentEvent.status),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(endedAt === undefined ? {} : { endedAt }),
    ...(durationMs === undefined ? {} : { durationMs }),
    occurredAt,
  }
}

export interface SummarizeToolActivityOptions {
  /** Include bounded per-call rows. Defaults to false (summary only). */
  readonly includeCalls?: boolean
  /** Page size for calls when includeCalls=true (default 20, max 100). */
  readonly limit?: number
  readonly offset?: number
}

/**
 * Fold raw tool-call events by `toolCallId` into one logical invocation.
 * Legacy events without callId are counted independently because they cannot
 * be safely merged. The summary contains no tool arguments or raw results.
 */
export function summarizeToolActivity(
  events: readonly ToolActivityEventSource[],
  options: SummarizeToolActivityOptions = {},
): TaskToolActivitySummary {
  const byKey = new Map<string, MutableToolCall>()
  let legacyIndex = 0
  for (const event of events) {
    const parsed = toolCallFromEvent(event)
    if (parsed === undefined) continue
    const key = parsed.toolCallId === undefined ? `legacy:${String(legacyIndex++)}` : parsed.toolCallId
    const existing = byKey.get(key)
    if (existing === undefined) {
      const hasObservedTiming = parsed.startedAt !== undefined || parsed.endedAt !== undefined
      const startedAt = parsed.startedAt ?? parsed.occurredAt
      const endedAt = parsed.endedAt ?? (parsed.status === 'started' || !hasObservedTiming ? undefined : parsed.occurredAt)
      const durationMs = parsed.durationMs ?? (endedAt === undefined || !hasObservedTiming
        ? undefined
        : Math.max(0, endedAt - startedAt))
      byKey.set(key, {
        key,
        ...(parsed.toolCallId === undefined ? {} : { toolCallId: parsed.toolCallId }),
        toolName: parsed.toolName,
        status: parsed.status,
        startedAt,
        ...(endedAt === undefined ? {} : { endedAt }),
        ...(durationMs === undefined ? {} : { durationMs }),
        eventCount: 1,
      })
      continue
    }
    existing.eventCount += 1
    if ((existing.toolName === 'tool' || existing.toolName === '') && parsed.toolName !== 'tool') {
      existing.toolName = parsed.toolName
    }
    if (parsed.startedAt !== undefined && parsed.startedAt < existing.startedAt) {
      existing.startedAt = parsed.startedAt
    }
    if (parsed.status !== 'started') {
      existing.status = parsed.status
      const endedAt = parsed.endedAt ?? parsed.occurredAt
      existing.endedAt = endedAt
      existing.durationMs = parsed.durationMs === undefined
        ? Math.max(0, endedAt - existing.startedAt)
        : Math.max(0, parsed.durationMs)
    } else if (existing.status === 'started' && parsed.durationMs !== undefined) {
      existing.durationMs = Math.max(0, parsed.durationMs)
    }
  }

  const calls = [...byKey.values()].sort((left, right) =>
    left.startedAt - right.startedAt || left.key.localeCompare(right.key))
  const completed = calls.filter(call => call.status === 'completed').length
  const failed = calls.filter(call => call.status === 'failed').length
  const running = calls.length - completed - failed
  const durations = calls
    .map(call => call.durationMs)
    .filter((value): value is number => value !== undefined)
  const totalDurationMs = durations.length === 0 ? undefined : durations.reduce((sum, value) => sum + value, 0)

  const grouped = new Map<string, { count: number; failed: number; durationMs: number; hasDuration: boolean }>()
  for (const call of calls) {
    const item = grouped.get(call.toolName) ?? { count: 0, failed: 0, durationMs: 0, hasDuration: false }
    item.count += 1
    if (call.status === 'failed') item.failed += 1
    if (call.durationMs !== undefined) {
      item.durationMs += call.durationMs
      item.hasDuration = true
    }
    grouped.set(call.toolName, item)
  }
  const byTool: TaskToolActivityToolView[] = [...grouped.entries()]
    .sort((left, right) => right[1].count - left[1].count || left[0].localeCompare(right[0]))
    .slice(0, 32)
    .map(([toolName, item]) => ({
      toolName,
      count: item.count,
      failed: item.failed,
      ...(item.hasDuration ? { totalDurationMs: item.durationMs } : {}),
    }))

  const limit = Number.isSafeInteger(options.limit) && (options.limit ?? 0) > 0
    ? Math.min(100, options.limit!)
    : 20
  const offset = Number.isSafeInteger(options.offset) && (options.offset ?? 0) > 0 ? options.offset! : 0
  const callViews: TaskToolCallActivityView[] | undefined = options.includeCalls === true
    ? calls.slice(offset, offset + limit).map(call => ({
        ...(call.toolCallId === undefined ? {} : { toolCallId: call.toolCallId }),
        toolName: call.toolName,
        status: call.status,
        startedAt: call.startedAt,
        ...(call.endedAt === undefined ? {} : { endedAt: call.endedAt }),
        ...(call.durationMs === undefined ? {} : { durationMs: call.durationMs }),
        eventCount: call.eventCount,
      }))
    : undefined

  return {
    schema: 1,
    total: calls.length,
    completed,
    failed,
    running,
    ...(totalDurationMs === undefined ? {} : { totalDurationMs }),
    byTool,
    ...(callViews === undefined ? {} : { calls: callViews }),
  }
}
