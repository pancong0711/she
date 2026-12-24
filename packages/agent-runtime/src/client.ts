/** Host-side HTTP/NDJSON client and SHE AgentAdapter for the runtime sidecar protocol. */

import { randomUUID } from 'node:crypto'
import type { AgentAdapter, AgentHostToolHandler, AgentHostToolRequest } from '@she/agent-sdk'
import {
  makeCapabilitySet,
  sheError,
  type AgentAdapterDescriptor,
  type AgentEvent,
  type AgentEventEnvelope,
  type AgentHealth,
  type AgentInteractionAnswer,
  type AgentModelOptionView,
  type AgentPromptRequest,
  type AgentSessionRef,
  type AgentSessionResumeSpec,
  type AgentSessionSpec,
  type AgentSessionStatus,
  type SheError,
} from '@she/protocol'
import {
  SHE_AGENT_RUNTIME_NDJSON_CONTENT_TYPE,
  SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
  type RuntimeCancelRequest,
  type RuntimeCapabilities,
  type RuntimeEventSubscriptionLine,
  type RuntimeHealth,
  type RuntimeInteractionReplyRequest,
  type RuntimePromptRequest,
  type RuntimeSessionCreateRequest,
  type RuntimeSessionResumeRequest,
  type RuntimeSessionView,
  type RuntimeStreamLine,
  type RuntimeToolReply,
  type RuntimeToolRequest,
} from './protocol.js'

export class RuntimeClientError extends Error {
  readonly code: string
  readonly status: number
  readonly retryable: boolean
  readonly details?: Readonly<Record<string, unknown>>

  constructor(error: SheError, status: number) {
    super(error.message)
    this.name = 'RuntimeClientError'
    this.code = error.code
    this.status = status
    this.retryable = error.retryable
    if (error.details !== undefined) this.details = error.details
  }
}

export interface RuntimeHttpClientOptions {
  readonly baseUrl: string
  readonly fetchImpl?: typeof fetch
  readonly bearerToken?: string
  /** Timeout for control requests; streaming requests are not subject to it. */
  readonly timeoutMs?: number
}

interface RuntimeRequestOptions {
  /**
   * Per-request timeout override. `null` disables the timeout for long-lived
   * streams; the caller's AbortSignal remains authoritative.
   */
  readonly timeoutMs?: number | null
}

interface ResultEnvelope<T> {
  readonly ok: boolean
  readonly value?: T
  readonly error?: SheError
}

function trimBaseUrl(value: string): string {
  return value.replace(/\/+$/, '')
}

function asRuntimeError(error: unknown): SheError {
  if (error instanceof RuntimeClientError) {
    return sheError('unavailable', error.message, { retryable: error.retryable })
  }
  if (typeof error === 'object' && error !== null) {
    const record = error as Record<string, unknown>
    if (typeof record.code === 'string' && typeof record.message === 'string') {
      return sheError(
        ['invalid_request', 'not_found', 'conflict', 'unauthorized', 'forbidden', 'unavailable', 'timeout', 'cancelled', 'protocol_mismatch', 'capability_missing', 'cursor_expired', 'runtime_restarted', 'internal'].includes(record.code)
          ? record.code as SheError['code']
          : 'unavailable',
        record.message,
        { retryable: record.retryable === true },
      )
    }
  }
  return sheError('unavailable', error instanceof Error ? error.message : String(error), { retryable: true })
}

function parseNdjsonLine(line: string): RuntimeStreamLine | undefined {
  const text = line.trim()
  if (text === '') return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
  const record = parsed as Record<string, unknown>
  if (record.type === 'end') return { type: 'end' }
  if (record.type === 'event' && typeof record.event === 'object' && record.event !== null) {
    return { type: 'event', event: record.event as AgentEvent }
  }
  if (record.type === 'tool-request' && typeof record.request === 'object' && record.request !== null) {
    return { type: 'tool-request', request: record.request as RuntimeToolRequest }
  }
  return undefined
}

export class RuntimeHttpClient {
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly bearerToken: string | undefined
  private readonly timeoutMs: number

