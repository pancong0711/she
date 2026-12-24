/** Sandbox-side HTTP/NDJSON sidecar implementing the SHE Agent Runtime protocol. */

import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  sheError,
  type AgentEvent,
  type AgentInteractionAnswer,
  type AgentModelOptionView,
  type SheError,
} from '@she/protocol'
import {
  SHE_AGENT_RUNTIME_NDJSON_CONTENT_TYPE,
  SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
  type RuntimeCapabilities,
  type RuntimeEventSubscriptionLine,
  type RuntimeHealth,
  type RuntimePromptRequest,
  type RuntimeSessionCreateRequest,
  type RuntimeSessionResumeRequest,
  type RuntimeSessionView,
  type RuntimeStreamLine,
  type RuntimeToolReply,
  type RuntimeToolRequest,
} from './protocol.js'

const MAX_BODY_BYTES = 1024 * 1024
const DEFAULT_TOOL_REQUEST_TIMEOUT_MS = 60_000

export interface RuntimeBackendPromptContext {
  /** Ask the SHE host to execute one host-mediated tool call. */
  requestTool(toolName: string, input: Readonly<Record<string, unknown>>): Promise<unknown>
  /** Aborted when the HTTP prompt stream disconnects or is cancelled. */
  readonly signal: AbortSignal
}

/** Minimal backend contract every runtime sidecar implements. */
export interface RuntimeBackend {
  capabilities(): Promise<RuntimeCapabilities> | RuntimeCapabilities
  health(): Promise<RuntimeHealth> | RuntimeHealth
  listModels?(): Promise<readonly AgentModelOptionView[]>
  createSession(input: RuntimeSessionCreateRequest): Promise<RuntimeSessionView>
  getSession(sessionId: string): Promise<RuntimeSessionView | undefined>
  resumeSession(sessionId: string, input?: RuntimeSessionResumeRequest): Promise<RuntimeSessionView>
  disposeSession(sessionId: string): Promise<void>
  prompt(sessionId: string, input: RuntimePromptRequest, context: RuntimeBackendPromptContext): AsyncIterable<AgentEvent>
  cancel(sessionId: string, reason?: string): Promise<void>
  replyInteraction?(sessionId: string, interactionId: string, answer: AgentInteractionAnswer): Promise<void>
  subscribeEvents?(sessionId: string, after?: string): AsyncIterable<RuntimeEventSubscriptionLine>
  /** Optional runtime-specific resource cleanup. */
  close?(): Promise<void>
}

export interface RuntimeSidecarServerOptions {
  readonly backend: RuntimeBackend
  readonly bearerToken?: string
  readonly maxBodyBytes?: number
  readonly toolRequestTimeoutMs?: number
  readonly now?: () => number
}

interface PendingToolRequest {
  readonly sessionId: string
  readonly resolve: (result: unknown) => void
  readonly reject: (error: Error & { code?: string }) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface ActivePrompt {
  readonly controller: AbortController
}

interface ResultEnvelope<T> {
  readonly ok: true
  readonly value: T
}

interface ErrorEnvelope {
  readonly ok: false
  readonly error: SheError
}

function writeJson(response: ServerResponse, status: number, body: ResultEnvelope<unknown> | ErrorEnvelope): void {
  const text = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(text)),
  })
  response.end(text)
}

function ok<T>(value: T): ResultEnvelope<T> {
  return { ok: true, value }
}

function errorStatus(error: SheError): number {
  if (error.code === 'invalid_request') return 400
  if (error.code === 'unauthorized') return 401
  if (error.code === 'forbidden') return 403
  if (error.code === 'not_found') return 404
  if (error.code === 'conflict') return 409
  if (error.code === 'timeout') return 504
  if (error.code === 'capability_missing') return 501
  return 500
}

function asSheError(error: unknown): SheError {
  if (typeof error === 'object' && error !== null) {
    const record = error as Record<string, unknown>
    if (typeof record.code === 'string' && typeof record.message === 'string') {
      return sheError(
        ['invalid_request', 'not_found', 'conflict', 'unauthorized', 'forbidden', 'unavailable', 'timeout', 'cancelled', 'protocol_mismatch', 'capability_missing', 'cursor_expired', 'runtime_restarted', 'internal'].includes(record.code)
          ? record.code as SheError['code']
          : 'internal',
        record.message,
        { retryable: record.retryable === true },
      )
    }
  }
  return sheError('internal', error instanceof Error ? error.message : String(error), { retryable: false })
}

