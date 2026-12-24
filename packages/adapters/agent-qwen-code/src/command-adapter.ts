/** Qwen Code implementation of the SHE AgentAdapter contract (headless CLI transport). */

import { randomUUID } from 'node:crypto'
import type { AgentAdapter } from '@she/agent-sdk'
import type {
  AgentAdapterDescriptor,
  AgentEvent,
  AgentEventEnvelope,
  AgentHealth,
  AgentModelRef,
  AgentPromptRequest,
  AgentSessionRef,
  AgentSessionSpec,
  AgentSessionStatus,
  SandboxExecResult,
  SheError,
} from '@she/protocol'
import { makeCapabilitySet, sheError } from '@she/protocol'

export interface QwenCodeExecRequest {
  readonly command: readonly string[]
  readonly cwd: string
  readonly timeoutMs: number
  readonly stdin?: string
}

export type QwenCodeExec = (request: QwenCodeExecRequest) => Promise<SandboxExecResult>

export interface QwenCodeAgentAdapterOptions {
  readonly exec: QwenCodeExec
  readonly binaryPath?: string
  readonly promptTimeoutMs?: number
  readonly maxPromptBytes?: number
  readonly model?: AgentModelRef
}

interface SessionState {
  readonly workspacePath: string
  readonly model?: AgentModelRef | undefined
  started: boolean
  status: AgentSessionStatus['state']
}

interface ParsedEvent {
  readonly event: AgentEvent
  readonly toolUseId?: string
  readonly toolName?: string
  readonly terminal?: boolean
}

export interface QwenStreamParseResult {
  readonly events: readonly ParsedEvent[]
  readonly sawResult: boolean
  readonly resultError?: string
  readonly sessionId?: string
}

