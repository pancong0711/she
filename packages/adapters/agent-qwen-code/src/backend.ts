/** Qwen Code 0.x daemon backend implementing the shared SHE Agent Runtime backend contract. */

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
  sheError,
  type AgentEvent,
  type AgentInteractionAnswer,
  type AgentModelOptionView,
  type AgentModelRef,
  type SheError,
} from '@she/protocol'
import {
  inferQwenPermissionAction,
  normalizeQwenPermissionOptions,
  type QwenRawToolCall,
} from '@she/approval/qwen'

interface SessionRecord {
  view: RuntimeSessionView
  clientId?: string | undefined
  activePromptId?: string | undefined
  activeAbort?: AbortController | undefined
  pendingPermission?: {
    readonly requestId: string
    readonly options: readonly QwenPermissionOption[]
  } | undefined
  /** Successful permission replies retained briefly for idempotent retries. */
  completedPermissions?: Map<string, string> | undefined
}

interface QwenPermissionOption {
  readonly optionId: string
  readonly name: string
  readonly kind?: string
}

interface QwenDaemonEvent {
  readonly id?: number
  readonly v?: number
  readonly type: string
  readonly data: Record<string, unknown>
}

export interface QwenCode0DaemonBackendOptions {
  readonly baseUrl: string
  readonly bearerToken?: string
  readonly fetchImpl?: typeof fetch
  readonly promptTimeoutMs?: number
  readonly now?: () => number
  readonly adapterVersion?: string
  readonly runtimeVersion?: string
  /** Local MCP endpoint that exposes SHE team tools. */
  readonly mcpServerUrl?: string
  readonly enableTeamTools?: boolean
  /** Non-secret sidecar session metadata used to recover after a restart. */
  readonly sessionStatePath?: string
}

interface PersistedQwenSession {
  readonly view: RuntimeSessionView
  readonly clientId?: string
}

const PROMPT_TIMEOUT_MS = 30 * 60_000

