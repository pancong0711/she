/**
 * Canonical task terminal display envelope.
 *
 * The host owns the task title/seq/id identity; connectors and the PWA only
 * decorate rendered messages using this helper. Adding the headline never
 * mutates result.md, transcripts or model output.
 */

export const TASK_TERMINAL_TITLE_MAX_CHARS = 80
export const TASK_TERMINAL_FALLBACK_TITLE = '未命名任务'

export type TaskTerminalStatus =
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'interrupted'
  | 'needs_attention'

export interface TaskTerminalEnvelopeInput {
  readonly taskId: string
  readonly status: TaskTerminalStatus
  readonly title?: string
  readonly seq?: number
  readonly parentTaskId?: string
  readonly rootTaskId?: string
  readonly sourceAgentId?: string
  readonly sourceAgentRole?: 'coordinator' | 'worker'
  readonly resultPath?: string
  readonly summary?: string
}

export interface TaskTerminalEnvelope {
  readonly taskId: string
  readonly status: TaskTerminalStatus
  readonly statusLabel: string
  /** First-line host-owned terminal header. */
  readonly headline: string
  readonly title: string
  readonly seq?: number
  readonly parentTaskId?: string
  readonly rootTaskId?: string
  readonly sourceAgentId?: string
  readonly sourceAgentRole?: 'coordinator' | 'worker'
  readonly resultPath?: string
  readonly summary?: string
}

const STATUS_LABELS: Readonly<Record<TaskTerminalStatus, string>> = {
  succeeded: '任务已完成',
  failed: '任务失败',
  cancelled: '任务已取消',
  interrupted: '任务已中断',
  needs_attention: '任务等待补充信息',
}

export function taskTerminalStatusLabel(status: TaskTerminalStatus): string {
  return STATUS_LABELS[status]
}

export function normalizeTaskTerminalTitle(title?: string): string {
  const normalized = (title ?? '').replace(/\s+/g, ' ').trim()
  if (normalized === '') return TASK_TERMINAL_FALLBACK_TITLE
  return Array.from(normalized).slice(0, TASK_TERMINAL_TITLE_MAX_CHARS).join('')
}

/**
 * Build the single canonical terminal header:
 * `<状态词> · 任务编号 #<seq> · task <taskId> · <title>`
 */
export function buildTaskTerminalEnvelope(input: TaskTerminalEnvelopeInput): TaskTerminalEnvelope {
  const title = normalizeTaskTerminalTitle(input.title)
  const statusLabel = taskTerminalStatusLabel(input.status)
  const seq = input.seq !== undefined && Number.isSafeInteger(input.seq) && input.seq > 0
    ? input.seq
    : undefined
  const headline = `${statusLabel} · 任务编号 #${seq === undefined ? '?' : String(seq)} · task ${input.taskId} · ${title}`
  return {
    taskId: input.taskId,
    status: input.status,
    statusLabel,
    headline,
    title,
    ...(seq === undefined ? {} : { seq }),
    ...(input.parentTaskId === undefined ? {} : { parentTaskId: input.parentTaskId }),
    ...(input.rootTaskId === undefined ? {} : { rootTaskId: input.rootTaskId }),
    ...(input.sourceAgentId === undefined ? {} : { sourceAgentId: input.sourceAgentId }),
    ...(input.sourceAgentRole === undefined ? {} : { sourceAgentRole: input.sourceAgentRole }),
    ...(input.resultPath === undefined ? {} : { resultPath: input.resultPath }),
    ...(input.summary === undefined ? {} : { summary: input.summary }),
  }
}

/**
 * Prefix a visible terminal message with the canonical header exactly once.
 * The original body is never rewritten.
 */
export function taskTerminalMessageText(envelope: TaskTerminalEnvelope, body?: string): string {
  const detail = (body ?? '').trim()
  if (detail === '') return envelope.headline
  if (detail === envelope.headline || detail.startsWith(`${envelope.headline}\n`)) return detail
  return `${envelope.headline}\n${detail}`
}