function toSheError(error: unknown, code: 'timeout' | 'unavailable' | 'internal' = 'internal'): SheError {
  return sheError(code, error instanceof Error ? error.message : String(error), { retryable: code !== 'internal' })
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function contentOf(message: unknown): readonly Record<string, unknown>[] {
  if (typeof message !== 'object' || message === null) return []
  const content = (message as { content?: unknown }).content
  return Array.isArray(content)
    ? content.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    : []
}

/**
 * Parse Qwen Code `--output-format stream-json` lines into SHE agent events.
 *
 * The parser is intentionally tolerant: unknown event types are ignored and
 * duplicate assistant text blocks are de-duplicated by a stable fingerprint.
 */
export function parseQwenStreamJson(output: string): QwenStreamParseResult {
  const events: ParsedEvent[] = []
  const seenText = new Set<string>()
  const toolNames = new Map<string, string>()
  let sawResult = false
  let resultError: string | undefined
  let sessionId: string | undefined
  for (const line of output.replace(/\r/g, '').split('\n')) {
    const text = line.trim()
    if (text === '' || !text.startsWith('{')) continue
    let event: Record<string, unknown>
    try {
      const parsed = JSON.parse(text) as unknown
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue
      event = parsed as Record<string, unknown>
    } catch {
      continue
    }
    const sid = stringValue(event.session_id)
    if (sid !== undefined) sessionId = sid
    const type = stringValue(event.type)
    if (type === 'assistant') {
      const message = event.message
      const messageId = typeof message === 'object' && message !== null ? stringValue((message as { id?: unknown }).id) : undefined
      for (const part of contentOf(message)) {
        const partType = stringValue(part.type)
        if (partType === 'text') {
          const value = stringValue(part.text)
          if (value === undefined) continue
          const key = `${messageId ?? 'assistant'}:${value}`
          if (seenText.has(key)) continue
          seenText.add(key)
          events.push({ event: { kind: 'text-delta', text: value } })
        } else if (partType === 'thinking') {
          const value = stringValue(part.thinking)
          if (value !== undefined) events.push({ event: { kind: 'reasoning-delta', text: value } })
        } else if (partType === 'tool_use') {
          const toolUseId = stringValue(part.id)
          const toolName = stringValue(part.name) ?? 'unknown'
          if (toolUseId !== undefined) toolNames.set(toolUseId, toolName)
          events.push({
            event: {
              kind: 'tool-call',
              toolName,
              status: 'started',
              ...(toolUseId === undefined ? {} : { toolCallId: toolUseId }),
            },
          })
        }
      }
      continue
    }
    if (type === 'user') {
      for (const part of contentOf(event.message)) {
        if (stringValue(part.type) !== 'tool_result') continue
        const toolUseId = stringValue(part.tool_use_id)
        const toolName = toolUseId === undefined ? 'unknown' : (toolNames.get(toolUseId) ?? 'unknown')
        const failed = part.is_error === true
        events.push({
          event: {
            kind: 'tool-call',
            toolName,
            status: failed ? 'failed' : 'completed',
            ...(toolUseId === undefined ? {} : { toolCallId: toolUseId }),
            ...(failed && typeof part.content === 'string' ? { detail: part.content } : {}),
          },
        })
      }
      continue
    }
    if (type === 'result') {
      sawResult = true
      const isError = event.is_error === true || event.subtype === 'error_during_execution' || event.subtype === 'error'
      if (isError) {
        resultError = stringValue(event.error) ?? stringValue(event.result) ?? 'Qwen Code returned an error result'
        continue
      }
      const usage = typeof event.usage === 'object' && event.usage !== null ? event.usage as Record<string, unknown> : undefined
      if (usage !== undefined) {
        const inputTokens = Number(usage.input_tokens ?? usage.inputTokens)
        const outputTokens = Number(usage.output_tokens ?? usage.outputTokens)
        const totalTokens = Number(usage.total_tokens ?? usage.totalTokens)
        events.push({
          event: {
            kind: 'usage',
            ...(Number.isFinite(inputTokens) ? { inputTokens } : {}),
            ...(Number.isFinite(outputTokens) ? { outputTokens } : {}),
            ...(Number.isFinite(totalTokens) ? { totalTokens } : {}),
          },
        })
      }
      if (seenText.size === 0) {
        const value = stringValue(event.result)
        if (value !== undefined) events.push({ event: { kind: 'text-delta', text: value } })
      }
      events.push({ event: { kind: 'turn-end', reason: 'completed' }, terminal: true })
      continue
    }
    if (type === 'error') {
      const message = stringValue(event.error) ?? stringValue(event.message) ?? 'Qwen Code streaming error'
      resultError = message
    }
  }
  return {
    events,
    sawResult,
    ...(resultError === undefined ? {} : { resultError }),
    ...(sessionId === undefined ? {} : { sessionId }),
  }
}

export class QwenCodeAgentAdapter implements AgentAdapter {
  readonly descriptor: AgentAdapterDescriptor = {
    adapterId: 'qwen-code',
    displayName: 'Qwen Code',
    version: '0.1.0',
    capabilities: makeCapabilitySet([
      'agent.session.create',
      'agent.session.resume',
      'agent.session.dispose',
      'agent.prompt',
      'agent.event.stream',
      'agent.status',
      'agent.health',
    ]),
  }

  private readonly exec: QwenCodeExec
  private readonly binaryPath: string
  private readonly promptTimeoutMs: number
  private readonly maxPromptBytes: number
  private readonly defaultModel: AgentModelRef | undefined
  private readonly sessions = new Map<string, SessionState>()

  constructor(options: QwenCodeAgentAdapterOptions) {
    this.exec = options.exec
    this.binaryPath = options.binaryPath ?? '/home/agent/.local/bin/qwen'
    this.promptTimeoutMs = options.promptTimeoutMs ?? 30 * 60_000
    this.maxPromptBytes = options.maxPromptBytes ?? 1024 * 1024
    this.defaultModel = options.model
  }

  async health(): Promise<AgentHealth> {
    try {
      const result = await this.exec({
        command: ['sh', '-lc', 'export HOME=/home/agent; export PATH="/home/agent/.local/bin:$PATH"; test -x "$1" && "$1" --version', 'she-qwen', this.binaryPath],
        cwd: '/workspace',
        timeoutMs: 15_000,
      })
      if (result.exitCode !== 0) {
        return {
          adapterId: this.descriptor.adapterId,
          ok: false,
          detail: result.stderr.trim() || `qwen --version exited ${String(result.exitCode)}`,
          checkedAt: Date.now(),
        }
      }
      return {
        adapterId: this.descriptor.adapterId,
        ok: true,
        ...(result.stdout.trim() === '' ? {} : { version: result.stdout.trim().split('\n')[0] }),
        checkedAt: Date.now(),
      }
    } catch (error) {
      return {
        adapterId: this.descriptor.adapterId,
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
        checkedAt: Date.now(),
      }
    }
  }

  async createSession(spec: AgentSessionSpec): Promise<AgentSessionRef> {
    const workspacePath = spec.workspace.path ?? '/workspace'
    const sessionId = randomUUID()
    const model = spec.model ?? this.defaultModel
    this.sessions.set(sessionId, { workspacePath, ...(model === undefined ? {} : { model }), started: false, status: 'ready' })
    return {
      adapterId: this.descriptor.adapterId,
      sessionId,
      sessionKey: spec.sessionKey,
      workspace: spec.workspace,
      createdAt: Date.now(),
    }
  }

  async resumeSession(sessionId: string): Promise<AgentSessionRef> {
    const state = this.sessions.get(sessionId)
    if (state === undefined) this.sessions.set(sessionId, { workspacePath: '/workspace', ...(this.defaultModel === undefined ? {} : { model: this.defaultModel }), started: true, status: 'idle' })
    else state.started = true
    return {
      adapterId: this.descriptor.adapterId,
      sessionId,
      sessionKey: sessionId,
      workspace: { key: sessionId, path: this.sessions.get(sessionId)?.workspacePath ?? '/workspace' },
      createdAt: Date.now(),
    }
  }

  async *prompt(input: AgentPromptRequest): AsyncIterable<AgentEventEnvelope> {
    let sequence = 0
    const envelope = (event: AgentEvent): AgentEventEnvelope => {
      sequence += 1
      return { eventId: randomUUID(), sessionId: input.sessionId, sequence, emittedAt: Date.now(), event }
    }
    const state = this.sessions.get(input.sessionId) ?? { workspacePath: '/workspace', ...(this.defaultModel === undefined ? {} : { model: this.defaultModel }), started: true, status: 'idle' as const }
    this.sessions.set(input.sessionId, state)
    if (input.signal?.aborted === true) {
      yield envelope({ kind: 'turn-end', reason: 'cancelled', detail: 'prompt was cancelled by the caller' })
      return
    }
    if (Buffer.byteLength(input.text) > this.maxPromptBytes) {
      const error = sheError('invalid_request', `Qwen Code prompt exceeds ${String(this.maxPromptBytes)} bytes`, { retryable: false })
      yield envelope({ kind: 'error', error })
      yield envelope({ kind: 'turn-end', reason: 'error', detail: error.message })
      return
    }
    const promptFile = `/tmp/she-qwen-prompt-${randomUUID()}.txt`
    state.status = 'busy'
    try {
      const write = await this.exec({
        command: ['sh', '-lc', 'umask 077; cat > "$1"', 'she-qwen', promptFile],
        cwd: state.workspacePath,
        timeoutMs: 5_000,
        stdin: input.text,
      })
      if (write.exitCode !== 0) throw new Error(write.stderr.trim() || `failed to stage Qwen prompt: exit ${String(write.exitCode)}`)
      const model = input.metadata?.modelId ?? state.model?.modelId
      const args = [
        '--output-format', 'stream-json',
        '--approval-mode', 'yolo',
        '--max-wall-time', `${Math.max(1, Math.ceil(this.promptTimeoutMs / 1_000))}s`,
        ...(model === undefined || model === '' ? [] : ['--model', model]),
        ...(state.started ? ['--resume', input.sessionId] : ['--session-id', input.sessionId]),
      ]
      const result = await this.exec({
        command: [
          'sh', '-lc',
          'export HOME=/home/agent; export PATH="/home/agent/.local/bin:$PATH"; prompt_file="$1"; binary="$2"; shift 2; "$binary" "$@" -p "$(cat "$prompt_file")"; code=$?; rm -f "$prompt_file"; exit $code',
          'she-qwen', promptFile, this.binaryPath, ...args,
        ],
        cwd: state.workspacePath,
        timeoutMs: this.promptTimeoutMs,
      })
      state.started = true
      const parsed = parseQwenStreamJson(result.stdout)
      for (const item of parsed.events) yield envelope(item.event)
      if (parsed.resultError !== undefined) {
        const error = sheError('unavailable', parsed.resultError, { retryable: true })
        yield envelope({ kind: 'error', error })
        yield envelope({ kind: 'turn-end', reason: 'error', detail: error.message })
        state.status = 'failed'
        return
      }
      if (result.timedOut) {
        const error = sheError('timeout', 'Qwen Code prompt timed out', { retryable: true })
        yield envelope({ kind: 'error', error })
        yield envelope({ kind: 'turn-end', reason: 'error', detail: error.message })
        state.status = 'failed'
        return
      }
      if (!parsed.sawResult && result.exitCode !== 0) {
        const error = sheError('unavailable', result.stderr.trim() || `Qwen Code exited ${String(result.exitCode)}`, { retryable: true })
        yield envelope({ kind: 'error', error })
        yield envelope({ kind: 'turn-end', reason: 'error', detail: error.message })
        state.status = 'failed'
        return
      }
      if (!parsed.events.some(item => item.terminal === true)) {
        yield envelope({
          kind: 'turn-end',
          reason: result.exitCode === 0 ? 'completed' : 'error',
          ...(result.exitCode === 0 ? {} : { detail: `Qwen Code exited ${String(result.exitCode)}` }),
        })
      }
      state.status = result.exitCode === 0 ? 'idle' : 'failed'
    } catch (error) {
      const mapped = toSheError(error, 'unavailable')
      yield envelope({ kind: 'error', error: mapped })
      yield envelope({ kind: 'turn-end', reason: 'error', detail: mapped.message })
      state.status = 'failed'
    } finally {
      await this.exec({
        command: ['sh', '-lc', 'rm -f "$1"', 'she-qwen', promptFile],
        cwd: state.workspacePath,
        timeoutMs: 5_000,
      }).catch(() => undefined)
    }
  }

  async cancel(_sessionId: string, _reason?: string): Promise<void> {
    // The first command-runtime implementation cannot kill a broker exec
    // subprocess. The prompt signal is still checked before launch; a future
    // broker streaming-exec API will add cooperative cancellation.
  }

  async status(sessionId: string): Promise<AgentSessionStatus> {
    return { sessionId, state: this.sessions.get(sessionId)?.status ?? 'idle' }
  }

  async dispose(sessionId: string): Promise<void> {
    const state = this.sessions.get(sessionId)
    if (state !== undefined) state.status = 'closed'
  }
}