function sameModel(left: AgentModelRef | undefined, right: AgentModelRef): boolean {
  if (left === undefined) return false
  return left.providerId === right.providerId
    && left.modelId === right.modelId
    && (left.variant ?? '') === (right.variant ?? '')
    && (left.effort ?? '') === (right.effort ?? '')
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function permissionOptions(data: Record<string, unknown>): readonly QwenPermissionOption[] {
  const raw = Array.isArray(data.options) ? data.options : []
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


function permissionOptionForAnswer(answer: AgentInteractionAnswer, options: readonly QwenPermissionOption[]): QwenPermissionOption | undefined {
  const explicit = answer.optionId
  const optionId = Array.isArray(explicit) ? explicit[0] : explicit
  if (typeof optionId === 'string' && optionId !== '') {
    return options.find(option => option.optionId === optionId)
  }
  const decision = answer.decision
  const value = Array.isArray(decision) ? decision[0] : decision
  if (value === 'deny' || value === 'reject') {
    return options.find(option => /reject|deny|cancel/i.test(`${option.kind ?? ''} ${option.name}`)) ?? options.at(-1)
  }
  return options.find(option => !/reject|deny|cancel/i.test(`${option.kind ?? ''} ${option.name}`)) ?? options[0]
}

function turnEndReason(stopReason: string | undefined): 'completed' | 'cancelled' | 'error' | 'max-tokens' {
  if (stopReason === 'cancelled') return 'cancelled'
  if (stopReason === 'max_tokens') return 'max-tokens'
  if (stopReason === 'refusal') return 'error'
  return 'completed'
}

function mapSessionUpdate(update: Record<string, unknown>): AgentEvent | undefined {
  const kind = stringValue(update.sessionUpdate)
  const content = objectValue(update.content)
  if (kind === 'agent_message_chunk') {
    const text = stringValue(content?.text)
    return text === undefined ? undefined : { kind: 'text-delta', text }
  }
  if (kind === 'agent_thought_chunk') {
    const text = stringValue(content?.text)
    return text === undefined ? undefined : { kind: 'reasoning-delta', text }
  }
  if (kind === 'tool_call' || kind === 'tool_call_update') {
    const toolName = stringValue(update.title) ?? stringValue(update.kind) ?? 'tool'
    const toolCallId = stringValue(update.toolCallId)
    const rawStatus = stringValue(update.status)
    const status = rawStatus === 'completed' ? 'completed' : rawStatus === 'failed' || rawStatus === 'error' ? 'failed' : 'started'
    return { kind: 'tool-call', toolName, status, ...(toolCallId === undefined ? {} : { toolCallId }) }
  }
  if (kind === 'usage_update') {
    const inputTokens = numberValue(update.inputTokens ?? update.input_tokens)
    const outputTokens = numberValue(update.outputTokens ?? update.output_tokens)
    const totalTokens = numberValue(update.totalTokens ?? update.total_tokens)
    if (inputTokens === undefined && outputTokens === undefined && totalTokens === undefined) return undefined
    return {
      kind: 'usage',
      ...(inputTokens === undefined ? {} : { inputTokens }),
      ...(outputTokens === undefined ? {} : { outputTokens }),
      ...(totalTokens === undefined ? {} : { totalTokens }),
    }
  }
  return undefined
}

function parseSseData(lines: readonly string[]): string | undefined {
  const values = lines.flatMap(line => line.startsWith('data:') ? [line.slice(5).trimStart()] : [])
  return values.length === 0 ? undefined : values.join('\n')
}

/** Qwen Code 0.29.x `qwen serve` backend over HTTP + SSE. */
export class QwenCode0DaemonBackend implements RuntimeBackend {
  private readonly options: QwenCode0DaemonBackendOptions
  private readonly sessions = new Map<string, SessionRecord>()
  private readonly activePrompts = new Map<string, RuntimeBackendPromptContext>()
  private readonly sessionStore: RuntimeSessionStore<PersistedQwenSession>
  private mcpServerUrl: string | undefined
  private mcpAuthToken: string | undefined
  private teamToolsReady = false
  private teamToolsDetail: string | undefined
  private warmSessionId: string | undefined
  private warmClientId: string | undefined
  private readonly now: () => number
  private readonly promptTimeoutMs: number
  private promptTail: Promise<void> = Promise.resolve()

  constructor(options: QwenCode0DaemonBackendOptions) {
    this.options = { ...options, baseUrl: options.baseUrl.replace(/\/+$/, '') }
    this.now = options.now ?? Date.now
    this.promptTimeoutMs = options.promptTimeoutMs ?? PROMPT_TIMEOUT_MS
    this.mcpServerUrl = options.mcpServerUrl
    this.sessionStore = new RuntimeSessionStore(options.sessionStatePath)
  }

  private async acquirePromptLock(): Promise<() => void> {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const previous = this.promptTail
    this.promptTail = previous.then(() => gate)
    await previous
    return release
  }

  private async restoreSession(sessionId: string): Promise<SessionRecord | undefined> {
    const local = this.sessions.get(sessionId)
    if (local !== undefined) return local
    const persisted = await this.sessionStore.get(sessionId)
    if (persisted === undefined) return undefined
    const restored: SessionRecord = {
      view: persisted.view,
      ...(persisted.clientId === undefined ? {} : { clientId: persisted.clientId }),
    }
    this.sessions.set(sessionId, restored)
    return restored
  }

  private headers(contentType = false): Record<string, string> {
    return {
      accept: contentType ? 'application/json' : 'text/event-stream',
      ...(contentType ? { 'content-type': 'application/json' } : {}),
      ...(this.options.bearerToken === undefined || this.options.bearerToken === ''
        ? {}
        : { authorization: `Bearer ${this.options.bearerToken}` }),
    }
  }

  private async delay(ms: number): Promise<void> {
    await new Promise(resolvePromise => setTimeout(resolvePromise, ms))
  }

  private async fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const fetchImpl = this.options.fetchImpl ?? fetch
    try {
      return await fetchImpl(`${this.options.baseUrl}${path}`, {
        ...init,
        headers: { ...this.headers(init.body !== undefined), ...(init.headers ?? {}) },
        redirect: 'error',
        signal: init.signal ?? AbortSignal.timeout(30_000),
      })
    } catch (error) {
      throw sheError('unavailable', error instanceof Error ? error.message : String(error), { retryable: true })
    }
  }

  private async json<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await this.fetch(path, init)
    if (!response.ok) {
      const body = await response.json().catch(() => undefined) as Record<string, unknown> | undefined
      const message = stringValue(body?.error) ?? stringValue(body?.message) ?? `Qwen daemon HTTP ${String(response.status)}`
      throw sheError(response.status === 404 ? 'not_found' : response.status === 401 ? 'unauthorized' : 'unavailable', message, {
        retryable: response.status >= 500,
      })
    }
    if (response.status === 204) return null as T
    return await response.json() as T
  }

  capabilities(): RuntimeCapabilities {
    return {
      protocolVersion: SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
      adapterId: 'qwen-code-0',
      displayName: 'Qwen Code 0',
      ...(this.options.runtimeVersion === undefined ? {} : { runtimeVersion: this.options.runtimeVersion }),
      capabilities: [
        'session.create',
        'session.resume',
        'session.dispose',
        'prompt.stream',
        'prompt.cancel',
        'events.live',
        'events.replay',
        'interaction.permission',
        'models.list',
        'models.prompt-override',
        ...(this.options.enableTeamTools === false || this.mcpServerUrl === undefined || !this.teamToolsReady
          ? []
          : ['tools.host-mediated'] as const),
      ],
    }
  }

  async health(): Promise<RuntimeHealth> {
    try {
      const response = await this.fetch('/health')
      const body = await response.json().catch(() => undefined) as Record<string, unknown> | undefined
      return {
        ok: response.ok && body?.status === 'ok',
        adapterId: 'qwen-code-0',
        protocolVersion: SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
        ...(this.options.adapterVersion === undefined ? {} : { version: this.options.adapterVersion }),
        ...(response.ok && body?.status === 'ok'
          ? (this.teamToolsDetail === undefined ? {} : { detail: this.teamToolsDetail })
          : { detail: stringValue(body?.reason) ?? `Qwen daemon HTTP ${String(response.status)}` }),
        checkedAt: this.now(),
      }
    } catch (error) {
      return {
        ok: false,
        adapterId: 'qwen-code-0',
        protocolVersion: SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
        detail: redactSensitiveText(error instanceof Error ? error.message : String(error), this.mcpAuthToken === undefined ? [] : [this.mcpAuthToken]),
        checkedAt: this.now(),
      }
    }
  }

  async listModels(): Promise<readonly AgentModelOptionView[]> {
    const body = await this.json<{ readonly providers?: readonly Record<string, unknown>[] }>('/workspace/providers')
    const models: AgentModelOptionView[] = []
    for (const provider of body.providers ?? []) {
      const authType = stringValue(provider.authType) ?? 'qwen'
      const rows = Array.isArray(provider.models) ? provider.models : []
      for (const item of rows) {
        const record = objectValue(item)
        const modelId = stringValue(record?.modelId)
        if (modelId === undefined) continue
        models.push({
          providerId: authType,
          modelId,
          ...(stringValue(record?.name) === undefined ? {} : { name: stringValue(record?.name)! }),
          variants: [],
        })
      }
    }
    return models
  }

  async createSession(input: RuntimeSessionCreateRequest): Promise<RuntimeSessionView> {
    const cwd = input.workspace.path
    if (cwd === undefined || cwd.trim() === '') throw sheError('invalid_request', 'Qwen Code daemon requires workspace.path')
    const body = await this.json<{ readonly sessionId?: unknown; readonly workspaceCwd?: unknown; readonly clientId?: unknown }>('/session', {
      method: 'POST',
      body: JSON.stringify({ cwd }),
    })
    const sessionId = stringValue(body.sessionId)
    if (sessionId === undefined) throw sheError('unavailable', 'Qwen daemon session response has no sessionId')
    const clientId = stringValue(body.clientId)
    if (input.model !== undefined) {
      try {
        await this.json(`/session/${encodeURIComponent(sessionId)}/model`, {
          method: 'POST',
          body: JSON.stringify({ modelId: input.model.modelId, providerId: input.model.providerId }),
        })
      } catch (error) {
        await this.json(`/session/${encodeURIComponent(sessionId)}`, { method: 'DELETE' }).catch(() => undefined)
        throw error
      }
    }
    const view: RuntimeSessionView = {
      sessionId,
      sessionKey: input.sessionKey,
      workspace: { ...input.workspace, path: stringValue(body.workspaceCwd) ?? cwd },
      state: 'ready',
      createdAt: this.now(),
      ...(input.model === undefined ? {} : { model: input.model }),
    }
    const record: SessionRecord = {
      view,
      ...(clientId === undefined ? {} : { clientId }),
    }
    this.sessions.set(sessionId, record)
    await this.sessionStore.set(sessionId, { view, ...(clientId === undefined ? {} : { clientId }) })
    if (this.options.enableTeamTools !== false && this.mcpServerUrl !== undefined && !this.teamToolsReady) {
      await this.configureTeamTools()
    }
    return view
  }

  async getSession(sessionId: string): Promise<RuntimeSessionView | undefined> {
    const local = await this.restoreSession(sessionId)
    if (local === undefined) return undefined
    try {
      const status = await this.json<Record<string, unknown>>(`/session/${encodeURIComponent(sessionId)}/status`)
      return {
        ...local.view,
        state: status.hasActivePrompt === true ? 'busy' : 'idle',
        lastActivityAt: this.now(),
      }
    } catch {
      return local.view
    }
  }

  async resumeSession(sessionId: string): Promise<RuntimeSessionView> {
    const local = await this.restoreSession(sessionId)
    if (local === undefined) throw sheError('not_found', `session not found: ${sessionId}`)
    const loaded = await this.json<{ readonly clientId?: unknown }>(`/session/${encodeURIComponent(sessionId)}/load`, {
      method: 'POST',
      body: JSON.stringify({ cwd: local.view.workspace.path }),
    })
    const clientId = stringValue(loaded.clientId) ?? local.clientId
    if (clientId !== undefined) local.clientId = clientId
    await this.sessionStore.set(sessionId, {
      view: local.view,
      ...(clientId === undefined ? {} : { clientId }),
    })
    return { ...local.view, state: 'idle', lastActivityAt: this.now() }
  }

  async disposeSession(sessionId: string): Promise<void> {
    // Qwen returns a transient 500 while a cancelled session is being
    // archived. Retry briefly so teardown does not surface a false failure.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        await this.json(`/session/${encodeURIComponent(sessionId)}`, { method: 'DELETE' })
        break
      } catch (error) {
        const record = typeof error === 'object' && error !== null ? error as Record<string, unknown> : undefined
        const code = typeof record?.code === 'string' ? record.code : undefined
        const message = typeof record?.message === 'string' ? record.message : String(error)
        if (code === 'not_found') break
        if (/being archived or unarchived/i.test(message) && attempt < 9) {
          await this.delay(250)
          continue
        }
        throw error
      }
    }
    this.sessions.delete(sessionId)
    await this.sessionStore.delete(sessionId)
  }

  async *prompt(sessionId: string, input: RuntimePromptRequest, context: RuntimeBackendPromptContext): AsyncIterable<AgentEvent> {
    // Qwen's workspace-level MCP bridge has no per-session routing metadata.
    // Serialize prompts so a team tool call always belongs to the only active
    // prompt instead of leaking into another session's agent/topic context.
    const release = await this.acquirePromptLock()
    try {
      const session = await this.restoreSession(sessionId)
      if (session === undefined) throw sheError('not_found', `session not found: ${sessionId}`)
      if (session.activePromptId !== undefined) throw sheError('conflict', 'session already has an active prompt')
      if (input.model !== undefined && !sameModel(session.view.model, input.model)) {
        await this.json(`/session/${encodeURIComponent(sessionId)}/model`, {
          method: 'POST',
          body: JSON.stringify({ modelId: input.model.modelId, providerId: input.model.providerId }),
        })
        session.view = { ...session.view, model: input.model }
        await this.sessionStore.set(sessionId, {
          view: session.view,
          ...(session.clientId === undefined ? {} : { clientId: session.clientId }),
        })
      }
      const abort = new AbortController()
      session.activeAbort = abort
      this.activePrompts.set(sessionId, context)
      const onAbort = (): void => { abort.abort() }
      context.signal.addEventListener('abort', onAbort, { once: true })
      try {
        const admitted = await this.json<{ readonly promptId?: unknown; readonly lastEventId?: unknown }>(
          `/session/${encodeURIComponent(sessionId)}/prompt`,
          {
            method: 'POST',
            signal: abort.signal,
            body: JSON.stringify({
              prompt: [{ type: 'text', text: input.text }],
              ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey }),
            }),
          },
        )
        const promptId = stringValue(admitted.promptId)
        if (promptId === undefined) throw sheError('unavailable', 'Qwen daemon prompt response has no promptId')
        session.activePromptId = promptId
        const lastEventId = numberValue(admitted.lastEventId) ?? 0
        yield* this.streamPrompt(session, promptId, lastEventId, abort.signal)
      } catch (error) {
        if (abort.signal.aborted) {
          yield { kind: 'turn-end', reason: 'cancelled', detail: 'prompt was cancelled by the caller' }
          return
        }
        const mapped = this.toError(error)
        yield { kind: 'error', error: mapped }
        yield { kind: 'turn-end', reason: 'error', detail: mapped.message }
      } finally {
        this.activePrompts.delete(sessionId)
        context.signal.removeEventListener('abort', onAbort)
        session.activePromptId = undefined
        session.activeAbort = undefined
      }
    } finally {
      release()
    }
  }

  private async *streamPrompt(session: SessionRecord, promptId: string, lastEventId: number, signal: AbortSignal): AsyncIterable<AgentEvent> {
    const response = await this.fetch(`/session/${encodeURIComponent(session.view.sessionId)}/events`, {
      method: 'GET',
      signal,
      headers: {
        'last-event-id': String(lastEventId),
        accept: 'text/event-stream',
      },
    })
    if (!response.ok || response.body === null) throw sheError('unavailable', `Qwen event stream HTTP ${String(response.status)}`, { retryable: true })
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let dataLines: string[] = []
    let terminal = false
    try {
      while (!terminal) {
        const read = await reader.read()
        if (read.done) break
        buffer += decoder.decode(read.value, { stream: true })
        while (true) {
          const newline = buffer.indexOf('\n')
          if (newline < 0) break
          const line = buffer.slice(0, newline).replace(/\r$/, '')
          buffer = buffer.slice(newline + 1)
          if (line === '') {
            const data = parseSseData(dataLines)
            dataLines = []
            if (data === undefined) continue
            let envelope: QwenDaemonEvent
            try {
              const parsed = JSON.parse(data) as unknown
              const record = objectValue(parsed)
              if (record === undefined || typeof record.type !== 'string') continue
              envelope = record as unknown as QwenDaemonEvent
            } catch {
              continue
            }
            for (const event of this.mapEnvelope(session, promptId, envelope)) {
              yield event
              if (event.kind === 'turn-end') terminal = true
            }
            continue
          }
          if (line.startsWith('data:')) dataLines.push(line)
        }
      }
    } finally {
      reader.releaseLock()
    }
    if (!terminal) yield { kind: 'turn-end', reason: 'error', detail: 'Qwen event stream ended before terminal event' }
  }

  private *mapEnvelope(session: SessionRecord, promptId: string, envelope: QwenDaemonEvent): Iterable<AgentEvent> {
    if (envelope.type === 'session_update') {
      // Real qwen serve envelopes wrap the ACP session update one level deeper
      // (`data.update.sessionUpdate`). Older/mock daemons used the update
      // fields directly on `data`, so accept both shapes.
      const payload = objectValue(envelope.data)
      const update = objectValue(payload?.update) ?? payload
      const event = update === undefined ? undefined : mapSessionUpdate(update)
      if (event !== undefined) yield event
      return
    }
    if (envelope.type === 'permission_request') {
      const requestId = stringValue(envelope.data.requestId)
      if (requestId === undefined) return
      const options = permissionOptions(envelope.data)
      session.pendingPermission = { requestId, options }
      const toolCall = objectValue(envelope.data.toolCall)
      const toolMeta = objectValue(toolCall?._meta)
      const requestMeta = objectValue(envelope.data._meta)
      const meta = toolMeta === undefined && requestMeta === undefined
        ? undefined
        : { ...(toolMeta ?? {}), ...(requestMeta ?? {}) }
      const rawToolCall: QwenRawToolCall = {
        ...(stringValue(toolCall?.title) === undefined ? {} : { title: stringValue(toolCall?.title)! }),
        ...(stringValue(toolCall?.kind) === undefined ? {} : { kind: stringValue(toolCall?.kind)! }),
        ...(stringValue(toolCall?.name) === undefined ? {} : { name: stringValue(toolCall?.name)! }),
        ...(meta === undefined ? {} : { _meta: meta }),
        ...(toolCall?.rawInput === undefined ? {} : { rawInput: toolCall.rawInput }),
        ...(toolCall?.input === undefined ? {} : { input: toolCall.input }),
        ...(toolCall?.content === undefined ? {} : { content: toolCall.content }),
      }
      const action = inferQwenPermissionAction(rawToolCall)
      const normalizedOptions = normalizeQwenPermissionOptions(options)
      yield {
        kind: 'permission-request',
        requestId,
        toolName: action.toolName,
        ...(rawToolCall.kind === undefined ? {} : { toolKind: rawToolCall.kind }),
        runtimeId: 'qwen-code-0',
        action,
        options: normalizedOptions,
      }
      return
    }
    if (envelope.type === 'turn_complete') {
      const eventPromptId = stringValue(envelope.data.promptId)
      if (eventPromptId !== undefined && eventPromptId !== promptId) return
      yield { kind: 'turn-end', reason: turnEndReason(stringValue(envelope.data.stopReason)) }
      return
    }
    if (envelope.type === 'turn_error') {
      const eventPromptId = stringValue(envelope.data.promptId)
      if (eventPromptId !== undefined && eventPromptId !== promptId) return
      const message = stringValue(envelope.data.message) ?? 'Qwen turn failed'
      const code = stringValue(envelope.data.code)
      const error = sheError(code?.includes('deadline') ? 'timeout' : 'unavailable', message, { retryable: true })
      yield { kind: 'error', error }
      yield { kind: 'turn-end', reason: 'error', detail: message }
      return
    }
    if (envelope.type === 'session_died' || envelope.type === 'stream_error' || envelope.type === 'client_evicted') {
      const message = envelope.type === 'client_evicted' ? 'Qwen event stream client was evicted' : `Qwen session event: ${envelope.type}`
      const error = sheError('unavailable', message, { retryable: true })
      yield { kind: 'error', error }
      yield { kind: 'turn-end', reason: 'error', detail: message }
    }
  }

  async cancel(sessionId: string, _reason?: string): Promise<void> {
    const session = this.sessions.get(sessionId)
    session?.activeAbort?.abort()
    await this.json(`/session/${encodeURIComponent(sessionId)}/cancel`, { method: 'POST', body: '{}' }).catch(() => undefined)
  }

  async replyInteraction(sessionId: string, interactionId: string, answer: AgentInteractionAnswer): Promise<void> {
    const session = this.sessions.get(sessionId)
    if (session === undefined) throw sheError('not_found', `session not found: ${sessionId}`)
    const explicit = answer.optionId
    const explicitOptionId = Array.isArray(explicit) ? explicit[0] : explicit
    const completedOptionId = session.completedPermissions?.get(interactionId)
    if (completedOptionId !== undefined) {
      if (typeof explicitOptionId === 'string' && explicitOptionId === completedOptionId) return
      throw sheError('conflict', `permission request already answered: ${interactionId}`)
    }
    const pending = session.pendingPermission
    if (pending === undefined || pending.requestId !== interactionId) throw sheError('not_found', `permission request not found: ${interactionId}`)
    const option = permissionOptionForAnswer(answer, pending.options)
    if (option === undefined) throw sheError('invalid_request', 'no matching permission option')
    await this.json(`/session/${encodeURIComponent(sessionId)}/permission/${encodeURIComponent(interactionId)}`, {
      method: 'POST',
      body: JSON.stringify({ outcome: { outcome: 'selected', optionId: option.optionId } }),
    })
    session.pendingPermission = undefined
    const completed = session.completedPermissions ?? new Map<string, string>()
    completed.set(interactionId, option.optionId)
    while (completed.size > 100) {
      const oldest = completed.keys().next().value
      if (oldest === undefined) break
      completed.delete(oldest)
    }
    session.completedPermissions = completed
  }

  async close(): Promise<void> {
    for (const session of this.sessions.values()) session.activeAbort?.abort()
    if (this.warmSessionId !== undefined) {
      await this.disposeSession(this.warmSessionId).catch(() => undefined)
      this.warmSessionId = undefined
      this.warmClientId = undefined
    }
    this.activePrompts.clear()
    this.sessions.clear()
  }

  /** Called by the sidecar once its local MCP listener is ready. */
  setTeamMcpServerUrl(mcpServerUrl: string | undefined, authToken?: string): void {
    this.mcpServerUrl = mcpServerUrl
    this.mcpAuthToken = authToken
    this.teamToolsReady = false
    this.teamToolsDetail = undefined
  }

  /**
   * Register the workspace-level SHE MCP server before the sidecar advertises
   * Team tools. Qwen 0.x exposes a workspace mutation endpoint, so this does
   * not need to be duplicated (and silently ignored) per session.
   */
  async configureTeamTools(): Promise<{ readonly ok: boolean; readonly detail?: string }> {
    if (this.options.enableTeamTools === false || this.mcpServerUrl === undefined) {
      this.teamToolsReady = false
      this.teamToolsDetail = undefined
      return { ok: false, detail: 'Team MCP tools are disabled' }
    }
    try {
      // Qwen only exposes the live ACP child after at least one session has
      // been created. Keep one warm session so workspace-level MCP mutation is
      // available at sidecar startup and Team tools can be advertised before
      // the first user session.
      if (this.sessions.size === 0 && this.warmSessionId === undefined) {
        const warm = await this.json<{ readonly sessionId?: unknown; readonly clientId?: unknown }>('/session', {
          method: 'POST',
          body: JSON.stringify({ cwd: '/workspace' }),
        })
        const warmSessionId = stringValue(warm.sessionId)
        if (warmSessionId === undefined) throw sheError('unavailable', 'Qwen warm session response has no sessionId')
        this.warmSessionId = warmSessionId
        this.warmClientId = stringValue(warm.clientId)
      }
      const clientId = this.warmClientId ?? [...this.sessions.values()].find(session => session.clientId !== undefined)?.clientId
      if (clientId === undefined) throw sheError('unavailable', 'Qwen daemon did not provide an MCP client id')
      const separator = this.mcpServerUrl.includes('?') ? '&' : '?'
      const mcpUrl = this.mcpAuthToken === undefined || this.mcpAuthToken === ''
        ? this.mcpServerUrl
        : `${this.mcpServerUrl}${separator}token=${encodeURIComponent(this.mcpAuthToken)}`
      await this.json('/workspace/mcp/servers', {
        method: 'POST',
        headers: { 'x-qwen-client-id': clientId },
        body: JSON.stringify({
          name: 'she_team',
          // Qwen strips security-sensitive fields such as `headers` from
          // runtime MCP mutations. The sidecar token therefore travels as an
          // unguessable URL query parameter and is verified by the MCP server.
          config: { httpUrl: mcpUrl },
        }),
      })
      // The warm ACP child snapshots its model tool catalog when it starts.
      // Close it after the runtime MCP overlay is registered so the next real
      // session boots a fresh child with Team tools available to the model.
      if (this.sessions.size === 0 && this.warmSessionId !== undefined) {
        await this.json(`/session/${encodeURIComponent(this.warmSessionId)}`, { method: 'DELETE' }).catch(() => undefined)
        this.warmSessionId = undefined
        this.warmClientId = undefined
      }
      this.teamToolsReady = true
      this.teamToolsDetail = undefined
      return { ok: true }
    } catch (error) {
      this.teamToolsReady = false
      this.teamToolsDetail = `Team MCP registration failed: ${error instanceof Error ? error.message : String(error)}`
      return { ok: false, detail: this.teamToolsDetail }
    }
  }

  /** Route a Qwen-hosted MCP tool call into the active host prompt context. */
  async callTeamTool(toolName: string, input: Readonly<Record<string, unknown>>): Promise<unknown> {
    const active = [...this.activePrompts.values()]
    if (active.length !== 1 || active[0] === undefined) {
      throw sheError('conflict', 'Qwen team tool request is ambiguous: exactly one active prompt is required')
    }
    return await active[0].requestTool(toolName, input)
  }

  private toError(error: unknown): SheError {
    if (typeof error === 'object' && error !== null) {
      const record = error as Record<string, unknown>
      if (typeof record.code === 'string' && typeof record.message === 'string') {
        return sheError(
          ['invalid_request', 'not_found', 'conflict', 'unauthorized', 'forbidden', 'unavailable', 'timeout', 'cancelled', 'protocol_mismatch', 'capability_missing', 'cursor_expired', 'runtime_restarted', 'internal'].includes(record.code)
            ? record.code as SheError['code']
            : 'unavailable',
          redactSensitiveText(record.message, this.mcpAuthToken === undefined ? [] : [this.mcpAuthToken]),
          { retryable: record.retryable === true },
        )
      }
    }
    return sheError('unavailable', redactSensitiveText(error instanceof Error ? error.message : String(error), this.mcpAuthToken === undefined ? [] : [this.mcpAuthToken]), { retryable: true })
  }
}
