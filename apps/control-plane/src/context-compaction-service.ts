/**
 * `/compact`: summarize → archive → fresh AgentSession → hand over.
 *
 * Port of the feishu4dsh R46 channel compaction mechanism adapted to SHE,
 * where conversation history lives in Task/EventStore and model context lives
 * in the AgentSession's external runtime thread. History is never replayed
 * into a prompt: the current runtime session is asked to summarize itself,
 * the Markdown summary is persisted under `<workspace>/.she/compact/`, and
 * only AFTER that persistence succeeds is a fresh AgentSession created.
 *
 * Safety contract: NO destructive operation (session reset / route switch)
 * runs before the summary archive and handover file are on disk. Any failure
 * before that point leaves the current session, route and preferences untouched.
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  AgentSessionRepository,
  Clock,
  EventStore,
  IdGenerator,
  SheDomainEvent,
  StoredEvent,
  Task,
  TaskRepository,
} from '@she/core'
import type { GatewayCommandInvocation, TaskWaitResultView } from '@she/protocol'
import type { GatewayAccessContext } from './gateway-principal-resolver.js'
import { extractLatestTaskReplyText } from './task-result-wait-service.js'

export const COMPACT_DIRNAME = '.she/compact'
export const COMPACT_SUMMARY_MARKER = '[SHE /compact]'
export const COMPACT_SUMMARY_TIMEOUT_MS = 180_000
export const COMPACT_TAIL_CHAR_BUDGET = 6_000
export const COMPACT_MAX_KEEP_TURNS = 50
export const COMPACT_HANDOVER_METADATA_KEY = 'compactHandoverFile'
export const COMPACT_HANDOVER_CONSUMED_KEY = 'compactHandoverConsumedAt'

export const COMPACT_SUMMARY_INSTRUCTION = `${COMPACT_SUMMARY_MARKER} 请把本次会话（截至当前）压缩为一份交接摘要，供开启新会话时无缝继续。要求：①用 Markdown；②分节【背景与目标】【已完成与结论】【关键决定与口径】【未决事项与下一步】【重要文件/路径/命令】；③只写事实与结论，不写寒暄，不复述原文；④直接输出摘要本身，不要调用工具，不要额外说明；⑤第一行必须是 \`# \` 开头的一级标题，标题之前不得有任何文字（包括思考或说明）。`

export const COMPACT_OPENER_HEADER = '[SHE /compact] 上一会话已压缩归档，以下为交接材料。请据此继续工作。'
export const COMPACT_OPENER_SUMMARY_HEADER = '## 上一会话摘要'
export const COMPACT_OPENER_QUESTION_HEADER = '## 新问题'
export const COMPACT_CONTEXT_USER_HEADER = '## 用户消息'
export const COMPACT_TAIL_TRUNCATED = '（……超出预算已截断，全文见摘要文件与会话存档）'

export interface CompactTurn {
  readonly user: string
  readonly assistant: string
}

export interface CompactCommandOptions {
  readonly keepTurns: number
  readonly question: string
}

export interface ContextCompactionTarget {
  readonly connectorId?: string
  readonly topicId?: string
  readonly workspaceId?: string
  readonly agentId?: string
  readonly sessionId?: string
  readonly conversationKey: string
  readonly access?: GatewayAccessContext
  readonly groupShared?: boolean
}

/** Structural subset of GatewayMessageRoute needed by the compactor. */
export interface CompactionRoute {
  readonly agentId?: string
  readonly agentSessionId?: string
  readonly topicId?: string
  readonly workspaceId?: string
  readonly agentPreset?: string
  readonly workspaceKey?: string
  readonly routeId?: string
  readonly conversationKey?: string
  readonly groupShared?: boolean
  readonly access?: GatewayAccessContext
}

export interface CompactionTaskSubmission {
  readonly taskId: string
  readonly topicId?: string
  readonly agentSessionId?: string
}