async function readBody(request: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.byteLength
    if (size > maxBytes) throw new Error('request body is too large')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

async function readJson<T>(request: IncomingMessage, maxBytes: number): Promise<T> {
  const body = await readBody(request, maxBytes)
  if (body.byteLength === 0) return {} as T
  const parsed = JSON.parse(body.toString('utf8')) as unknown
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('request body must be a JSON object')
  return parsed as T
}

function pathMatch(pattern: RegExp, pathname: string): readonly string[] | undefined {
  const match = pattern.exec(pathname)
  if (match === null) return undefined
  return match.slice(1).map(value => decodeURIComponent(value))
}

/** Stable sandbox-side server; runtime-specific code lives only in RuntimeBackend. */
export class RuntimeSidecarServer {
  private readonly backend: RuntimeBackend
  private readonly bearerToken: string | undefined
  private readonly maxBodyBytes: number
  private readonly toolRequestTimeoutMs: number
  private readonly now: () => number
  private readonly pendingToolRequests = new Map<string, PendingToolRequest>()
  private readonly activePrompts = new Map<string, ActivePrompt>()
  private readonly instanceId = randomUUID()
  private readonly startedAt: number
  private server: Server | undefined

  constructor(options: RuntimeSidecarServerOptions) {
    this.backend = options.backend
    this.bearerToken = options.bearerToken
    this.maxBodyBytes = options.maxBodyBytes ?? MAX_BODY_BYTES
    this.toolRequestTimeoutMs = options.toolRequestTimeoutMs ?? DEFAULT_TOOL_REQUEST_TIMEOUT_MS
    this.now = options.now ?? Date.now
    this.startedAt = this.now()
  }

  async start(host = '127.0.0.1', port = 0): Promise<{ readonly host: string; readonly port: number; readonly endpoint: string }> {
    if (this.server !== undefined) throw new Error('runtime sidecar is already running')
    const server = createServer((request, response) => {
      void this.handle(request, response).catch(error => {
        if (!response.headersSent) {
          const mapped = asSheError(error)
          writeJson(response, errorStatus(mapped), { ok: false, error: mapped })
        } else {
          response.destroy()
        }
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, () => {
        server.off('error', reject)
        resolve()
      })
    })
    this.server = server
    const address = server.address() as AddressInfo | null
    if (address === null) throw new Error('runtime sidecar did not bind a TCP port')
    return { host: address.address, port: address.port, endpoint: `http://${address.address}:${String(address.port)}` }
  }

  async close(): Promise<void> {
    const server = this.server
    this.server = undefined
    if (server === undefined) return
    for (const [requestId, pending] of this.pendingToolRequests) {
      clearTimeout(pending.timer)
      pending.reject(Object.assign(new Error('runtime sidecar is shutting down'), { code: 'cancelled' }))
      this.pendingToolRequests.delete(requestId)
    }
    for (const prompt of this.activePrompts.values()) prompt.controller.abort()
    this.activePrompts.clear()
    await this.backend.close?.().catch(() => undefined)
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => {
      server.close(error => error === undefined ? resolve() : reject(error))
    })
  }

  private authorized(request: IncomingMessage): boolean {
    if (this.bearerToken === undefined || this.bearerToken === '') return true
    const header = request.headers.authorization
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false
    const presented = Buffer.from(header.slice('Bearer '.length), 'utf8')
    const expected = Buffer.from(this.bearerToken, 'utf8')
    return presented.byteLength === expected.byteLength && timingSafeEqual(presented, expected)
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!this.authorized(request)) {
      writeJson(response, 401, { ok: false, error: sheError('unauthorized', 'missing or invalid sidecar bearer token') })
      return
    }
    const method = request.method ?? 'GET'
    const url = new URL(request.url ?? '/', 'http://she-agent-runtime.invalid')
    if (method === 'GET' && (url.pathname === '/v1/health' || url.pathname === '/health')) {
      const health = await this.backend.health()
      writeJson(response, 200, ok({
        ...health,
        // The host uses this identity to fence an in-flight prompt when the
        // sidecar process, or its harness child transport, has been replaced.
        pid: process.pid,
        instanceId: this.instanceId,
        startedAt: this.startedAt,
      } satisfies RuntimeHealth))
      return
    }
    if (method === 'GET' && url.pathname === '/v1/capabilities') {
      writeJson(response, 200, ok(await this.backend.capabilities()))
      return
    }
    if (method === 'GET' && url.pathname === '/v1/models') {
      if (this.backend.listModels === undefined) {
        writeJson(response, 501, { ok: false, error: sheError('capability_missing', 'runtime backend does not implement model discovery') })
        return
      }
      writeJson(response, 200, ok(await this.backend.listModels()))
      return
    }
    if (method === 'POST' && url.pathname === '/v1/sessions') {
      const input = await readJson<RuntimeSessionCreateRequest>(request, this.maxBodyBytes)
      this.validateCreateSession(input)
      writeJson(response, 200, ok(await this.backend.createSession(input)))
      return
    }

    const sessionMatch = pathMatch(/^\/v1\/sessions\/([^/]+)$/, url.pathname)
    if (sessionMatch !== undefined) {
      const sessionId = sessionMatch[0]!
      if (method === 'GET') {
        const session = await this.backend.getSession(sessionId)
        if (session === undefined) throw Object.assign(new Error(`session not found: ${sessionId}`), { code: 'not_found' })
        writeJson(response, 200, ok(session))
        return
      }
      if (method === 'DELETE') {
        this.activePrompts.get(sessionId)?.controller.abort()
        await this.backend.disposeSession(sessionId)
        writeJson(response, 200, ok(null))
        return
      }
    }

    const resumeMatch = pathMatch(/^\/v1\/sessions\/([^/]+)\/resume$/, url.pathname)
    if (method === 'POST' && resumeMatch !== undefined) {
      const input = await readJson<RuntimeSessionResumeRequest>(request, this.maxBodyBytes)
      this.validateResumeSession(input)
      writeJson(response, 200, ok(await this.backend.resumeSession(resumeMatch[0]!, input)))
      return
    }

    const cancelMatch = pathMatch(/^\/v1\/sessions\/([^/]+)\/cancel$/, url.pathname)
    if (method === 'POST' && cancelMatch !== undefined) {
      const sessionId = cancelMatch[0]!
      const input = await readJson<{ readonly reason?: unknown }>(request, this.maxBodyBytes)
      const reason = typeof input.reason === 'string' && input.reason.trim() !== '' ? input.reason.trim() : undefined
      this.activePrompts.get(sessionId)?.controller.abort()
      await this.backend.cancel(sessionId, reason)
      writeJson(response, 200, ok(null))
      return
    }

    const interactionMatch = pathMatch(/^\/v1\/sessions\/([^/]+)\/interactions\/([^/]+)$/, url.pathname)
    if (method === 'POST' && interactionMatch !== undefined) {
      if (this.backend.replyInteraction === undefined) {
        writeJson(response, 501, { ok: false, error: sheError('capability_missing', 'runtime backend does not support interaction replies') })
        return
      }
      const input = await readJson<{ readonly answer?: unknown }>(request, this.maxBodyBytes)
      if (typeof input.answer !== 'object' || input.answer === null || Array.isArray(input.answer)) {
        throw Object.assign(new Error('interaction answer must be an object'), { code: 'invalid_request' })
      }
      await this.backend.replyInteraction(interactionMatch[0]!, interactionMatch[1]!, input.answer as AgentInteractionAnswer)
      writeJson(response, 200, ok(null))
      return
    }

    const toolReplyMatch = pathMatch(/^\/v1\/sessions\/([^/]+)\/tool-requests\/([^/]+)$/, url.pathname)
    if (method === 'POST' && toolReplyMatch !== undefined) {
      const sessionId = toolReplyMatch[0]!
      const requestId = toolReplyMatch[1]!
      const pending = this.pendingToolRequests.get(requestId)
      if (pending === undefined || pending.sessionId !== sessionId) {
        throw Object.assign(new Error(`tool request not found: ${requestId}`), { code: 'not_found' })
      }
      const input = await readJson<RuntimeToolReply>(request, this.maxBodyBytes)
      if (typeof input.ok !== 'boolean') throw Object.assign(new Error('tool reply ok must be a boolean'), { code: 'invalid_request' })
      if (!input.ok && (typeof input.error !== 'object' || input.error === null
        || typeof input.error.code !== 'string' || typeof input.error.message !== 'string')) {
        throw Object.assign(new Error('tool reply error must contain string code and message'), { code: 'invalid_request' })
      }
      this.pendingToolRequests.delete(requestId)
      clearTimeout(pending.timer)
      if (input.ok) pending.resolve(input.result)
      else pending.reject(Object.assign(new Error(input.error.message), { code: input.error.code }))
      writeJson(response, 200, ok(null))
      return
    }

    const promptMatch = pathMatch(/^\/v1\/sessions\/([^/]+)\/prompt$/, url.pathname)
    if (method === 'POST' && promptMatch !== undefined) {
      await this.prompt(promptMatch[0]!, request, response)
      return
    }

    const eventsMatch = pathMatch(/^\/v1\/sessions\/([^/]+)\/events$/, url.pathname)
    if (method === 'GET' && eventsMatch !== undefined) {
      if (this.backend.subscribeEvents === undefined) {
        writeJson(response, 501, { ok: false, error: sheError('capability_missing', 'runtime backend does not implement live event subscription') })
        return
      }
      await this.subscribeEvents(eventsMatch[0]!, url.searchParams.get('after') ?? undefined, response)
      return
    }

    writeJson(response, 404, { ok: false, error: sheError('not_found', 'not found') })
  }

  private validateAllowedTeamTools(input: { readonly allowedTeamTools?: unknown }): void {
    if (input.allowedTeamTools === undefined) return
    if (!Array.isArray(input.allowedTeamTools)
      || input.allowedTeamTools.some(item => typeof item !== 'string' || item.trim() === '')) {
      throw Object.assign(new Error('allowedTeamTools must be an array of non-empty strings'), { code: 'invalid_request' })
    }
  }

  private validateCreateSession(input: RuntimeSessionCreateRequest): void {
    if (typeof input.sessionKey !== 'string' || input.sessionKey.trim() === '') {
      throw Object.assign(new Error('sessionKey must be a non-empty string'), { code: 'invalid_request' })
    }
    if (typeof input.workspace !== 'object' || input.workspace === null || typeof input.workspace.key !== 'string') {
      throw Object.assign(new Error('workspace.key must be a non-empty string'), { code: 'invalid_request' })
    }
    this.validateAllowedTeamTools(input)
  }

  private validateResumeSession(input: RuntimeSessionResumeRequest): void {
    this.validateAllowedTeamTools(input)
  }

  private async prompt(sessionId: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (this.activePrompts.has(sessionId)) {
      throw Object.assign(new Error('session already has an active prompt'), { code: 'conflict' })
    }
    const controller = new AbortController()
    const active: ActivePrompt = { controller }
    // Reserve the slot before any await so two concurrent POSTs cannot both
    // pass the has() check and start the same runtime session twice.
    this.activePrompts.set(sessionId, active)
    try {
      if (await this.backend.getSession(sessionId) === undefined) {
        throw Object.assign(new Error(`session not found: ${sessionId}`), { code: 'not_found' })
      }
      const input = await readJson<RuntimePromptRequest>(request, this.maxBodyBytes)
      if (typeof input.promptId !== 'string' || input.promptId.trim() === '' || typeof input.text !== 'string') {
        throw Object.assign(new Error('promptId and text are required'), { code: 'invalid_request' })
      }
      response.writeHead(200, {
        'content-type': SHE_AGENT_RUNTIME_NDJSON_CONTENT_TYPE,
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'x-she-runtime-protocol': SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
      })
      const send = (line: RuntimeStreamLine): void => {
        response.write(`${JSON.stringify(line)}\n`)
      }
      response.once('close', () => {
        if (!response.writableEnded) controller.abort()
      })
      const context: RuntimeBackendPromptContext = {
        signal: controller.signal,
        requestTool: async (toolName, toolInput) => await this.requestTool(sessionId, send, toolName, toolInput),
      }
      try {
        for await (const event of this.backend.prompt(sessionId, input, context)) {
          send({ type: 'event', event })
        }
        send({ type: 'end' })
      } catch (error) {
        const mapped = asSheError(error)
        send({ type: 'event', event: { kind: 'error', error: mapped } })
        send({ type: 'event', event: { kind: 'turn-end', reason: 'error', detail: mapped.message } })
        send({ type: 'end' })
      } finally {
        for (const [requestId, pending] of this.pendingToolRequests) {
          if (pending.sessionId !== sessionId) continue
          clearTimeout(pending.timer)
          pending.reject(Object.assign(new Error('prompt ended before tool reply'), { code: 'cancelled' }))
          this.pendingToolRequests.delete(requestId)
        }
        response.end()
      }
    } finally {
      if (this.activePrompts.get(sessionId) === active) this.activePrompts.delete(sessionId)
    }
  }

  private async requestTool(
    sessionId: string,
    send: (line: RuntimeStreamLine) => void,
    toolName: string,
    input: Readonly<Record<string, unknown>>,
  ): Promise<unknown> {
    const requestId = randomUUID()
    const request: RuntimeToolRequest = {
      requestId,
      toolName,
      input,
      expiresAt: this.now() + this.toolRequestTimeoutMs,
    }
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingToolRequests.delete(requestId)
        reject(Object.assign(new Error(`tool request timed out: ${toolName}`), { code: 'timeout' }))
      }, this.toolRequestTimeoutMs)
      // Register before writing so a fast tool reply cannot arrive before the
      // pending entry exists.
      this.pendingToolRequests.set(requestId, { sessionId, resolve, reject, timer })
      try {
        send({ type: 'tool-request', request })
      } catch (error) {
        clearTimeout(timer)
        this.pendingToolRequests.delete(requestId)
        reject(error)
      }
    })
  }

  private async subscribeEvents(sessionId: string, after: string | undefined, response: ServerResponse): Promise<void> {
    response.writeHead(200, {
      'content-type': SHE_AGENT_RUNTIME_NDJSON_CONTENT_TYPE,
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-she-runtime-protocol': SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
    })
    try {
      for await (const event of this.backend.subscribeEvents!(sessionId, after)) {
        response.write(`${JSON.stringify(event)}\n`)
      }
    } finally {
      response.end()
    }
  }
}
