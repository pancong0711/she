/** dsh-web-service HTTP/SSE client and SHE AgentAdapter implementation. */

import { randomUUID } from 'node:crypto'
import type { AgentAdapter } from '@she/agent-sdk'
import type {
  AgentAdapterDescriptor,
  AgentEvent,
  AgentEventEnvelope,
  AgentHealth,
  AgentPromptRequest,
  AgentSessionRef,
  AgentSessionSpec,
  AgentSessionStatus,
  AgentModelOptionView,
  SheError,
} from '@she/protocol'
import { makeCapabilitySet, sheError } from '@she/protocol'

export interface DshWebClientOptions {
  readonly baseUrl: string
  readonly apiPrefix?: string
  readonly fetchImpl?: typeof fetch
  readonly headers?: ConstructorParameters<typeof Headers>[0]
  readonly timeoutMs?: number
}

export interface DshWebSession {
  readonly id: string
  readonly title?: string
  readonly status?: string
  readonly model?: {
    readonly provider?: string
    readonly model?: string
    readonly reasoningEffort?: string
  }
  readonly cwd?: string
  readonly eventCount?: number
}

export interface DshWebHealth {
  readonly name?: string
  readonly version?: string
  readonly status?: string
  readonly standalonePort?: number
  readonly standaloneRunning?: boolean
}

export interface DshWebPromptEvent {
  readonly event: string
  readonly data: string
}

export class DshWebError extends Error {
  readonly code: string
  readonly status: number | undefined

  constructor(code: string, message: string, status?: number) {
    super(message)
    this.name = 'DshWebError'
    this.code = code
    this.status = status
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function errorFromResponse(status: number, payload: unknown): DshWebError {
  const body = asRecord(payload)
  const error = asRecord(body.error)
  const detail = typeof error.message === 'string'
    ? error.message
    : typeof body.error === 'string'
      ? body.error
      : `dsh-web-service HTTP ${String(status)}`
  const code = typeof error.code === 'string'
    ? error.code
    : status === 401
      ? 'unauthorized'
      : status === 404
        ? 'not_found'
        : status === 409
          ? 'conflict'
          : status >= 500
            ? 'unavailable'
            : 'invalid_request'
  return new DshWebError(code, detail, status)
}

function toSheError(error: unknown): SheError {
  if (error instanceof DshWebError) {
    const code = error.code === 'unauthorized'
      ? 'unauthorized'
      : error.code === 'not_found'
        ? 'not_found'
        : error.code === 'cancelled'
          ? 'cancelled'
          : error.code === 'timeout'
            ? 'timeout'
            : error.code === 'invalid_request' || error.code === 'conflict'
              ? 'invalid_request'
              : 'unavailable'
    return sheError(code, error.message, { retryable: error.code === 'unavailable' })
  }
  return sheError('internal', error instanceof Error ? error.message : String(error), { retryable: true })
}

function normalizedSheErrorCode(code: string): 'unauthorized' | 'not_found' | 'cancelled' | 'timeout' | 'invalid_request' | 'unavailable' {
  if (code === 'MISSING_CREDENTIAL' || code === 'unavailable') return 'unavailable'
  if (code === 'unauthorized' || code === 'not_found' || code === 'cancelled' || code === 'timeout' || code === 'invalid_request') return code
  return 'unavailable'
}

function promptEventName(value: string): string {
  return value.trim().toLowerCase()
}

/** Parse one text/event-stream response into named SSE frames. */
export async function* readDshWebSse(response: Response, signal?: AbortSignal): AsyncIterable<DshWebPromptEvent> {
  if (response.body === null) throw new DshWebError('unavailable', 'dsh-web-service returned an empty event stream')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const onAbort = (): void => { void reader.cancel().catch(() => undefined) }
  if (signal?.aborted === true) {
    onAbort()
  } else {
    signal?.addEventListener('abort', onAbort, { once: true })
  }
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      buffer = buffer.replace(/\r\n/g, '\n')
      while (true) {
        const boundary = buffer.indexOf('\n\n')
        if (boundary < 0) break
        const frame = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        let event = 'message'
        const data: string[] = []
        for (const line of frame.split('\n')) {
          if (line === '' || line.startsWith(':')) continue
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
        }
        if (data.length > 0) yield { event, data: data.join('\n') }
      }
    }
    buffer += decoder.decode()
    if (buffer.trim() !== '') {
      let event = 'message'
      const data: string[] = []
      for (const line of buffer.replace(/\r\n/g, '\n').split('\n')) {
        if (line === '' || line.startsWith(':')) continue
        if (line.startsWith('event:')) event = line.slice(6).trim()
        else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
      }
      if (data.length > 0) yield { event, data: data.join('\n') }
    }
  } finally {
    signal?.removeEventListener('abort', onAbort)
    reader.releaseLock()
  }
}