export type ContextCompactionOutcome =
  | {
      readonly status: 'compacted'
      readonly archivePath: string
      readonly newSessionId: string
      readonly sourceSessionId: string
      readonly handoverPath?: string
      readonly taskId?: string
      readonly tailTurns: number
    }
  | { readonly status: 'busy'; readonly message: string }
  | { readonly status: 'canceled'; readonly message: string }
  | { readonly status: 'no_session' | 'no_history'; readonly message: string }
  | { readonly status: 'failed'; readonly reason: string; readonly message: string }

export interface ContextCompactionDeps {
  readonly sessions: AgentSessionRepository
  readonly tasks: TaskRepository
  readonly events: EventStore
  readonly clock: Clock
  readonly ids?: IdGenerator
  /** Resolve the current scoped Topic/Agent/Session target for a command. */
  readonly resolveTarget: (command: GatewayCommandInvocation) => Promise<ContextCompactionTarget>
  /** Create a fresh AgentSession and switch the conversation route to it. */
  readonly createSession: (command: GatewayCommandInvocation) => Promise<{ readonly sessionId: string }>
  /** Submit an internal task into an explicit route/session. */
  readonly submitTask: (
    command: GatewayCommandInvocation,
    route: CompactionRoute,
    request: string,
  ) => Promise<CompactionTaskSubmission>
  /** Bounded wait for the summarization task's terminal result. */
  readonly waitTask: (
    taskId: string,
    options: { readonly timeoutMs: number; readonly signal?: AbortSignal },
  ) => Promise<TaskWaitResultView>
  /** Best-effort cancellation of the summarization task on timeout/cancel. */
  readonly cancelTask?: (taskId: string, reason: string) => Promise<void>
  /** Directory that stores compact archives for the binding Workspace. */
  readonly archiveDirFor: (input: { readonly workspaceId?: string; readonly sessionId: string }) => Promise<string> | string
  readonly instruction?: string
  readonly summaryTimeoutMs?: number
  readonly tailCharBudget?: number
  readonly maxTailTurns?: number
  /** Test seams for filesystem failures. */
  readonly readFileImpl?: (path: string, encoding: 'utf8') => Promise<string>
  readonly writeFileImpl?: (path: string, data: string, options: { encoding: 'utf8'; mode?: number }) => Promise<void>
  readonly mkdirImpl?: (path: string, options: { recursive: true; mode?: number }) => Promise<unknown>
}

type CompactionCommandHost = GatewayCommandInvocation
interface ActiveCompaction {
  readonly controller: AbortController
  summaryTaskId?: string
  canceled: boolean
  cancelReason?: string
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function safeFilePart(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, '_')
}

export function parseCompactCommandArgs(raw: string, maxKeepTurns = COMPACT_MAX_KEEP_TURNS): CompactCommandOptions {
  const trimmed = raw.trim()
  const leading = /^(\d+)(?:\s+([\s\S]*))?$/.exec(trimmed)
  if (leading !== null) {
    const parsed = Number(leading[1])
    const keepTurns = Number.isFinite(parsed)
      ? Math.min(maxKeepTurns, Math.max(0, Math.trunc(parsed)))
      : 0
    return { keepTurns, question: (leading[2] ?? '').trim() }
  }
  return { keepTurns: 0, question: trimmed }
}

/** Strip a leading non-Markdown preamble; start at the first top-level heading. */
export function normalizeCompactSummary(text: string): string {
  const trimmed = text.trim()
  const lines = trimmed.split('\n')
  const index = lines.findIndex(line => line.startsWith('# '))
  if (index < 0) return trimmed
  return lines.slice(index).join('\n').trimStart()
}

/** Build verbatim tail entries (oldest-first) for the last `keepTurns` turns. */
export function buildCompactTailTexts(
  turns: readonly CompactTurn[],
  keepTurns: number,
): readonly string[] {
  if (!Number.isFinite(keepTurns) || keepTurns <= 0) return []
  const selected = turns.slice(-Math.trunc(keepTurns))
  const result: string[] = []
  for (const turn of selected) {
    const lines: string[] = []
    if (turn.user.trim() !== '') lines.push(`【用户】${turn.user.trim()}`)
    if (turn.assistant.trim() !== '') lines.push(`【助手】${turn.assistant.trim()}`)
    if (lines.length > 0) result.push(lines.join('\n\n'))
  }
  return result
}

