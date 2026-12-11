/** Qwen Code 0.x ACP backend with per-session MCP routing and parallel prompts. */

import { spawn as nodeSpawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { Readable, Writable } from 'node:stream'
import { RuntimeSessionStore, redactSensitiveText } from '@she/agent-runtime'
import type { RuntimeBackend, RuntimeBackendPromptContext } from '@she/agent-runtime/sidecar'
import type {
  RuntimeCapabilities,
  RuntimeHealth,
  RuntimePromptRequest,
  RuntimeSessionCreateRequest,
  RuntimeSessionView,
} from '@she/agent-runtime/protocol'
import { SHE_AGENT_RUNTIME_PROTOCOL_VERSION } from '@she/agent-runtime/protocol'
import {
  inferQwenPermissionAction,
  normalizeQwenPermissionOptions,
  type QwenRawToolCall,
} from '@she/approval/qwen'
import {
  sheError,
  type AgentEvent,
  type AgentInteractionAnswer,
  type AgentModelOptionView,
  type AgentModelRef,
  type SheError,
} from '@she/protocol'

const ACP_PROTOCOL_VERSION = 1
const DEFAULT_CONTROL_TIMEOUT_MS = 60_000
const DEFAULT_PROMPT_TIMEOUT_MS = 30 * 60_000
const DEFAULT_CLOSE_TIMEOUT_MS = 5_000
const MAX_STDERR_BYTES = 8_192

interface AcpProcess {
  readonly stdin: Writable
  readonly stdout: Readable
  readonly stderr: Readable
  on(event: 'error', listener: (error: Error) => void): this
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this
  kill(signal?: NodeJS.Signals | number): boolean
}

export type QwenCode0AcpSpawn = (
  command: string,
  args: readonly string[],
  options: {
    readonly cwd: string
    readonly env: NodeJS.ProcessEnv
    readonly stdio: readonly ['pipe', 'pipe', 'pipe']
  },
) => AcpProcess

interface PendingRequest {
  readonly method: string
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error & { code?: string }) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface PermissionOption {
  readonly optionId: string
  readonly name: string
  readonly kind?: string
}

interface PendingInteraction {
  readonly sessionId: string
  readonly requestId: string | number | null
  readonly options: readonly PermissionOption[]
}

interface SessionConfigValue {
  readonly providerId: string
  readonly modelId: string
  readonly name: string
  readonly value: string
}

interface ActivePrompt {
  readonly input: RuntimePromptRequest
  readonly context: RuntimeBackendPromptContext
  readonly queue: AgentEventQueue
  cancelSent: boolean
}

interface SessionRecord {
  view: RuntimeSessionView
  activePrompt?: ActivePrompt | undefined
  lastActivityAt?: number
  readonly toolNames: Map<string, string>
  readonly configOptions: readonly unknown[]
  readonly generation: number
  toolToken?: string
}

interface PersistedQwenSession {
  readonly view: RuntimeSessionView
  readonly configOptions: readonly unknown[]
}

export interface QwenCode0AcpBackendOptions {
  readonly binaryPath?: string
  readonly args?: readonly string[]
  readonly cwd?: string
  readonly env?: NodeJS.ProcessEnv
  readonly defaultWorkspacePath?: string
  readonly promptTimeoutMs?: number
  readonly controlTimeoutMs?: number
  readonly closeTimeoutMs?: number
  readonly now?: () => number
  readonly adapterVersion?: string
  readonly runtimeVersion?: string
  readonly spawnImpl?: QwenCode0AcpSpawn
  /** Local MCP endpoint exposing SHE Flat Team tools. */
  readonly mcpServerUrl?: string
  readonly enableTeamTools?: boolean
  /** Maximum concurrently running prompts across distinct sessions (default 2). */
  readonly maxConcurrentPrompts?: number
  /** Non-secret sidecar session metadata used to recover after a restart. */
  readonly sessionStatePath?: string
}

class AgentEventQueue implements AsyncIterable<AgentEvent> {
  private readonly values: AgentEvent[] = []
  private readonly waiters: Array<(result: IteratorResult<AgentEvent>) => void> = []
  private closed = false

  push(value: AgentEvent): void {
    if (this.closed) return
    const waiter = this.waiters.shift()
    if (waiter === undefined) this.values.push(value)
    else waiter({ done: false, value })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    while (this.waiters.length > 0) this.waiters.shift()!({ done: true, value: undefined })
  }

  [Symbol.asyncIterator](): AsyncIterator<AgentEvent> {
    return {
      next: async () => {
        const value = this.values.shift()
        if (value !== undefined) return { done: false, value }
        if (this.closed) return { done: true, value: undefined }
        return await new Promise<IteratorResult<AgentEvent>>(resolve => this.waiters.push(resolve))
      },
      return: async () => {
        this.close()
        return { done: true, value: undefined }
      },
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function textValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function asAcpError(error: unknown): Error & { code?: string } {
  if (error instanceof Error) return error as Error & { code?: string }
  return Object.assign(new Error(String(error)), { code: 'unavailable' })
}

function sameModel(left: AgentModelRef | undefined, right: AgentModelRef): boolean {
  if (left === undefined) return false
  return left.providerId === right.providerId
    && left.modelId === right.modelId
    && (left.variant ?? '') === (right.variant ?? '')
    && (left.effort ?? '') === (right.effort ?? '')
}

function parseModelValue(value: string, group?: string): { readonly providerId: string; readonly modelId: string } | undefined {
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  const grouped = /^(.*)\(([^()]+)\)$/.exec(trimmed)
  if (grouped?.[1] !== undefined && grouped[2] !== undefined) {
    return { providerId: grouped[2], modelId: grouped[1] }
  }
  const slash = trimmed.indexOf('/')
  if (slash > 0 && slash < trimmed.length - 1) {
    return { providerId: trimmed.slice(0, slash), modelId: trimmed.slice(slash + 1) }
  }
  return { providerId: group ?? 'qwen', modelId: trimmed }
}

function modelConfigValues(configOptions: readonly unknown[]): readonly SessionConfigValue[] {
  const model = configOptions.flatMap(item => {
    const option = objectValue(item)
    return option !== undefined && option.id === 'model' && option.category === 'model' ? [option] : []
  })[0]
  if (model === undefined || !Array.isArray(model.options)) return []
  const values: SessionConfigValue[] = []
  for (const item of model.options) {
    const record = objectValue(item)
    if (record === undefined) continue
    if (Array.isArray(record.options)) {
      const group = stringValue(record.group)
      for (const nested of record.options) {
        const nestedRecord = objectValue(nested)
        const value = stringValue(nestedRecord?.value)
        const parsed = value === undefined ? undefined : parseModelValue(value, group)
        if (value === undefined || parsed === undefined) continue
        values.push({ ...parsed, name: stringValue(nestedRecord?.name) ?? parsed.modelId, value })
      }
      continue
    }
    const value = stringValue(record.value)
    const parsed = value === undefined ? undefined : parseModelValue(value)
    if (value === undefined || parsed === undefined) continue
    values.push({ ...parsed, name: stringValue(record.name) ?? parsed.modelId, value })
  }
  return values
}

function currentModel(configOptions: readonly unknown[]): AgentModelRef | undefined {
  const model = configOptions.flatMap(item => {
    const option = objectValue(item)
    return option !== undefined && option.id === 'model' && option.category === 'model' ? [option] : []
  })[0]
  const value = stringValue(model?.currentValue)
  if (value === undefined) return undefined
  const parsed = parseModelValue(value)
  return parsed === undefined ? undefined : parsed
}

function mapStopReason(value: unknown): { readonly reason: 'completed' | 'cancelled' | 'error' | 'max-tokens'; readonly detail?: string } {
  const reason = stringValue(value)
  if (reason === 'cancelled') return { reason: 'cancelled' }
  if (reason === 'max_tokens') return { reason: 'max-tokens' }
  if (reason === 'refusal') return { reason: 'error', detail: 'Qwen refused the prompt turn' }
  return { reason: 'completed' }
}

function permissionOptions(value: unknown): readonly PermissionOption[] {
  const raw = Array.isArray(value) ? value : []
  return raw.flatMap(item => {
    const record = objectValue(item)
    const optionId = stringValue(record?.optionId)
    if (optionId === undefined) return []
    return [{
      optionId,
      name: stringValue(record?.name) ?? optionId,
      ...(stringValue(record?.kind) === undefined ? {} : { kind: stringValue(record?.kind)! }),
    }]
  })
}

function permissionOptionForAnswer(answer: AgentInteractionAnswer, options: readonly PermissionOption[]): PermissionOption | undefined {
  const explicit = answer.optionId
  const optionId = Array.isArray(explicit) ? explicit[0] : explicit
  if (typeof optionId === 'string' && optionId !== '') return options.find(option => option.optionId === optionId)
  const decision = answer.decision
  const value = Array.isArray(decision) ? decision[0] : decision
  const denied = value === 'deny' || value === 'reject' || value === 'cancel'
  return denied
    ? options.find(option => /reject|deny|cancel/i.test(`${option.kind ?? ''} ${option.name}`)) ?? options.at(-1)
    : options.find(option => !/reject|deny|cancel/i.test(`${option.kind ?? ''} ${option.name}`)) ?? options[0]
}

function mapSessionUpdate(update: Record<string, unknown>, toolNameHint?: string): readonly AgentEvent[] {
  const kind = stringValue(update.sessionUpdate)
  const content = objectValue(update.content)
  if (kind === 'agent_message_chunk') {
    const text = textValue(content?.text)
    return text === undefined ? [] : [{ kind: 'text-delta', text }]
  }
  if (kind === 'agent_thought_chunk') {
    const text = textValue(content?.text)
    return text === undefined ? [] : [{ kind: 'reasoning-delta', text }]
  }
  if (kind === 'tool_call' || kind === 'tool_call_update') {
    const toolName = stringValue(update.title) ?? stringValue(update.kind) ?? toolNameHint ?? stringValue(update.toolCallId) ?? 'tool'
    const rawStatus = stringValue(update.status)
    const status = rawStatus === 'completed'
      ? 'completed'
      : rawStatus === 'failed' || rawStatus === 'error'
        ? 'failed'
        : 'started'
    return [{ kind: 'tool-call', toolName, status }]
  }
  if (kind === 'usage_update') {
    const used = numberValue(update.used) ?? numberValue(update.totalTokens)
    const inputTokens = numberValue(update.inputTokens ?? update.input_tokens)
    const outputTokens = numberValue(update.outputTokens ?? update.output_tokens)
    if (used === undefined && inputTokens === undefined && outputTokens === undefined) return []
    return [{
      kind: 'usage',
      ...(inputTokens === undefined ? {} : { inputTokens }),
      ...(outputTokens === undefined ? {} : { outputTokens }),
      ...(used === undefined ? {} : { totalTokens: used }),
    }]
  }
  return []
}

/** Long-lived Qwen Code 0.x ACP backend over JSON-RPC/NDJSON stdio. */
export class QwenCode0AcpBackend implements RuntimeBackend {
  private readonly options: QwenCode0AcpBackendOptions
  private readonly sessions = new Map<string, SessionRecord>()
  private readonly activePrompts = new Map<string, ActivePrompt>()
  private readonly pendingRequests = new Map<number, PendingRequest>()
  private readonly pendingInteractions = new Map<string, PendingInteraction>()
  private readonly now: () => number
  private readonly promptTimeoutMs: number
  private readonly controlTimeoutMs: number
  private readonly closeTimeoutMs: number
  private readonly maxConcurrentPrompts: number
  private readonly sessionStore: RuntimeSessionStore<PersistedQwenSession>
  private readonly toolTokens = new Map<string, string | undefined>()
  private readonly auxiliarySessionIds = new Set<string>()
  private activePromptCount = 0
  private readonly promptWaiters: Array<() => void> = []
  private child: AcpProcess | undefined
  private initialized = false
  private generation = 0
  private starting: Promise<void> | undefined
  private nextRequestId = 1
  private stdoutBuffer = ''
  private stderrBuffer = ''
  private mcpServerUrl: string | undefined
  private exitDetail: string | undefined
  private modelCatalog: readonly SessionConfigValue[] | undefined

  constructor(options: QwenCode0AcpBackendOptions = {}) {
    this.options = options
    this.now = options.now ?? Date.now
    this.promptTimeoutMs = options.promptTimeoutMs ?? DEFAULT_PROMPT_TIMEOUT_MS
    this.controlTimeoutMs = options.controlTimeoutMs ?? DEFAULT_CONTROL_TIMEOUT_MS
    this.closeTimeoutMs = options.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS
    this.maxConcurrentPrompts = options.maxConcurrentPrompts === undefined
      ? 2
      : Math.max(1, Math.min(32, Math.trunc(options.maxConcurrentPrompts)))
    this.mcpServerUrl = options.mcpServerUrl
    this.sessionStore = new RuntimeSessionStore(options.sessionStatePath)
  }

  private async acquirePromptSlot(): Promise<() => void> {
    if (this.activePromptCount < this.maxConcurrentPrompts) {
      this.activePromptCount += 1
      return this.promptSlotRelease()
    }
    await new Promise<void>(resolve => { this.promptWaiters.push(resolve) })
    return this.promptSlotRelease()
  }

  private promptSlotRelease(): () => void {
    let released = false
    return () => {
      if (released) return
      released = true
      const next = this.promptWaiters.shift()
      if (next !== undefined) {
        next()
        return
      }
      this.activePromptCount = Math.max(0, this.activePromptCount - 1)
    }
  }

  hasTeamToolToken(sessionToken: string): boolean {
    return this.toolTokens.has(sessionToken)
  }

  private createPendingToolToken(): string | undefined {
    if (this.options.enableTeamTools === false || this.mcpServerUrl === undefined) return undefined
    const token = randomUUID()
    this.toolTokens.set(token, undefined)
    return token
  }

  private revokeToolToken(sessionId: string): void {
    for (const [token, owner] of this.toolTokens) {
      if (owner === sessionId) this.toolTokens.delete(token)
    }
  }

  private releasePromptWaiters(): void {
    const waiters = this.promptWaiters.splice(0)
    this.activePromptCount = 0
    for (const waiter of waiters) waiter()
  }

  capabilities(): RuntimeCapabilities {
    return {
      protocolVersion: SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
      adapterId: 'qwen-code-0',
      displayName: 'Qwen Code 0 (ACP)',
      ...(this.options.runtimeVersion === undefined ? {} : { runtimeVersion: this.options.runtimeVersion }),
      capabilities: [
        'session.create',
        'session.resume',
        'session.dispose',
        'prompt.stream',
        'prompt.cancel',
        ...(this.maxConcurrentPrompts > 1 ? ['prompt.concurrent'] as const : []),
        'interaction.permission',
        'models.list',
        'models.prompt-override',
        ...(this.options.enableTeamTools === false || this.mcpServerUrl === undefined ? [] : ['tools.host-mediated'] as const),
      ],
    }
  }

  async health(): Promise<RuntimeHealth> {
    try {
      await this.ensureStarted()
      return {
        ok: true,
        adapterId: 'qwen-code-0',
        protocolVersion: SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
        ...(this.options.runtimeVersion ?? this.options.adapterVersion) === undefined ? {} : { version: (this.options.runtimeVersion ?? this.options.adapterVersion)! },
        checkedAt: this.now(),
      }
    } catch (error) {
      return {
        ok: false,
        adapterId: 'qwen-code-0',
        protocolVersion: SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
        ...(this.options.runtimeVersion ?? this.options.adapterVersion) === undefined ? {} : { version: (this.options.runtimeVersion ?? this.options.adapterVersion)! },
        detail: this.exitDetail ?? (error instanceof Error ? error.message : String(error)),
        checkedAt: this.now(),
      }
    }
  }

  async listModels(): Promise<readonly AgentModelOptionView[]> {
    await this.ensureStarted()
    if (this.modelCatalog === undefined || this.modelCatalog.length === 0) {
      const existing = [...this.sessions.values()][0]
      if (existing !== undefined) {
        this.modelCatalog = modelConfigValues(existing.configOptions)
      } else {
        const result = await this.request('session/new', {
          cwd: this.options.defaultWorkspacePath ?? '/workspace',
          mcpServers: [],
        })
        const record = objectValue(result)
        const sessionId = stringValue(record?.sessionId)
        if (sessionId !== undefined) this.auxiliarySessionIds.add(sessionId)
        const configOptions = Array.isArray(record?.configOptions) ? record.configOptions : []
        this.modelCatalog = modelConfigValues(configOptions)
      }
    }
    return (this.modelCatalog ?? []).map(item => ({
      providerId: item.providerId,
      modelId: item.modelId,
      name: item.name,
      variants: [],
    }))
  }

  async createSession(input: RuntimeSessionCreateRequest): Promise<RuntimeSessionView> {
    const cwd = input.workspace.path
    if (cwd === undefined || cwd.trim() === '') throw sheError('invalid_request', 'Qwen Code ACP requires workspace.path')
    await this.ensureStarted()
    const pendingToolToken = this.createPendingToolToken()
    let result: unknown
    try {
      result = await this.request('session/new', {
        cwd,
        mcpServers: this.mcpServers(pendingToolToken),
      })
    } catch (error) {
      if (pendingToolToken !== undefined) this.toolTokens.delete(pendingToolToken)
      throw error
    }
    const record = objectValue(result)
    const sessionId = stringValue(record?.sessionId)
    if (sessionId === undefined) {
      if (pendingToolToken !== undefined) this.toolTokens.delete(pendingToolToken)
      throw sheError('unavailable', 'Qwen ACP session/new did not return a sessionId')
    }
    if (pendingToolToken !== undefined) this.toolTokens.set(pendingToolToken, sessionId)
    const configOptions = Array.isArray(record?.configOptions) ? record.configOptions : []
    this.modelCatalog = modelConfigValues(configOptions)
    const selectedModel = input.model ?? currentModel(configOptions)
    if (input.model !== undefined) {
      try {
        await this.applyModelSelection(sessionId, configOptions, input.model)
      } catch (error) {
        this.revokeToolToken(sessionId)
        throw error
      }
    }
    const view: RuntimeSessionView = {
      sessionId,
      sessionKey: input.sessionKey,
      workspace: { ...input.workspace, path: cwd },
      state: 'ready',
      createdAt: this.now(),
      ...(selectedModel === undefined ? {} : { model: selectedModel }),
    }
    this.sessions.set(sessionId, {
      view,
      toolNames: new Map(),
      configOptions,
      generation: this.generation,
      ...(pendingToolToken === undefined ? {} : { toolToken: pendingToolToken }),
    })
    await this.sessionStore.set(sessionId, { view, configOptions })
    return view
  }

  async getSession(sessionId: string): Promise<RuntimeSessionView | undefined> {
    const local = this.sessions.get(sessionId)
    if (local === undefined) {
      if (await this.sessionStore.get(sessionId) === undefined) return undefined
      return await this.resumeSession(sessionId).catch(() => undefined)
    }
    if (local.generation !== this.generation || this.child === undefined) {
      return await this.resumeSession(sessionId).catch(() => undefined)
    }
    return {
      ...local.view,
      state: local.activePrompt === undefined ? 'idle' : 'busy',
      ...(local.lastActivityAt === undefined ? {} : { lastActivityAt: local.lastActivityAt }),
    }
  }

  async resumeSession(sessionId: string): Promise<RuntimeSessionView> {
    const local = this.sessions.get(sessionId)
    if (local !== undefined && local.generation === this.generation && this.child !== undefined) {
      return { ...local.view, state: local.activePrompt === undefined ? 'idle' : 'busy' }
    }
    const persisted = await this.sessionStore.get(sessionId)
    const priorView = local?.view ?? persisted?.view
    const priorConfigOptions = local?.configOptions ?? persisted?.configOptions ?? []
    const cwd = priorView?.workspace.path ?? this.options.defaultWorkspacePath ?? '/workspace'
    await this.ensureStarted()
    this.revokeToolToken(sessionId)
    const pendingToolToken = this.createPendingToolToken()
    let result: unknown
    try {
      result = await this.request('session/load', { sessionId, cwd, mcpServers: this.mcpServers(pendingToolToken) })
    } catch (error) {
      if (pendingToolToken !== undefined) this.toolTokens.delete(pendingToolToken)
      if ((error as { code?: string }).code === 'not_found') await this.sessionStore.delete(sessionId)
      throw error
    }
    const record = objectValue(result)
    const now = this.now()
    const configOptions = Array.isArray(record?.configOptions) ? record.configOptions : priorConfigOptions
    const view: RuntimeSessionView = {
      sessionId: stringValue(record?.sessionId) ?? sessionId,
      sessionKey: priorView?.sessionKey ?? sessionId,
      workspace: priorView?.workspace ?? { key: sessionId, path: cwd },
      state: 'idle',
      createdAt: priorView?.createdAt ?? now,
      lastActivityAt: now,
      ...(currentModel(configOptions) ?? priorView?.model) === undefined
        ? {}
        : { model: currentModel(configOptions) ?? priorView?.model! },
    }
    if (pendingToolToken !== undefined) this.toolTokens.set(pendingToolToken, view.sessionId)
    this.modelCatalog = modelConfigValues(configOptions)
    this.sessions.set(view.sessionId, {
      view,
      lastActivityAt: now,
      toolNames: new Map(),
      configOptions,
      generation: this.generation,
      ...(pendingToolToken === undefined ? {} : { toolToken: pendingToolToken }),
    })
    await this.sessionStore.set(view.sessionId, { view, configOptions })
    return view
  }

  async disposeSession(sessionId: string): Promise<void> {
    const local = this.sessions.get(sessionId)
    if (local?.activePrompt !== undefined) await this.cancel(sessionId, 'session disposed')
    this.cancelPendingInteractions(sessionId)
    this.revokeToolToken(sessionId)
    this.sessions.delete(sessionId)
    await this.sessionStore.delete(sessionId)
  }

  async *prompt(sessionId: string, input: RuntimePromptRequest, context: RuntimeBackendPromptContext): AsyncIterable<AgentEvent> {
    let session = this.sessions.get(sessionId)
    if (session === undefined || session.generation !== this.generation || this.child === undefined) {
      await this.resumeSession(sessionId)
      session = this.sessions.get(sessionId)
    }
    if (session === undefined) throw sheError('not_found', `session not found: ${sessionId}`)
    if (session.activePrompt !== undefined) throw sheError('conflict', 'session already has an active prompt')
    await this.ensureStarted()
    const release = await this.acquirePromptSlot()
    try {
      session = this.sessions.get(sessionId)
      if (session === undefined) throw sheError('not_found', `session not found: ${sessionId}`)
      if (session.activePrompt !== undefined) throw sheError('conflict', 'session already has an active prompt')
      if (input.model !== undefined && !sameModel(session.view.model, input.model)) {
        await this.applyModelSelection(sessionId, session.configOptions, input.model)
        session.view = { ...session.view, model: input.model }
        await this.sessionStore.set(sessionId, { view: session.view, configOptions: session.configOptions })
      }
      const queue = new AgentEventQueue()
      const active: ActivePrompt = { input, context, queue, cancelSent: false }
      session.activePrompt = active
      session.lastActivityAt = this.now()
      this.activePrompts.set(sessionId, active)
      const onAbort = (): void => { void this.cancel(sessionId, 'prompt was cancelled by the caller') }
      context.signal.addEventListener('abort', onAbort, { once: true })
      if (context.signal.aborted) onAbort()
      const prompt = this.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: input.text }],
      }, this.promptTimeoutMs)
      void prompt.then(result => {
        const record = objectValue(result)
        const ending = mapStopReason(record?.stopReason)
        if (ending.reason === 'error') {
          queue.push({ kind: 'error', error: sheError('unavailable', ending.detail ?? 'Qwen prompt failed', { retryable: false }) })
        }
        queue.push({
          kind: 'turn-end',
          reason: ending.reason,
          ...(ending.detail === undefined
            ? (ending.reason === 'cancelled' && active.cancelSent ? { detail: 'prompt was cancelled by the caller' } : {})
            : { detail: ending.detail }),
        })
      }).catch(error => {
        if (active.cancelSent) {
          queue.push({ kind: 'turn-end', reason: 'cancelled', detail: 'prompt was cancelled by the caller' })
          return
        }
        const mapped = this.toError(error)
        queue.push({ kind: 'error', error: mapped })
        queue.push({ kind: 'turn-end', reason: 'error', detail: mapped.message })
      }).finally(() => queue.close())
      try {
        for await (const event of queue) {
          session.lastActivityAt = this.now()
          yield event
        }
      } finally {
        context.signal.removeEventListener('abort', onAbort)
        session.activePrompt = undefined
        this.activePrompts.delete(sessionId)
        this.cancelPendingInteractions(sessionId)
      }
    } finally {
      release()
    }
  }

  async cancel(sessionId: string, _reason?: string): Promise<void> {
    const session = this.sessions.get(sessionId)
    const active = session?.activePrompt
    this.cancelPendingInteractions(sessionId)
    if (active === undefined || active.cancelSent) return
    active.cancelSent = true
    await this.notify('session/cancel', { sessionId }).catch(() => undefined)
  }

  async replyInteraction(sessionId: string, interactionId: string, answer: AgentInteractionAnswer): Promise<void> {
    const pending = this.pendingInteractions.get(interactionId)
    if (pending === undefined || pending.sessionId !== sessionId) throw sheError('not_found', `permission request not found: ${interactionId}`)
    const option = permissionOptionForAnswer(answer, pending.options)
    if (option === undefined) throw sheError('invalid_request', 'no matching permission option')
    this.pendingInteractions.delete(interactionId)
    this.writeMessage({
      jsonrpc: '2.0',
      id: pending.requestId,
      result: { outcome: { outcome: 'selected', optionId: option.optionId } },
    })
  }

  async close(): Promise<void> {
    this.toolTokens.clear()
    this.releasePromptWaiters()
    for (const sessionId of this.sessions.keys()) this.cancelPendingInteractions(sessionId)
    for (const active of this.activePrompts.values()) active.queue.close()
    this.activePrompts.clear()
    this.auxiliarySessionIds.clear()
    this.sessions.clear()
    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timer)
      pending.reject(Object.assign(new Error('Qwen ACP backend closed'), { code: 'cancelled' }))
    }
    this.pendingRequests.clear()
    const child = this.child
    this.child = undefined
    this.initialized = false
    this.starting = undefined
    if (child !== undefined) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, this.closeTimeoutMs)
        const done = (): void => { clearTimeout(timer); resolve() }
        child.once?.('exit', done)
        try { child.kill('SIGTERM') } catch { done() }
      })
    }
  }

  /** Called by the sidecar once the local Team MCP listener is ready. */
  setTeamMcpServerUrl(mcpServerUrl: string | undefined): void {
    this.mcpServerUrl = mcpServerUrl
  }

  /** Route an MCP tool call to the active prompt bound to this session token. */
  async callTeamTool(
    sessionToken: string,
    toolName: string,
    input: Readonly<Record<string, unknown>>,
  ): Promise<unknown> {
    if (!this.toolTokens.has(sessionToken)) throw sheError('forbidden', 'Qwen team tool session token is invalid')
    const sessionId = this.toolTokens.get(sessionToken)
    if (sessionId === undefined) {
      throw sheError('conflict', 'Qwen team tool session token is not bound to a session yet')
    }
    const active = this.activePrompts.get(sessionId)
    if (active === undefined) {
      throw sheError('conflict', `Qwen team tool request has no active prompt for session ${sessionId}`)
    }
    return await active.context.requestTool(toolName, input)
  }

  private mcpServers(sessionToken: string | undefined): readonly Record<string, unknown>[] {
    if (this.options.enableTeamTools === false || this.mcpServerUrl === undefined || sessionToken === undefined) return []
    return [{
      name: 'she_team',
      type: 'http',
      url: this.mcpServerUrl,
      headers: [{ name: 'Authorization', value: `Bearer ${sessionToken}` }],
    }]
  }

  private async applyModelSelection(sessionId: string, configOptions: readonly unknown[], model: AgentModelRef): Promise<void> {
    const match = modelConfigValues(configOptions).find(item => item.providerId === model.providerId && item.modelId === model.modelId)
      ?? modelConfigValues(configOptions).find(item => item.modelId === model.modelId)
    if (match === undefined) throw sheError('invalid_request', `Qwen model is not available: ${model.providerId}/${model.modelId}`)
    await this.request('session/set_config_option', {
      sessionId,
      configId: 'model',
      value: match.value,
    })
  }

  private ensureStarted(): Promise<void> {
    if (this.child !== undefined && this.initialized) return Promise.resolve()
    if (this.starting !== undefined) return this.starting
    this.starting = this.start().finally(() => { this.starting = undefined })
    return this.starting
  }

  private async start(): Promise<void> {
    const binary = this.options.binaryPath ?? 'qwen'
    const args = [...(this.options.args ?? ['--acp'])]
    const spawnImpl = this.options.spawnImpl ?? ((command, spawnArgs, options) => nodeSpawn(command, [...spawnArgs], {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    }) as unknown as AcpProcess)
    let child: AcpProcess
    try {
      child = spawnImpl(binary, args, {
        cwd: this.options.cwd ?? this.options.defaultWorkspacePath ?? '/workspace',
        env: this.options.env ?? process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      throw sheError('unavailable', error instanceof Error ? error.message : String(error), { retryable: true })
    }
    this.child = child
    this.exitDetail = undefined
    this.stdoutBuffer = ''
    this.stderrBuffer = ''
    child.stdout.on('data', chunk => { this.onStdout(String(chunk)) })
    child.stderr.on('data', chunk => {
      this.stderrBuffer = `${this.stderrBuffer}${String(chunk)}`.slice(-MAX_STDERR_BYTES)
    })
    child.on('error', error => { this.onProcessExit(`Qwen ACP process error: ${error.message}`) })
    child.on('exit', (code, signal) => { this.onProcessExit(`Qwen ACP exited (code=${String(code)}, signal=${String(signal)})`) })
    try {
      await this.requestNow('initialize', {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          auth: { terminal: false },
        },
        clientInfo: { name: 'she-agent-runtime', version: '0.1.0' },
      }, this.controlTimeoutMs)
      this.initialized = true
      this.generation += 1
    } catch (error) {
      if (this.child === child) {
        this.child = undefined
        try { child.kill('SIGTERM') } catch { /* process already exited */ }
      }
      throw error
    }
  }

  private request(method: string, params: unknown, timeoutMs = this.controlTimeoutMs): Promise<unknown> {
    return this.ensureStarted().then(async () => await this.requestNow(method, params, timeoutMs))
  }

  private requestNow(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const child = this.child
    if (child === undefined) return Promise.reject(sheError('unavailable', 'Qwen ACP process is not running', { retryable: true }))
    const id = this.nextRequestId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id)
        reject(sheError('timeout', `Qwen ACP request timed out: ${method}`, { retryable: true }))
      }, timeoutMs)
      this.pendingRequests.set(id, { method, resolve, reject, timer })
      try {
        this.writeMessage({ jsonrpc: '2.0', id, method, params })
      } catch (error) {
        clearTimeout(timer)
        this.pendingRequests.delete(id)
        reject(asAcpError(error))
      }
    })
  }

  private notify(method: string, params: unknown): Promise<void> {
    try {
      this.writeMessage({ jsonrpc: '2.0', method, params })
      return Promise.resolve()
    } catch (error) {
      return Promise.reject(asAcpError(error))
    }
  }

  private writeMessage(message: unknown): void {
    const child = this.child
    if (child === undefined) throw Object.assign(new Error('Qwen ACP process is not running'), { code: 'unavailable' })
    child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  private onStdout(chunk: string): void {
    this.stdoutBuffer += chunk
    while (true) {
      const newline = this.stdoutBuffer.indexOf('\n')
      if (newline < 0) break
      const line = this.stdoutBuffer.slice(0, newline).trim()
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1)
      if (line === '') continue
      let parsed: unknown
      try {
        parsed = JSON.parse(line) as unknown
      } catch {
        continue
      }
      this.handleAcpMessage(parsed)
    }
  }

  private handleAcpMessage(message: unknown): void {
    if (Array.isArray(message)) {
      for (const item of message) this.handleAcpMessage(item)
      return
    }
    const record = objectValue(message)
    if (record === undefined) return
    const method = stringValue(record.method)
    if (method !== undefined) {
      if (record.id !== undefined) void this.handleIncomingRequest(record.id, method, record.params)
      else this.handleNotification(method, record.params)
      return
    }
    if (typeof record.id === 'number') {
      const pending = this.pendingRequests.get(record.id)
      if (pending === undefined) return
      clearTimeout(pending.timer)
      this.pendingRequests.delete(record.id)
      if (isRecord(record.error)) {
        const rawCode = record.error.code
        const message = stringValue(record.error.message) ?? `Qwen ACP ${pending.method} failed`
        const mappedCode = rawCode === -32601
          ? 'capability_missing'
          : /auth|authentication/i.test(message)
            ? 'unauthorized'
            : 'unavailable'
        pending.reject(Object.assign(new Error(message), { code: mappedCode, data: record.error.data }))
      } else {
        pending.resolve(record.result)
      }
    }
  }

  private handleNotification(method: string, params: unknown): void {
    if (method !== 'session/update') return
    const record = objectValue(params)
    const sessionId = stringValue(record?.sessionId)
    const update = objectValue(record?.update)
    if (sessionId === undefined || update === undefined) return
    const session = this.sessions.get(sessionId)
    if (session === undefined) return
    session.lastActivityAt = this.now()
    const toolCallId = stringValue(update.toolCallId)
    if (stringValue(update.sessionUpdate) === 'tool_call' && toolCallId !== undefined) {
      const toolName = stringValue(update.title) ?? stringValue(update.kind)
      if (toolName !== undefined) session.toolNames.set(toolCallId, toolName)
    }
    const toolNameHint = toolCallId === undefined ? undefined : session.toolNames.get(toolCallId)
    for (const event of mapSessionUpdate(update, toolNameHint)) session.activePrompt?.queue.push(event)
  }

  private async handleIncomingRequest(id: unknown, method: string, params: unknown): Promise<void> {
    if (typeof id !== 'string' && typeof id !== 'number' && id !== null) return
    if (method !== 'session/request_permission') {
      this.writeMessage({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } })
      return
    }
    const record = objectValue(params)
    const sessionId = stringValue(record?.sessionId)
    const session = sessionId === undefined ? undefined : this.sessions.get(sessionId)
    if (sessionId === undefined || session === undefined || session.activePrompt === undefined) {
      this.writeMessage({ jsonrpc: '2.0', id, result: { outcome: { outcome: 'cancelled' } } })
      return
    }
    const options = permissionOptions(record?.options)
    const toolCall = objectValue(record?.toolCall)
    const rawToolCall: QwenRawToolCall = {
      ...(stringValue(toolCall?.title) === undefined ? {} : { title: stringValue(toolCall?.title)! }),
      ...(stringValue(toolCall?.kind) === undefined ? {} : { kind: stringValue(toolCall?.kind)! }),
      ...(toolCall?.rawInput === undefined ? {} : { rawInput: toolCall.rawInput }),
      ...(toolCall?.input === undefined ? {} : { input: toolCall.input }),
    }
    const action = inferQwenPermissionAction(rawToolCall)
    const interactionId = String(id)
    this.pendingInteractions.set(interactionId, { sessionId, requestId: id, options })
    session.activePrompt.queue.push({
      kind: 'permission-request',
      requestId: interactionId,
      toolName: action.toolName,
      ...(rawToolCall.kind === undefined ? {} : { toolKind: rawToolCall.kind }),
      runtimeId: 'qwen-code-0',
      action,
      options: normalizeQwenPermissionOptions(options),
    })
  }

  private cancelPendingInteractions(sessionId: string): void {
    for (const [interactionId, pending] of this.pendingInteractions) {
      if (pending.sessionId !== sessionId) continue
      this.pendingInteractions.delete(interactionId)
      this.writeMessage({ jsonrpc: '2.0', id: pending.requestId, result: { outcome: { outcome: 'cancelled' } } })
    }
  }

  private onProcessExit(detail: string): void {
    if (this.child === undefined) return
    const sessionTokens = [...this.toolTokens.keys()]
    this.child = undefined
    this.toolTokens.clear()
    this.releasePromptWaiters()
    this.initialized = false
    this.exitDetail = redactSensitiveText(
      this.stderrBuffer.trim() === '' ? detail : `${detail}: ${this.stderrBuffer.trim()}`,
      sessionTokens,
    )
    for (const [id, pending] of this.pendingRequests) {
      clearTimeout(pending.timer)
      pending.reject(Object.assign(new Error(this.exitDetail), { code: 'unavailable' }))
      this.pendingRequests.delete(id)
    }
    for (const active of this.activePrompts.values()) {
      active.queue.push({ kind: 'error', error: sheError('unavailable', this.exitDetail, { retryable: true }) })
      active.queue.push({ kind: 'turn-end', reason: 'error', detail: this.exitDetail })
      active.queue.close()
    }
  }

  private toError(error: unknown): SheError {
    if (typeof error === 'object' && error !== null) {
      const record = error as Record<string, unknown>
      if (typeof record.code === 'string' && typeof record.message === 'string') {
        return sheError(
          ['invalid_request', 'not_found', 'conflict', 'unauthorized', 'forbidden', 'unavailable', 'timeout', 'cancelled', 'protocol_mismatch', 'capability_missing', 'cursor_expired', 'internal'].includes(record.code)
            ? record.code as SheError['code']
            : 'unavailable',
          redactSensitiveText(record.message, [...this.toolTokens.keys()]),
          { retryable: record.retryable === true },
        )
      }
    }
    return sheError('unavailable', redactSensitiveText(error instanceof Error ? error.message : String(error), [...this.toolTokens.keys()]), { retryable: true })
  }
}