export class DshWebClient {
  private readonly baseUrl: string
  private readonly apiPrefix: string
  private readonly fetchImpl: typeof fetch
  private readonly headers: Headers
  private readonly timeoutMs: number

  constructor(options: DshWebClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.apiPrefix = (options.apiPrefix ?? '/api/v1').replace(/\/+$/, '') || '/api/v1'
    this.fetchImpl = options.fetchImpl ?? fetch
    this.headers = new Headers(options.headers)
    this.timeoutMs = options.timeoutMs ?? 30_000
  }

  private async request(path: string, init: RequestInit = {}, timeoutMs = this.timeoutMs): Promise<Response> {
    const headers = new Headers(this.headers)
    if (init.body !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/json')
    if (!headers.has('accept')) headers.set('accept', 'application/json')
    let response: Response
    try {
      response = await this.fetchImpl(`${this.baseUrl}${this.apiPrefix}${path}`, {
        ...init,
        headers,
        ...(init.signal !== undefined
          ? { signal: init.signal }
          : timeoutMs > 0
            ? { signal: AbortSignal.timeout(timeoutMs) }
            : {}),
      })
    } catch (error) {
      throw new DshWebError('unavailable', error instanceof Error ? error.message : String(error))
    }
    if (!response.ok) {
      const payload = await response.json().catch(() => undefined)
      throw errorFromResponse(response.status, payload)
    }
    return response
  }

  private async json<T>(path: string, init: RequestInit = {}, timeoutMs = this.timeoutMs): Promise<T> {
    const response = await this.request(path, init, timeoutMs)
    const payload = await response.json().catch(() => undefined)
    const body = asRecord(payload)
    if (body.ok === false) throw errorFromResponse(response.status, payload)
    return (body.data ?? payload) as T
  }

  async health(): Promise<DshWebHealth> {
    return await this.json<DshWebHealth>('/system/status', { method: 'GET' }, 5_000)
  }

  async listModels(): Promise<readonly AgentModelOptionView[]> {
    const data = await this.json<{ models?: readonly Record<string, unknown>[] }>('/models')
    const models: AgentModelOptionView[] = []
    for (const item of data.models ?? []) {
      if (typeof item.id !== 'string' || item.id === '') continue
      const provider = typeof item.provider === 'string' && item.provider !== '' ? item.provider : item.id
      const routeId = provider.startsWith('she-proxy-')
        ? provider.slice('she-proxy-'.length)
        : undefined
      models.push({
        ...(routeId === undefined ? {} : { routeId }),
        providerId: provider,
        modelId: item.id,
        variants: [],
        ...(typeof item.name === 'string' && item.name !== '' ? { name: item.name } : {}),
      })
    }
    return models
  }

  async createSession(input: {
    readonly cwd: string
    readonly title?: string
    readonly model?: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }
  }): Promise<DshWebSession> {
    const data = await this.json<{ sessionId?: unknown }>('/sessions', {
      method: 'POST',
      body: JSON.stringify({
        cwd: input.cwd,
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.model === undefined ? {} : {
          provider: input.model.provider,
          model: input.model.model,
          ...(input.model.reasoningEffort === undefined ? {} : { reasoningEffort: input.model.reasoningEffort }),
        }),
      }),
    })
    if (typeof data.sessionId !== 'string' || data.sessionId === '') {
      throw new DshWebError('unavailable', 'dsh-web-service did not return a session id')
    }
    return { id: data.sessionId, ...(input.title === undefined ? {} : { title: input.title }) }
  }

  async updateSessionModel(sessionId: string, model: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }): Promise<void> {
    await this.json(`/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'PUT',
      body: JSON.stringify({
        provider: model.provider,
        model: model.model,
        ...(model.reasoningEffort === undefined ? {} : { reasoningEffort: model.reasoningEffort }),
      }),
    })
  }

  async getSession(sessionId: string): Promise<DshWebSession> {
    const data = await this.json<Record<string, unknown>>(`/sessions/${encodeURIComponent(sessionId)}`)
    if (typeof data.id !== 'string') throw new DshWebError('not_found', `dsh session not found: ${sessionId}`, 404)
    const modelRecord = asRecord(data.model)
    const model: DshWebSession['model'] | undefined = data.model !== undefined && data.model !== null && !Array.isArray(data.model)
      ? {
          ...(typeof modelRecord.provider === 'string' ? { provider: modelRecord.provider } : {}),
          ...(typeof modelRecord.model === 'string' ? { model: modelRecord.model } : {}),
          ...(typeof modelRecord.reasoningEffort === 'string' ? { reasoningEffort: modelRecord.reasoningEffort } : {}),
        }
      : undefined
    return {
      id: data.id,
      ...(typeof data.title === 'string' ? { title: data.title } : {}),
      ...(typeof data.status === 'string' ? { status: data.status } : {}),
      ...(typeof data.cwd === 'string' ? { cwd: data.cwd } : {}),
      ...(typeof data.eventCount === 'number' ? { eventCount: data.eventCount } : {}),
      ...(model === undefined ? {} : { model }),
    }
  }

  async cancel(sessionId: string): Promise<void> {
    await this.json(`/sessions/${encodeURIComponent(sessionId)}/cancel`, { method: 'POST' })
  }

  async promptStream(sessionId: string, prompt: string, options: {
    readonly signal?: AbortSignal
    readonly stallTimeoutMs?: number
  } = {}): Promise<Response> {
    return await this.request(`/sessions/${encodeURIComponent(sessionId)}/prompt-stream`, {
      method: 'POST',
      headers: { accept: 'text/event-stream' },
      body: JSON.stringify({
        prompt,
        ...(options.stallTimeoutMs === undefined ? {} : { stallTimeoutMs: options.stallTimeoutMs }),
      }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    }, options.stallTimeoutMs ?? 0)
  }
}

export interface DshWebAgentAdapterOptions {
  readonly client: DshWebClient
  readonly promptTimeoutMs?: number
}

interface DshTurnReason {
  readonly reason: 'completed' | 'cancelled' | 'error' | 'max-tokens'
  readonly detail?: string
  readonly error?: SheError
}

function turnReason(value: unknown): DshTurnReason {
  if (typeof value === 'string') {
    if (value === 'cancelled' || value === 'interrupted') return { reason: 'cancelled', detail: value }
    if (value === 'max-tokens' || value === 'max_tokens') return { reason: 'max-tokens', detail: value }
    if (value === 'error' || value === 'failed') return { reason: 'error', detail: value }
    return { reason: 'completed' }
  }
  const record = asRecord(value)
  const kind = typeof record.kind === 'string' ? record.kind : typeof record.type === 'string' ? record.type : ''
  const errorRecord = asRecord(record.error)
  const detail = typeof errorRecord.message === 'string'
    ? errorRecord.message
    : typeof record.message === 'string'
      ? record.message
      : typeof record.detail === 'string'
        ? record.detail
        : undefined
  if (kind === 'error' || kind === 'failed') {
    const code = typeof errorRecord.code === 'string' ? errorRecord.code : 'unavailable'
    return {
      reason: 'error',
      ...(detail === undefined ? {} : { detail }),
      error: sheError(
        normalizedSheErrorCode(code),
        detail ?? 'dsh turn failed',
        { retryable: code === 'MISSING_CREDENTIAL' || code === 'unavailable' },
      ),
    }
  }
  if (kind === 'cancelled' || kind === 'interrupted') return { reason: 'cancelled', ...(detail === undefined ? {} : { detail }) }
  if (kind === 'max-tokens' || kind === 'max_tokens') return { reason: 'max-tokens', ...(detail === undefined ? {} : { detail }) }
  return { reason: 'completed', ...(detail === undefined ? {} : { detail }) }
}

function toolStatus(value: unknown): 'started' | 'completed' | 'failed' {
  if (value === 'completed' || value === 'succeeded') return 'completed'
  if (value === 'failed' || value === 'error') return 'failed'
  return 'started'
}

function toolDetail(value: unknown): string | undefined {
  if (typeof value === 'string') return value.slice(0, 2_000)
  if (value === undefined) return undefined
  try {
    return JSON.stringify(value).slice(0, 2_000)
  } catch {
    return String(value).slice(0, 2_000)
  }
}

/** SHE adapter backed by dsh-web-service REST + SSE. */
export class DshWebAgentAdapter implements AgentAdapter {
  readonly descriptor: AgentAdapterDescriptor = {
    adapterId: 'dsh-web',
    displayName: 'dsh web service',
    version: '0.1.0',
    capabilities: makeCapabilitySet([
      'agent.session.create',
      'agent.session.resume',
      'agent.session.dispose',
      'agent.prompt',
      'agent.cancel',
      'agent.event.stream',
      'agent.status',
      'agent.health',
    ]),
  }

  private readonly client: DshWebClient
  private readonly promptTimeoutMs: number

  constructor(options: DshWebAgentAdapterOptions) {
    this.client = options.client
    this.promptTimeoutMs = options.promptTimeoutMs ?? 30 * 60_000
  }

  async health(): Promise<AgentHealth> {
    try {
      const health = await this.client.health()
      return {
        adapterId: this.descriptor.adapterId,
        ok: health.status === undefined || health.status === 'running',
        ...(health.version === undefined ? {} : { version: health.version }),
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
    const cwd = spec.workspace.path?.trim()
    if (cwd === undefined || cwd === '') throw new DshWebError('invalid_request', 'dsh-web-service requires workspace.path')
    const session = await this.client.createSession({
      cwd,
      title: spec.metadata?.title ?? `SHE ${spec.sessionKey}`,
      ...(spec.model === undefined ? {} : {
        model: {
          provider: spec.model.providerId,
          model: spec.model.modelId,
          ...((spec.model.effort ?? spec.model.variant) === undefined
            ? {}
            : { reasoningEffort: spec.model.effort ?? spec.model.variant }),
        },
      }),
    })
    return {
      adapterId: this.descriptor.adapterId,
      sessionId: session.id,
      sessionKey: spec.sessionKey,
      workspace: spec.workspace,
      createdAt: Date.now(),
    }
  }

  async resumeSession(sessionId: string): Promise<AgentSessionRef> {
    const session = await this.client.getSession(sessionId)
    return {
      adapterId: this.descriptor.adapterId,
      sessionId: session.id,
      sessionKey: sessionId,
      workspace: { key: sessionId, ...(session.cwd === undefined ? {} : { path: session.cwd }) },
      createdAt: Date.now(),
    }
  }

  async *prompt(input: AgentPromptRequest): AsyncIterable<AgentEventEnvelope> {
    let sequence = 0
    const nextEvent = (event: AgentEvent): AgentEventEnvelope => {
      sequence += 1
      return { eventId: randomUUID(), sessionId: input.sessionId, sequence, emittedAt: Date.now(), event }
    }
    if (input.signal?.aborted === true) {
      await this.client.cancel(input.sessionId).catch(() => undefined)
      yield nextEvent({ kind: 'turn-end', reason: 'cancelled', detail: 'prompt was cancelled by the caller' })
      return
    }

    let response: Response
    try {
      response = await this.client.promptStream(input.sessionId, input.text, {
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        stallTimeoutMs: this.promptTimeoutMs,
      })
    } catch (error) {
      const mapped = toSheError(error)
      yield nextEvent({ kind: 'error', error: mapped })
      yield nextEvent({ kind: 'turn-end', reason: 'error', detail: mapped.message })
      return
    }

    let terminal = false
    const callerAborted = (): boolean => input.signal?.aborted === true
    const toolNames = new Map<string, string>()
    try {
      for await (const frame of readDshWebSse(response, input.signal)) {
        if (frame.data === '[DONE]') {
          if (!terminal) {
            const error = sheError('unavailable', 'dsh-web-service stream ended without a turn-end event', { retryable: true })
            yield nextEvent({ kind: 'error', error })
            yield nextEvent({ kind: 'turn-end', reason: 'error', detail: error.message })
            terminal = true
          }
          return
        }
        let data: Record<string, unknown>
        try {
          data = asRecord(JSON.parse(frame.data))
        } catch {
          continue
        }
        const event = promptEventName(frame.event)
        if (event === 'connected') continue
        if (event === 'delta') {
          const text = typeof data.delta === 'string' ? data.delta : ''
          if (text !== '') yield nextEvent({ kind: 'text-delta', text })
          continue
        }
        if (event === 'reasoning') {
          const text = typeof data.delta === 'string' ? data.delta : ''
          if (text !== '') yield nextEvent({ kind: 'reasoning-delta', text })
          continue
        }
        if (event === 'tool_call') {
          const id = typeof data.id === 'string' ? data.id : randomUUID()
          const name = typeof data.name === 'string' && data.name !== '' ? data.name : 'tool'
          toolNames.set(id, name)
          const detail = toolDetail(data.arguments)
          yield nextEvent({
            kind: 'tool-call',
            toolName: name,
            status: toolStatus(data.status),
            ...(detail === undefined ? {} : { detail }),
          })
          continue
        }
        if (event === 'tool_result') {
          const id = typeof data.id === 'string' ? data.id : ''
          const detail = toolDetail(data.result)
          yield nextEvent({
            kind: 'tool-call',
            toolName: toolNames.get(id) ?? 'tool',
            status: data.isError === true ? 'failed' : 'completed',
            ...(detail === undefined ? {} : { detail }),
          })
          continue
        }
        if (event === 'usage') {
          const usage = asRecord(data.usage)
          yield nextEvent({
            kind: 'usage',
            ...(typeof usage.inputTokens === 'number' ? { inputTokens: usage.inputTokens } : {}),
            ...(typeof usage.outputTokens === 'number' ? { outputTokens: usage.outputTokens } : {}),
            ...(typeof usage.totalTokens === 'number' ? { totalTokens: usage.totalTokens } : {}),
          })
          continue
        }
        if (event === 'error') {
          const error = sheError('unavailable', typeof data.message === 'string' ? data.message : 'dsh execution error', { retryable: true })
          yield nextEvent({ kind: 'error', error })
          yield nextEvent({ kind: 'turn-end', reason: 'error', detail: error.message })
          terminal = true
          continue
        }
        if (event === 'turn_end') {
          const reason = turnReason(data.reason)
          if (reason.error !== undefined) yield nextEvent({ kind: 'error', error: reason.error })
          yield nextEvent({
            kind: 'turn-end',
            reason: reason.reason,
            ...(reason.detail === undefined ? {} : { detail: reason.detail }),
          })
          terminal = true
          continue
        }
      }
    } catch (error) {
      if (callerAborted()) {
        await this.client.cancel(input.sessionId).catch(() => undefined)
        yield nextEvent({ kind: 'turn-end', reason: 'cancelled', detail: 'prompt was cancelled by the caller' })
        return
      }
      const mapped = toSheError(error)
      yield nextEvent({ kind: 'error', error: mapped })
      yield nextEvent({ kind: 'turn-end', reason: 'error', detail: mapped.message })
      return
    }
    if (!terminal) {
      const error = sheError('unavailable', 'dsh-web-service prompt stream ended unexpectedly', { retryable: true })
      yield nextEvent({ kind: 'error', error })
      yield nextEvent({ kind: 'turn-end', reason: 'error', detail: error.message })
    }
  }

  async cancel(sessionId: string, _reason?: string): Promise<void> {
    await this.client.cancel(sessionId)
  }

  async selectModel(sessionId: string, model: import('@she/protocol').AgentModelRef): Promise<void> {
    await this.client.updateSessionModel(sessionId, {
      provider: model.providerId,
      model: model.modelId,
      ...((model.effort ?? model.variant) === undefined ? {} : { reasoningEffort: model.effort ?? model.variant }),
    })
  }

  async status(sessionId: string): Promise<AgentSessionStatus> {
    try {
      const session = await this.client.getSession(sessionId)
      if (session.status === 'running') return { sessionId, state: 'busy', lastActivityAt: Date.now() }
      return { sessionId, state: 'idle', lastActivityAt: Date.now() }
    } catch (error) {
      if (error instanceof DshWebError && error.code === 'not_found') {
        return { sessionId, state: 'closed', lastActivityAt: Date.now(), detail: error.message }
      }
      return {
        sessionId,
        state: 'failed',
        lastActivityAt: Date.now(),
        detail: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async dispose(_sessionId: string): Promise<void> {
    // dsh-web-service sessions are persistent. Deletion is explicit control-plane policy.
  }
}