/** Assemble handover text (summary + optional verbatim tail + optional question). */
export function buildCompactOpener(input: {
  readonly summary: string
  readonly tails: readonly string[]
  readonly question?: string
  readonly tailCharBudget?: number
}): string {
  const budgetLimit = input.tailCharBudget ?? COMPACT_TAIL_CHAR_BUDGET
  const parts: string[] = [COMPACT_OPENER_HEADER, COMPACT_OPENER_SUMMARY_HEADER, input.summary.trim()]
  const tails = input.tails.filter(tail => tail.trim() !== '')
  if (tails.length > 0) {
    const body: string[] = []
    let budget = budgetLimit
    for (let index = tails.length - 1; index >= 0; index -= 1) {
      let piece = tails[index] ?? ''
      if (budget <= 0) {
        body.unshift(COMPACT_TAIL_TRUNCATED)
        break
      }
      if (piece.length > budget) piece = `${piece.slice(0, budget)}${COMPACT_TAIL_TRUNCATED}`
      budget -= piece.length
      body.unshift(piece)
    }
    parts.push(`## 最近 ${String(tails.length)} 轮对话原文`, ...body)
  }
  const question = input.question?.trim() ?? ''
  if (question !== '') parts.push(COMPACT_OPENER_QUESTION_HEADER, question)
  return parts.join('\n\n')
}

/** Handover prefix injected before the first user turn of the fresh session. */
export function buildCompactHandoverContext(input: {
  readonly summary: string
  readonly tails: readonly string[]
  readonly tailCharBudget?: number
}): string {
  return `${buildCompactOpener(input)}\n\n${COMPACT_CONTEXT_USER_HEADER}`
}

export function compactionScopeKey(
  route: CompactionRoute,
  command?: Pick<GatewayCommandInvocation, 'connectorId' | 'conversation'>,
): string {
  const connectorId = route.access?.connectorId?.trim()
    || command?.connectorId?.trim()
    || ''
  const conversationKey = route.conversationKey?.trim()
    || command?.conversation.id
    || ''
  return `${connectorId}:${conversationKey}`
}

function formatCompactStamp(epochMs: number): string {
  const date = new Date(epochMs)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return [
    String(date.getUTCFullYear()).padStart(4, '0'),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate()),
  ].join('') + '-' + [
    pad(date.getUTCHours()),
    pad(date.getUTCMinutes()),
    pad(date.getUTCSeconds()),
  ].join('')
}

async function loadTaskEvents(
  events: EventStore,
  taskId: string,
): Promise<readonly StoredEvent<SheDomainEvent>[]> {
  if (events.listLatestByAggregate !== undefined) {
    return await events.listLatestByAggregate('task', taskId, 10_000)
  }
  return await events.listByAggregate('task', taskId, 10_000)
}

/**
 * Rebuild chronological text turns for one AgentSession from Task/EventStore.
 * Tool-only turns and internal compaction summary turns are skipped.
 */
export async function extractSessionCompactTurns(deps: {
  readonly tasks: TaskRepository
  readonly events: EventStore
}, sessionId: string): Promise<readonly CompactTurn[]> {
  const tasks = [...await deps.tasks.listByAgentSession(sessionId)]
    .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
  const turns: CompactTurn[] = []
  for (const task of tasks) {
    const taskEvents = await loadTaskEvents(deps.events, task.id)
    let currentUser: string | undefined
    let currentAssistant = ''
    const flush = (): void => {
      const user = currentUser?.trim() ?? ''
      const assistant = currentAssistant.trim()
      currentUser = undefined
      currentAssistant = ''
      if (user === '' || user.startsWith(COMPACT_SUMMARY_MARKER)) return
      turns.push({ user, assistant })
    }
    for (const stored of taskEvents) {
      const event = stored.event
      const payload = recordOf(event.payload)
      if (event.type === 'task.user_message') {
        flush()
        currentUser = typeof payload.text === 'string' ? payload.text : ''
        continue
      }
      if (event.type !== 'task.agent_event' || currentUser === undefined) continue
      const agentEvent = recordOf(payload.event)
      if (agentEvent.kind === 'text-delta' && typeof agentEvent.text === 'string') {
        currentAssistant += agentEvent.text
      }
    }
    flush()
  }
  return turns
}