  constructor(options: RuntimeHttpClientOptions) {
    this.baseUrl = trimBaseUrl(options.baseUrl)
    this.fetchImpl = options.fetchImpl ?? fetch
    this.bearerToken = options.bearerToken
    this.timeoutMs = options.timeoutMs ?? 60_000
  }

  private async request(path: string, init: RequestInit = {}, options: RuntimeRequestOptions = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    if (!headers.has('accept')) headers.set('accept', 'application/json')
    if (init.body !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/json')
    if (this.bearerToken !== undefined && this.bearerToken !== '') headers.set('authorization', `Bearer ${this.bearerToken}`)
    const timeoutMs = options.timeoutMs === undefined ? this.timeoutMs : options.timeoutMs
    const timeout = timeoutMs === null || timeoutMs <= 0 ? undefined : AbortSignal.timeout(timeoutMs)
    const signal = timeout === undefined
      ? init.signal ?? undefined
      : init.signal === undefined || init.signal === null
        ? timeout
        : AbortSignal.any([init.signal, timeout])
    return await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      ...(signal === undefined ? {} : { signal }),
      redirect: 'error',
      headers,
    })
  }

  private async responseJson<T>(response: Response): Promise<T> {
    const body = await response.json().catch(() => undefined) as ResultEnvelope<T> | undefined
    if (!response.ok || body?.ok !== true) {
      const error = body?.error ?? sheError('unavailable', `runtime sidecar HTTP ${String(response.status)}`, { retryable: true })
      throw new RuntimeClientError(error, response.status)
    }
    return body.value as T
  }

  async health(signal?: AbortSignal): Promise<RuntimeHealth> {
    return await this.responseJson<RuntimeHealth>(await this.request('/v1/health', {
      method: 'GET',
      ...(signal === undefined ? {} : { signal }),
    }))
  }

  async capabilities(signal?: AbortSignal): Promise<RuntimeCapabilities> {
    return await this.responseJson<RuntimeCapabilities>(await this.request('/v1/capabilities', {
      method: 'GET',
      ...(signal === undefined ? {} : { signal }),
    }))
  }

  async listModels(signal?: AbortSignal): Promise<readonly AgentModelOptionView[]> {
    return await this.responseJson<readonly AgentModelOptionView[]>(await this.request('/v1/models', {
      method: 'GET',
      ...(signal === undefined ? {} : { signal }),
    }))
  }

  async createSession(input: RuntimeSessionCreateRequest, signal?: AbortSignal): Promise<RuntimeSessionView> {
    return await this.responseJson<RuntimeSessionView>(await this.request('/v1/sessions', {
      method: 'POST',
      body: JSON.stringify(input),
      ...(signal === undefined ? {} : { signal }),
    }))
  }

  async getSession(sessionId: string, signal?: AbortSignal): Promise<RuntimeSessionView> {
    return await this.responseJson<RuntimeSessionView>(await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'GET',
      ...(signal === undefined ? {} : { signal }),
    }))
  }

  async resumeSession(
    sessionId: string,
    input: RuntimeSessionResumeRequest = {},
    signal?: AbortSignal,
  ): Promise<RuntimeSessionView> {
    return await this.responseJson<RuntimeSessionView>(await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}/resume`, {
      method: 'POST',
      body: JSON.stringify(input),
      ...(signal === undefined ? {} : { signal }),
    }))
  }

  async disposeSession(sessionId: string, signal?: AbortSignal): Promise<void> {
    await this.responseJson<null>(await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
      ...(signal === undefined ? {} : { signal }),
    }))
  }

  async cancel(sessionId: string, input: RuntimeCancelRequest = {}, signal?: AbortSignal): Promise<void> {
    await this.responseJson<null>(await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify(input),
      ...(signal === undefined ? {} : { signal }),
    }))
  }

  async replyInteraction(sessionId: string, interactionId: string, input: RuntimeInteractionReplyRequest, signal?: AbortSignal): Promise<void> {
    await this.responseJson<null>(await this.request(
      `/v1/sessions/${encodeURIComponent(sessionId)}/interactions/${encodeURIComponent(interactionId)}`,
      {
        method: 'POST',
        body: JSON.stringify(input),
        ...(signal === undefined ? {} : { signal }),
      },
    ))
  }

  async replyToolRequest(sessionId: string, requestId: string, input: RuntimeToolReply, signal?: AbortSignal): Promise<void> {
    await this.responseJson<null>(await this.request(
      `/v1/sessions/${encodeURIComponent(sessionId)}/tool-requests/${encodeURIComponent(requestId)}`,
      {
        method: 'POST',
        body: JSON.stringify(input),
        ...(signal === undefined ? {} : { signal }),
      },
    ))
  }

  async *prompt(sessionId: string, input: RuntimePromptRequest, signal?: AbortSignal): AsyncIterable<RuntimeStreamLine> {
    const response = await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}/prompt`, {
      method: 'POST',
      body: JSON.stringify(input),
      ...(signal === undefined ? {} : { signal }),
    }, { timeoutMs: null })
    if (!response.ok) {
      const body = await response.json().catch(() => undefined) as ResultEnvelope<unknown> | undefined
      throw new RuntimeClientError(
        body?.error ?? sheError('unavailable', `runtime prompt HTTP ${String(response.status)}`, { retryable: true }),
        response.status,
      )
    }
    if (response.body === null) throw new RuntimeClientError(sheError('unavailable', 'runtime prompt returned no body', { retryable: true }), response.status)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      while (true) {
        const read = await reader.read()
        if (read.done) break
        buffer += decoder.decode(read.value, { stream: true })
        while (true) {
          const newline = buffer.indexOf('\n')
          if (newline < 0) break
          const line = buffer.slice(0, newline)
          buffer = buffer.slice(newline + 1)
          const parsed = parseNdjsonLine(line)
          if (parsed !== undefined) yield parsed
        }
      }
      buffer += decoder.decode()
      const parsed = parseNdjsonLine(buffer)
      if (parsed !== undefined) yield parsed
    } finally {
      reader.releaseLock()
    }
  }

  async *subscribeEvents(sessionId: string, after?: string, signal?: AbortSignal): AsyncIterable<RuntimeEventSubscriptionLine> {
    const query = after === undefined || after === '' ? '' : `?after=${encodeURIComponent(after)}`
    const response = await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}/events${query}`, {
      method: 'GET',
      headers: { accept: SHE_AGENT_RUNTIME_NDJSON_CONTENT_TYPE },
      ...(signal === undefined ? {} : { signal }),
    }, { timeoutMs: null })
    if (!response.ok || response.body === null) {
      throw new RuntimeClientError(sheError('unavailable', `runtime event stream HTTP ${String(response.status)}`, { retryable: true }), response.status)
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      while (true) {
        const read = await reader.read()
        if (read.done) break
        buffer += decoder.decode(read.value, { stream: true })
        while (true) {
          const newline = buffer.indexOf('\n')
          if (newline < 0) break
          const line = buffer.slice(0, newline)
          buffer = buffer.slice(newline + 1)
          const text = line.trim()
          if (text === '') continue
          try {
            const parsed = JSON.parse(text) as unknown
            if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
              const record = parsed as Record<string, unknown>
              if (record.type === 'event' && typeof record.event === 'object' && record.event !== null) {
                yield {
                  type: 'event',
                  ...(typeof record.cursor === 'string' ? { cursor: record.cursor } : {}),
                  event: record.event as AgentEvent,
                }
              }
            }
          } catch {
            continue
          }
        }
      }
    } finally {
      reader.releaseLock()
    }
  }
}

export interface RuntimeHttpAdapterOptions {
  readonly baseUrl: string
  readonly fetchImpl?: typeof fetch
  readonly bearerToken?: string
  readonly promptTimeoutMs?: number
  readonly agentId?: string
  readonly hostTools?: AgentHostToolHandler
  /**
   * While a prompt stream is in flight, poll `/v1/health` at this interval and
   * fence the prompt if the sidecar PID/instance id or the backend transport
   * generation changed. Default 5000ms; 0 disables active generation probing.
   */
  readonly identityProbeIntervalMs?: number
  /** Per-probe timeout. Default 2000ms. */
  readonly identityProbeTimeoutMs?: number
}

export interface RuntimeIdentitySnapshot {
  readonly pid?: number
  readonly instanceId?: string
  readonly startedAt?: number
  readonly transportGeneration?: number
}

function runtimeIdentityOf(health: RuntimeHealth): RuntimeIdentitySnapshot | undefined {
  const snapshot: RuntimeIdentitySnapshot = {
    ...(health.pid === undefined ? {} : { pid: health.pid }),
    ...(health.instanceId === undefined || health.instanceId === '' ? {} : { instanceId: health.instanceId }),
    ...(health.startedAt === undefined ? {} : { startedAt: health.startedAt }),
    ...(health.transportGeneration === undefined ? {} : { transportGeneration: health.transportGeneration }),
  }
  return Object.keys(snapshot).length === 0 ? undefined : snapshot
}

function sameRuntimeIdentity(left: RuntimeIdentitySnapshot, right: RuntimeIdentitySnapshot): boolean {
  if (left.instanceId !== undefined && right.instanceId !== undefined && left.instanceId !== right.instanceId) return false
  if (left.pid !== undefined && right.pid !== undefined && left.pid !== right.pid) return false
  if (left.startedAt !== undefined && right.startedAt !== undefined && left.startedAt !== right.startedAt) return false
  if (left.transportGeneration !== undefined && right.transportGeneration !== undefined
    && left.transportGeneration !== right.transportGeneration) return false
  return true
}

function describeRuntimeIdentityChange(left: RuntimeIdentitySnapshot, right: RuntimeIdentitySnapshot): string {
  const changes: string[] = []
  if (left.instanceId !== undefined && right.instanceId !== undefined && left.instanceId !== right.instanceId) {
    changes.push(`instance ${left.instanceId} -> ${right.instanceId}`)
  }
  if (left.pid !== undefined && right.pid !== undefined && left.pid !== right.pid) {
    changes.push(`pid ${String(left.pid)} -> ${String(right.pid)}`)
  }
  if (left.transportGeneration !== undefined && right.transportGeneration !== undefined
    && left.transportGeneration !== right.transportGeneration) {
    changes.push(`transport generation ${String(left.transportGeneration)} -> ${String(right.transportGeneration)}`)
  }
  return changes.length === 0 ? 'runtime identity changed' : changes.join(', ')
}

export class RuntimeHttpAdapter implements AgentAdapter {
  readonly descriptor: AgentAdapterDescriptor = {
    adapterId: 'she-runtime',
    displayName: 'SHE Agent Runtime',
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
      'agent.interaction.reply',
    ]),
  }

  private readonly client: RuntimeHttpClient
  private readonly promptTimeoutMs: number
  private readonly agentId: string | undefined
  private readonly hostTools: AgentHostToolHandler | undefined
  private readonly identityProbeIntervalMs: number
  private readonly identityProbeTimeoutMs: number
  private lastIdentity: RuntimeIdentitySnapshot | undefined

  constructor(options: RuntimeHttpAdapterOptions) {
    this.client = new RuntimeHttpClient({
      baseUrl: options.baseUrl,
      ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
      ...(options.bearerToken === undefined ? {} : { bearerToken: options.bearerToken }),
    })
    this.promptTimeoutMs = options.promptTimeoutMs ?? 30 * 60_000
    this.agentId = options.agentId
    this.hostTools = options.hostTools
    this.identityProbeIntervalMs = Math.max(0, Math.trunc(options.identityProbeIntervalMs ?? 5_000))
    this.identityProbeTimeoutMs = Math.max(50, Math.trunc(options.identityProbeTimeoutMs ?? 2_000))
  }

  /** Last sidecar identity observed by this adapter, when the runtime reports one. */
  runtimeIdentity(): RuntimeIdentitySnapshot | undefined {
    return this.lastIdentity
  }

  async capabilities(): Promise<RuntimeCapabilities> {
    return await this.client.capabilities()
  }

  async health(): Promise<AgentHealth> {
    try {
      const health = await this.client.health()
      const identity = runtimeIdentityOf(health)
      if (identity !== undefined) this.lastIdentity = identity
      return {
        adapterId: health.adapterId,
        ok: health.ok && health.protocolVersion === SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
        ...(health.version === undefined ? {} : { version: health.version }),
        ...(health.detail === undefined ? {} : { detail: health.detail }),
        checkedAt: health.checkedAt,
        ...(identity?.pid === undefined ? {} : { pid: identity.pid }),
        ...(identity?.instanceId === undefined ? {} : { instanceId: identity.instanceId }),
        ...(identity?.startedAt === undefined ? {} : { startedAt: identity.startedAt }),
        ...(identity?.transportGeneration === undefined ? {} : { transportGeneration: identity.transportGeneration }),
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
    const session = await this.client.createSession({
      sessionKey: spec.sessionKey,
      workspace: spec.workspace,
      ...(spec.model === undefined ? {} : { model: spec.model }),
      ...(spec.agentPreset === undefined ? {} : { agentPreset: spec.agentPreset }),
      ...(spec.allowedTeamTools === undefined ? {} : { allowedTeamTools: spec.allowedTeamTools }),
      ...(spec.metadata === undefined ? {} : { metadata: spec.metadata }),
    })
    return {
      adapterId: this.descriptor.adapterId,
      sessionId: session.sessionId,
      sessionKey: session.sessionKey,
      workspace: session.workspace,
      createdAt: session.createdAt,
    }
  }

  async resumeSession(sessionId: string, spec?: AgentSessionResumeSpec): Promise<AgentSessionRef> {
    const session = await this.client.resumeSession(
      sessionId,
      spec?.allowedTeamTools === undefined ? {} : { allowedTeamTools: spec.allowedTeamTools },
    )
    return {
      adapterId: this.descriptor.adapterId,
      sessionId: session.sessionId,
      sessionKey: session.sessionKey,
      workspace: session.workspace,
      createdAt: session.createdAt,
    }
  }

  async *prompt(input: AgentPromptRequest): AsyncIterable<AgentEventEnvelope> {
    let sequence = 0
    const envelope = (event: AgentEvent): AgentEventEnvelope => {
      sequence += 1
      return {
        eventId: randomUUID(),
        sessionId: input.sessionId,
        sequence,
        emittedAt: Date.now(),
        event,
      }
    }
    const timeout = AbortSignal.timeout(this.promptTimeoutMs)
    const restartAbort = new AbortController()
    const signal = AbortSignal.any([
      ...(input.signal === undefined ? [] : [input.signal]),
      timeout,
      restartAbort.signal,
    ])
    const probeEnabled = this.identityProbeIntervalMs > 0
    let baselineIdentity: RuntimeIdentitySnapshot | undefined
    let restartDetail: string | undefined
    let finished = false
    let probing = false
    const checkIdentity = async (): Promise<boolean> => {
      if (!probeEnabled || finished || restartDetail !== undefined || probing) return restartDetail !== undefined
      probing = true
      try {
        const health = await this.client.health(AbortSignal.timeout(this.identityProbeTimeoutMs))
        if (finished) return restartDetail !== undefined
        const next = runtimeIdentityOf(health)
        if (next === undefined) return false
        if (baselineIdentity === undefined) {
          baselineIdentity = next
          this.lastIdentity = next
          return false
        }
        if (sameRuntimeIdentity(baselineIdentity, next)) return false
        const detail = describeRuntimeIdentityChange(baselineIdentity, next)
        baselineIdentity = next
        this.lastIdentity = next
        restartDetail = `runtime sidecar restarted during prompt (${detail})`
        restartAbort.abort()
        return true
      } catch {
        // A transient health-probe failure must not turn a live stream into a
        // restart; the prompt stream itself remains the primary liveness source.
        return false
      } finally {
        probing = false
      }
    }
    let probeTimer: ReturnType<typeof setInterval> | undefined
    if (probeEnabled) {
      // Seed the baseline before opening the prompt stream so a restart that
      // happens immediately after the stream begins is still observable.
      await checkIdentity()
      probeTimer = setInterval(() => { void checkIdentity() }, this.identityProbeIntervalMs)
      probeTimer.unref?.()
    }
    try {
      for await (const line of this.client.prompt(input.sessionId, {
        promptId: input.promptId,
        text: input.text,
        ...(input.attachments === undefined ? {} : { attachments: input.attachments }),
        ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey }),
        ...(input.model === undefined ? {} : { model: input.model }),
        ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
      }, signal)) {
        if (line.type === 'event') {
          yield envelope(line.event)
          continue
        }
        if (line.type === 'tool-request') {
          await this.answerToolRequest(input, line.request)
          continue
        }
        if (line.type === 'end') return
      }
    } catch (error) {
      if (restartAbort.signal.aborted || restartDetail !== undefined) {
        const detail = restartDetail ?? 'runtime sidecar restarted during prompt'
        const mapped = sheError('runtime_restarted', detail, { retryable: true })
        yield envelope({ kind: 'error', error: mapped })
        yield envelope({ kind: 'turn-end', reason: 'error', detail: mapped.message })
        return
      }
      if (input.signal?.aborted === true) {
        const mapped = sheError('cancelled', 'runtime prompt was cancelled', { retryable: false })
        yield envelope({ kind: 'error', error: mapped })
        yield envelope({ kind: 'turn-end', reason: 'cancelled', detail: mapped.message })
        return
      }
      if (timeout.aborted) {
        const mapped = sheError('timeout', 'runtime prompt timed out', { retryable: true })
        yield envelope({ kind: 'error', error: mapped })
        yield envelope({ kind: 'turn-end', reason: 'error', detail: mapped.message })
        return
      }
      // The stream errored (for example the socket dropped when the sidecar
      // was replaced). Probe once more to distinguish a restart from a plain
      // transport failure before mapping the error.
      if (await checkIdentity() || restartAbort.signal.aborted) {
        const detail = restartDetail ?? 'runtime sidecar restarted during prompt'
        const mapped = sheError('runtime_restarted', detail, { retryable: true })
        yield envelope({ kind: 'error', error: mapped })
        yield envelope({ kind: 'turn-end', reason: 'error', detail: mapped.message })
        return
      }
      const mapped = asRuntimeError(error)
      yield envelope({ kind: 'error', error: mapped })
      yield envelope({ kind: 'turn-end', reason: 'error', detail: mapped.message })
    } finally {
      finished = true
      if (probeTimer !== undefined) clearInterval(probeTimer)
    }
  }

  private async answerToolRequest(input: AgentPromptRequest, request: RuntimeToolRequest): Promise<void> {
    const handler = this.hostTools
    if (handler?.enabled !== true || this.agentId === undefined) {
      await this.client.replyToolRequest(input.sessionId, request.requestId, {
        ok: false,
        error: sheError('forbidden', 'SHE host-mediated tools are not enabled for this agent'),
      }).catch(() => undefined)
      return
    }
    try {
      const toolRequest: AgentHostToolRequest = {
        requestId: request.requestId,
        toolName: request.toolName,
        input: request.input,
      }
      const result = await handler.handleToolRequest(toolRequest, {
        agentId: this.agentId,
        sessionId: input.metadata?.agentSessionId ?? input.sessionId,
        promptId: input.promptId,
        requestId: request.requestId,
        ...(input.metadata?.taskId === undefined ? {} : { taskId: input.metadata.taskId }),
        ...(input.metadata?.topicId === undefined ? {} : { topicId: input.metadata.topicId }),
        ...(input.metadata?.workspaceId === undefined ? {} : { workspaceId: input.metadata.workspaceId }),
      })
      await this.client.replyToolRequest(input.sessionId, request.requestId, { ok: true, result })
    } catch (error) {
      await this.client.replyToolRequest(input.sessionId, request.requestId, {
        ok: false,
        error: asRuntimeError(error),
      }).catch(() => undefined)
    }
  }

  async cancel(sessionId: string, reason?: string): Promise<void> {
    await this.client.cancel(sessionId, reason === undefined ? {} : { reason })
  }

  async status(sessionId: string): Promise<AgentSessionStatus> {
    try {
      const session = await this.client.getSession(sessionId)
      return {
        sessionId,
        state: session.state,
        ...(session.lastActivityAt === undefined ? {} : { lastActivityAt: session.lastActivityAt }),
        ...(session.detail === undefined ? {} : { detail: session.detail }),
      }
    } catch {
      return { sessionId, state: 'idle' }
    }
  }

  async replyInteraction(sessionId: string, interactionId: string, answer: AgentInteractionAnswer): Promise<void> {
    await this.client.replyInteraction(sessionId, interactionId, { answer })
  }

  async dispose(sessionId: string): Promise<void> {
    await this.client.disposeSession(sessionId)
  }
}
