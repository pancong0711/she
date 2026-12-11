/** Qwen Code 0.x ACP backend with per-session MCP routing and parallel prompts. */

import { randomUUID } from 'node:crypto'
import {
  AcpProcessTransport,
  AgentEventQueue,
  PromptConcurrencyLimiter,
  RuntimeSessionStore,
  acpPermissionOptionForAnswer,
  acpPermissionOptions,
  mapAcpSessionUpdate,
  mapAcpStopReason,
  objectValue,
  redactSensitiveText,
  sameModel,
  stringValue,
  type AcpPermissionOption,
  type AcpSpawn,
} from '@she/agent-runtime'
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

export type QwenCode0AcpSpawn = AcpSpawn

interface PendingInteraction {
  readonly sessionId: string
  readonly requestId: string | number | null
  readonly options: readonly AcpPermissionOption[]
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
  readonly queue: AgentEventQueue<AgentEvent>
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

/** Long-lived Qwen Code 0.x ACP backend over JSON-RPC/NDJSON stdio. */
export class QwenCode0AcpBackend implements RuntimeBackend {
  private readonly options: QwenCode0AcpBackendOptions
  private readonly sessions = new Map<string, SessionRecord>()
  private readonly activePrompts = new Map<string, ActivePrompt>()
  private readonly pendingInteractions = new Map<string, PendingInteraction>()
  private readonly now: () => number
  private readonly promptTimeoutMs: number
  private readonly controlTimeoutMs: number
  private readonly maxConcurrentPrompts: number
  private readonly sessionStore: RuntimeSessionStore<PersistedQwenSession>
  private readonly toolTokens = new Map<string, string | undefined>()
  private readonly promptLimiter: PromptConcurrencyLimiter
  private readonly transport: AcpProcessTransport
  private mcpServerUrl: string | undefined
  private exitDetail: string | undefined
  private modelCatalog: readonly SessionConfigValue[] | undefined
  private modelCatalogLoading: Promise<void> | undefined

  constructor(options: QwenCode0AcpBackendOptions = {}) {
    this.options = options
    this.now = options.now ?? Date.now
    this.promptTimeoutMs = options.promptTimeoutMs ?? DEFAULT_PROMPT_TIMEOUT_MS
    this.controlTimeoutMs = options.controlTimeoutMs ?? DEFAULT_CONTROL_TIMEOUT_MS
    this.maxConcurrentPrompts = options.maxConcurrentPrompts === undefined
      ? 2
      : Math.max(1, Math.min(32, Math.trunc(options.maxConcurrentPrompts)))
    this.mcpServerUrl = options.mcpServerUrl
    this.sessionStore = new RuntimeSessionStore(options.sessionStatePath)
    this.promptLimiter = new PromptConcurrencyLimiter(this.maxConcurrentPrompts)
    this.transport = new AcpProcessTransport({
      label: 'Qwen ACP',
      binaryPath: options.binaryPath ?? 'qwen',
      args: options.args ?? ['--acp'],
      cwd: options.cwd ?? options.defaultWorkspacePath ?? '/workspace',
      ...(options.env === undefined ? {} : { env: options.env }),
      controlTimeoutMs: this.controlTimeoutMs,
      closeTimeoutMs: options.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS,
      ...(options.spawnImpl === undefined ? {} : { spawnImpl: options.spawnImpl }),
      getSensitiveTokens: () => [...this.toolTokens.keys()],
      onNotification: (method, params) => { this.handleNotification(method, params) },
      onRequest: (id, method, params) => { void this.handleIncomingRequest(id, method, params) },
      onExit: detail => { this.onProcessExit(detail) },
    })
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
      this.modelCatalogLoading ??= this.loadModelCatalog().finally(() => { this.modelCatalogLoading = undefined })
      await this.modelCatalogLoading
    }
    return (this.modelCatalog ?? []).map(item => ({
      providerId: item.providerId,
      modelId: item.modelId,
      name: item.name,
      variants: [],
    }))
  }

  private async loadModelCatalog(): Promise<void> {
    const existing = [...this.sessions.values()][0]
    if (existing !== undefined) {
      this.modelCatalog = modelConfigValues(existing.configOptions)
      return
    }
    const result = await this.request('session/new', {
      cwd: this.options.defaultWorkspacePath ?? '/workspace',
      mcpServers: [],
    })
    const record = objectValue(result)
    if (stringValue(record?.sessionId) === undefined) {
      throw sheError('unavailable', 'Qwen ACP session/new did not return a sessionId')
    }
    const configOptions = Array.isArray(record?.configOptions) ? record.configOptions : []
    this.modelCatalog = modelConfigValues(configOptions)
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
      generation: this.transport.generation,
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
    if (local.generation !== this.transport.generation || !this.transport.isRunning) {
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
    if (local !== undefined && local.generation === this.transport.generation && this.transport.isRunning) {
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
      generation: this.transport.generation,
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
    if (session === undefined || session.generation !== this.transport.generation || !this.transport.isRunning) {
      await this.resumeSession(sessionId)
      session = this.sessions.get(sessionId)
    }
    if (session === undefined) throw sheError('not_found', `session not found: ${sessionId}`)
    if (session.activePrompt !== undefined) throw sheError('conflict', 'session already has an active prompt')
    await this.ensureStarted()
    const release = await this.promptLimiter.acquire()
    try {
      session = this.sessions.get(sessionId)
      if (session === undefined) throw sheError('not_found', `session not found: ${sessionId}`)
      if (session.activePrompt !== undefined) throw sheError('conflict', 'session already has an active prompt')
      if (input.model !== undefined && !sameModel(session.view.model, input.model)) {
        await this.applyModelSelection(sessionId, session.configOptions, input.model)
        session.view = { ...session.view, model: input.model }
        await this.sessionStore.set(sessionId, { view: session.view, configOptions: session.configOptions })
      }
      const queue = new AgentEventQueue<AgentEvent>()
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
        const ending = mapAcpStopReason(record?.stopReason, 'Qwen')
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
    const option = acpPermissionOptionForAnswer(answer, pending.options)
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
    this.promptLimiter.releaseAll()
    for (const sessionId of this.sessions.keys()) this.cancelPendingInteractions(sessionId)
    for (const active of this.activePrompts.values()) active.queue.close()
    this.activePrompts.clear()
    this.sessions.clear()
    await this.transport.close()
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
    return this.transport.ensureStarted()
  }

  private request(method: string, params: unknown, timeoutMs = this.controlTimeoutMs): Promise<unknown> {
    return this.transport.request(method, params, timeoutMs)
  }

  private notify(method: string, params: unknown): Promise<void> {
    return this.transport.notify(method, params)
  }

  private writeMessage(message: unknown): void {
    this.transport.writeMessage(message)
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
    for (const event of mapAcpSessionUpdate(update, toolNameHint)) session.activePrompt?.queue.push(event)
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
    const options = acpPermissionOptions(record?.options)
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
    this.toolTokens.clear()
    this.promptLimiter.releaseAll()
    this.exitDetail = detail
    for (const active of this.activePrompts.values()) {
      active.queue.push({ kind: 'error', error: sheError('unavailable', detail, { retryable: true }) })
      active.queue.push({ kind: 'turn-end', reason: 'error', detail })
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