function taskErrorMessage(task: Task): string {
  if (task.error !== null && typeof task.error.message === 'string' && task.error.message.trim() !== '') {
    return task.error.message.trim()
  }
  return `task ended with status ${task.status}`
}

export class ContextCompactionService {
  private readonly active = new Map<string, ActiveCompaction>()
  private readonly instruction: string
  private readonly summaryTimeoutMs: number
  private readonly tailCharBudget: number
  private readonly maxTailTurns: number
  private readonly readFileImpl: (path: string, encoding: 'utf8') => Promise<string>
  private readonly writeFileImpl: (path: string, data: string, options: { encoding: 'utf8'; mode?: number }) => Promise<void>
  private readonly mkdirImpl: (path: string, options: { recursive: true; mode?: number }) => Promise<unknown>

  constructor(private readonly deps: ContextCompactionDeps) {
    this.instruction = deps.instruction ?? COMPACT_SUMMARY_INSTRUCTION
    this.summaryTimeoutMs = deps.summaryTimeoutMs ?? COMPACT_SUMMARY_TIMEOUT_MS
    this.tailCharBudget = deps.tailCharBudget ?? COMPACT_TAIL_CHAR_BUDGET
    this.maxTailTurns = deps.maxTailTurns ?? COMPACT_MAX_KEEP_TURNS
    this.readFileImpl = deps.readFileImpl ?? ((path, encoding) => readFile(path, encoding))
    this.writeFileImpl = deps.writeFileImpl ?? ((path, data, options) => writeFile(path, data, options))
    this.mkdirImpl = deps.mkdirImpl ?? ((path, options) => mkdir(path, options))
  }

  isCompacting(route: CompactionRoute, command?: Pick<GatewayCommandInvocation, 'connectorId' | 'conversation'>): boolean {
    return this.active.has(compactionScopeKey(route, command))
  }

  /** Abort an in-flight compaction for this conversation; true when one existed. */
  cancel(route: CompactionRoute, reason = 'canceled', command?: Pick<GatewayCommandInvocation, 'connectorId' | 'conversation'>): boolean {
    const entry = this.active.get(compactionScopeKey(route, command))
    if (entry === undefined) return false
    entry.canceled = true
    entry.cancelReason = reason
    entry.controller.abort(reason)
    return true
  }

  async compact(
    command: GatewayCommandInvocation,
    route: CompactionRoute,
    options: CompactCommandOptions,
  ): Promise<ContextCompactionOutcome> {
    const scopeKey = compactionScopeKey(route, command)
    if (this.active.has(scopeKey)) {
      return { status: 'busy', message: '当前会话正忙（压缩进行中或上一轮未结束），稍候再试 /compact。' }
    }
    // Reserve single-flight synchronously before any await so concurrent
    // /compact requests and ordinary messages cannot race through the
    // history/session preflight window.
    const entry: ActiveCompaction = { controller: new AbortController(), canceled: false }
    this.active.set(scopeKey, entry)
    try {
      if (entry.controller.signal.aborted) {
        return { status: 'canceled', message: '压缩已被取消。' }
      }
      const target = await this.deps.resolveTarget(command)
      if (entry.controller.signal.aborted) {
        return { status: 'canceled', message: '压缩已被取消。' }
      }
      if (target.agentId === undefined || target.agentId.trim() === ''
        || target.sessionId === undefined || target.sessionId.trim() === '') {
        return { status: 'no_session', message: '当前没有可压缩的会话，请先发送一条消息。' }
      }
      const sessionId = target.sessionId.trim()
      const session = await this.deps.sessions.get(sessionId)
      if (session === undefined) {
        return { status: 'no_session', message: '当前没有可压缩的会话，请先发送一条消息。' }
      }
      const sessionTasks = await this.deps.tasks.listByAgentSession(sessionId)
      if (sessionTasks.some(task => task.status === 'queued' || task.status === 'dispatching'
        || task.status === 'submitted' || task.status === 'running')) {
        return { status: 'busy', message: '当前会话正忙（压缩进行中或上一轮未结束），稍候再试 /compact。' }
      }
      const turns = await extractSessionCompactTurns({ tasks: this.deps.tasks, events: this.deps.events }, sessionId)
      if (turns.length === 0) {
        return { status: 'no_history', message: '当前会话没有可压缩的历史对话。' }
      }
      const keepTurns = Math.min(this.maxTailTurns, Math.max(0, Math.trunc(options.keepTurns)))
      // R46: read the verbatim tail BEFORE the summarization turn appends to the session.
      const tails = buildCompactTailTexts(turns, keepTurns)
      const question = options.question.trim()
      const baseRoute = this.routeForSession(route, target, sessionId)
      if (entry.controller.signal.aborted) {
        return { status: 'canceled', message: '压缩已被取消。' }
      }
      let submitted: CompactionTaskSubmission
      try {
        submitted = await this.deps.submitTask(command, baseRoute, this.instruction)
      } catch (error) {
        return {
          status: 'failed',
          reason: 'submit_failed',
          message: `压缩失败，本会话原样保留（可重试）：${errorMessage(error)}`,
        }
      }
      entry.summaryTaskId = submitted.taskId
      if (entry.controller.signal.aborted) {
        await this.cancelSummaryTask(submitted.taskId)
        return { status: 'canceled', message: '压缩已被取消，本会话原样保留。' }
      }
      let waited: TaskWaitResultView
      try {
        waited = await this.deps.waitTask(submitted.taskId, {
          timeoutMs: this.summaryTimeoutMs,
          signal: entry.controller.signal,
        })
      } catch (error) {
        if (entry.controller.signal.aborted) {
          await this.cancelSummaryTask(submitted.taskId)
          return { status: 'canceled', message: '压缩已被取消，本会话原样保留。' }
        }
        return {
          status: 'failed',
          reason: 'wait_failed',
          message: `压缩失败，本会话原样保留（可重试）：${errorMessage(error)}`,
        }
      }
      if (entry.controller.signal.aborted) {
        await this.cancelSummaryTask(submitted.taskId)
        return { status: 'canceled', message: '压缩已被取消，本会话原样保留。' }
      }
      if (!waited.terminal) {
        await this.cancelSummaryTask(submitted.taskId)
        return {
          status: 'failed',
          reason: 'timeout',
          message: '压缩失败，本会话原样保留（可重试）：摘要生成超时',
        }
      }
      if (waited.task.status !== 'succeeded') {
        return {
          status: 'failed',
          reason: 'summary_task_failed',
          message: `压缩失败，本会话原样保留（可重试）：${waited.task.error?.message ?? `总结任务状态 ${waited.task.status}`}`,
        }
      }
      const replyText = waited.replyText ?? extractLatestTaskReplyText(
        await loadTaskEvents(this.deps.events, submitted.taskId),
      )?.text
      const summary = normalizeCompactSummary(replyText ?? '')
      if (summary === '') {
        return {
          status: 'failed',
          reason: 'empty_summary',
          message: '压缩失败，本会话原样保留（可重试）：模型未返回摘要内容',
        }
      }
      if (entry.controller.signal.aborted) {
        return { status: 'canceled', message: '压缩已被取消，本会话原样保留。' }
      }

      const archiveDir = await this.deps.archiveDirFor({
        ...(target.workspaceId === undefined ? {} : { workspaceId: target.workspaceId }),
        sessionId,
      })
      const now = this.deps.clock.now()
      const stamp = `${formatCompactStamp(now)}-${safeFilePart(sessionId)}`
      const archivePath = join(archiveDir, `${stamp}.md`)
      const handoverPath = join(archiveDir, `${stamp}.handover.json`)
      try {
        await this.mkdirImpl(archiveDir, { recursive: true, mode: 0o700 })
        const archiveBody = [
          '# SHE 会话压缩摘要',
          '',
          `- 时间: ${new Date(now).toISOString()}`,
          `- 源会话: ${sessionId}`,
          `- Agent: ${target.agentId}`,
          ...(target.workspaceId === undefined ? [] : [`- Workspace: ${target.workspaceId}`]),
          '',
          summary,
          '',
        ].join('\n')
        await this.writeAtomic(archivePath, archiveBody)
        await this.writeAtomic(handoverPath, `${JSON.stringify({
          schema: 1,
          createdAt: now,
          sourceSessionId: sessionId,
          sourceAgentId: target.agentId,
          ...(target.workspaceId === undefined ? {} : { workspaceId: target.workspaceId }),
          archivePath,
          summary,
          tails: [...tails],
        }, null, 2)}\n`)
      } catch (error) {
        return {
          status: 'failed',
          reason: 'archive_failed',
          message: `压缩失败，本会话原样保留（可重试）：摘要归档写入失败（${errorMessage(error)}）`,
        }
      }

      // ---- Safety red line: all destructive operations start below this line. ----
      if (entry.controller.signal.aborted) {
        return { status: 'canceled', message: '压缩已被取消，本会话原样保留。' }
      }
      let fresh: { readonly sessionId: string }
      try {
        fresh = await this.deps.createSession(command)
      } catch (error) {
        return {
          status: 'failed',
          reason: 'reset_failed',
          message: `摘要已归档（${archivePath}），但开启新会话失败：${errorMessage(error)}`,
        }
      }
      const newSession = await this.deps.sessions.get(fresh.sessionId)
      const newRoute = this.routeForSession(route, target, fresh.sessionId)
      if (question === '') {
        if (newSession !== undefined) {
          await this.deps.sessions.save({
            ...newSession,
            updatedAt: this.deps.clock.now(),
            metadata: {
              ...(newSession.metadata ?? {}),
              [COMPACT_HANDOVER_METADATA_KEY]: handoverPath,
              compactHandoverSourceSessionId: sessionId,
            },
          })
        }
        this.audit(command, target, fresh.sessionId, archivePath, submitted.taskId)
        return {
          status: 'compacted',
          archivePath,
          newSessionId: fresh.sessionId,
          sourceSessionId: sessionId,
          handoverPath,
          tailTurns: tails.length,
        }
      }
      const opener = buildCompactOpener({
        summary,
        tails,
        question,
        tailCharBudget: this.tailCharBudget,
      })
      try {
        const openerTask = await this.deps.submitTask(command, newRoute, opener)
        this.audit(command, target, fresh.sessionId, archivePath, submitted.taskId)
        return {
          status: 'compacted',
          archivePath,
          newSessionId: fresh.sessionId,
          sourceSessionId: sessionId,
          handoverPath,
          taskId: openerTask.taskId,
          tailTurns: tails.length,
        }
      } catch (error) {
        return {
          status: 'failed',
          reason: 'handover_failed',
          message: `摘要已归档（${archivePath}）并已开启新会话，但交接问题提交失败（${errorMessage(error)}）；请重发消息。`,
        }
      }
    } finally {
      if (this.active.get(scopeKey) === entry) this.active.delete(scopeKey)
    }
  }

  private routeForSession(
    route: CompactionRoute,
    target: ContextCompactionTarget,
    sessionId: string,
  ): CompactionRoute {
    const topicId = target.topicId ?? route.topicId
    const workspaceId = target.workspaceId ?? route.workspaceId
    const access = target.access ?? route.access
    const conversationKey = target.conversationKey
    const agentId = target.agentId ?? route.agentId
    return {
      ...route,
      ...(agentId === undefined ? {} : { agentId }),
      agentSessionId: sessionId,
      ...(topicId === undefined ? {} : { topicId }),
      ...(workspaceId === undefined ? {} : { workspaceId }),
      conversationKey,
      ...(access === undefined ? {} : { access }),
      ...(target.groupShared === true || route.groupShared === true ? { groupShared: true } : {}),
    }
  }

  private async cancelSummaryTask(taskId: string): Promise<void> {
    if (this.deps.cancelTask === undefined) return
    try {
      await this.deps.cancelTask(taskId, 'compact canceled')
    } catch {
      // Best effort: the summary task is never destructive.
    }
  }

  private async writeAtomic(path: string, data: string): Promise<void> {
    const temporary = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
    await this.writeFileImpl(temporary, data, { encoding: 'utf8', mode: 0o600 })
    await rename(temporary, path)
  }

  private audit(
    command: GatewayCommandInvocation,
    target: ContextCompactionTarget,
    newSessionId: string,
    archivePath: string,
    summaryTaskId: string,
  ): void {
    const events = this.deps.events
    const ids = this.deps.ids
    if (events === undefined || ids === undefined) return
    const access = target.access
    void events.append([{
      eventId: ids.next('event'),
      aggregateType: 'topic',
      aggregateId: target.topicId ?? target.conversationKey,
      type: 'agent_session.command',
      occurredAt: this.deps.clock.now(),
      payload: {
        action: 'compact',
        ...(target.sessionId === undefined ? {} : { sourceSessionId: target.sessionId }),
        newSessionId,
        summaryTaskId,
        archivePath,
        ...(target.topicId === undefined ? {} : { topicId: target.topicId }),
        ...(target.workspaceId === undefined ? {} : { workspaceId: target.workspaceId }),
        ...(target.agentId === undefined ? {} : { agentId: target.agentId }),
        ...(target.connectorId === undefined ? {} : { connectorId: target.connectorId }),
        principalId: command.actor.id,
        accessKind: access?.kind ?? 'owner',
        conversationKey: target.conversationKey,
      },
    }]).catch(() => undefined)
  }
}

/**
 * Consume the pending `/compact` handover of one fresh AgentSession.
 * Returns the context prefix once and clears the metadata marker so a later
 * turn does not repeat it. Missing/corrupt handover files clear the marker and
 * return undefined (the fresh session still works, just without the summary).
 */
export async function consumeSessionCompactHandover(deps: {
  readonly sessions: AgentSessionRepository
  readonly clock: Clock
  readonly readFileImpl?: (path: string, encoding: 'utf8') => Promise<string>
}, sessionId: string): Promise<string | undefined> {
  const session = await deps.sessions.get(sessionId)
  if (session === undefined) return undefined
  const file = session.metadata?.[COMPACT_HANDOVER_METADATA_KEY]?.trim()
  if (file === undefined || file === '') return undefined
  const read = deps.readFileImpl ?? ((path: string, encoding: 'utf8') => readFile(path, encoding))
  let summary = ''
  let tails: string[] = []
  try {
    const parsed = recordOf(JSON.parse(await read(file, 'utf8')))
    summary = typeof parsed.summary === 'string' ? parsed.summary.trim() : ''
    tails = Array.isArray(parsed.tails)
      ? parsed.tails.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      : []
  } catch {
    summary = ''
  }
  const metadata: Record<string, string> = { ...(session.metadata ?? {}) }
  delete metadata[COMPACT_HANDOVER_METADATA_KEY]
  const now = deps.clock.now()
  metadata[COMPACT_HANDOVER_CONSUMED_KEY] = String(now)
  await deps.sessions.save({ ...session, updatedAt: now, metadata })
  if (summary === '') return undefined
  return buildCompactHandoverContext({ summary, tails })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
