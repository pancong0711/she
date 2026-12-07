/** In-sandbox HTTP bridge that exposes the Qoder Agent SDK as an NDJSON HTTP runtime. */

import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  QODER_BRIDGE_PROTOCOL_VERSION,
  QODER_BRIDGE_VERSION,
  type QoderBridgeHealth,
  type QoderBridgeInteractionReply,
  type QoderBridgeMessagesView,
  type QoderBridgeModel,
  type QoderBridgeModelsView,
  type QoderBridgePermissionRequest,
  type QoderBridgeRecordedMessage,
  type QoderBridgeSessionCreateRequest,
  type QoderBridgeSessionView,
  type QoderBridgeStreamEvent,
  type QoderBridgeToolReply,
} from './protocol.js'
import {
  loadQoderSdk,
  resolveQoderAuth,
  type QoderSdkModule,
  type QoderSdkQuery,
  type QoderSdkQueryFn,
} from './sdk.js'
import {
  createQoderTeamToolServer,
  type QoderTeamToolName,
  type QoderTeamToolServerHandle,
} from './team-tools.js'

const MAX_BODY_BYTES = 1024 * 1024
const MAX_RECORDED_MESSAGES = 2_000
const DEFAULT_PERMISSION_TIMEOUT_MS = 120_000
const DEFAULT_TOOL_REQUEST_TIMEOUT_MS = 60_000

interface PendingToolRequest {
  readonly resolve: (result: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

export interface QoderBridgeTeamToolFactoryContext {
  readonly requestTool: (toolName: QoderTeamToolName, input: Readonly<Record<string, unknown>>) => Promise<unknown>
}

export type QoderBridgeTeamToolFactory = (
  context: QoderBridgeTeamToolFactoryContext,
) => Promise<QoderTeamToolServerHandle>

interface PendingInteraction {
  readonly resolve: (result: { readonly behavior: 'allow'; readonly updatedInput?: Readonly<Record<string, unknown>> } | { readonly behavior: 'deny'; readonly message: string }) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface SessionRecord {
  readonly sessionId: string
  readonly sessionKey: string
  readonly workspacePath: string
  readonly permissionMode: string
  readonly allowedTools: readonly string[]
  readonly teamTools: boolean
  readonly createdAt: number
  status: QoderBridgeSessionView['status']
  qoderSessionId?: string
  lastActivityAt?: number
  detail?: string
  activeQuery?: QoderSdkQuery | undefined
  activePromptId?: string | undefined
  messages: QoderBridgeRecordedMessage[]
  nextSequence: number
  pendingInteractions: Map<string, PendingInteraction>
  pendingToolRequests: Map<string, PendingToolRequest>
}

export interface QoderBridgeServerOptions {
  /** Injectable SDK query function for tests or alternate transports. */
  readonly queryFn?: QoderSdkQueryFn
  /** Injectable auth resolver for tests. */
  readonly resolveAuth?: () => Promise<unknown>
  /** Injectable transcript deletion function for tests. */
  readonly deleteSessionFn?: (sessionId: string) => Promise<void>
  /** Injectable model catalog for tests or enterprise-configured deployments. */
  readonly listModels?: () => Promise<readonly QoderBridgeModel[]>
  /**
   * Disabled by default. An in-sandbox HTTP bridge cannot safely act as an
   * approval authority because the agent can reach loopback services in its own
   * container. Enable only for trusted local tests or when the bridge is moved
   * behind a trusted sidecar/peer-credential boundary.
   */
  readonly enableInteractivePermissions?: boolean
  /** Injectable Team MCP server factory for tests or alternate tool transports. */
  readonly createTeamToolServer?: QoderBridgeTeamToolFactory
  readonly toolRequestTimeoutMs?: number
  readonly now?: () => number
  readonly bridgeVersion?: string
}

interface ResolvedRuntime {
  readonly queryFn: QoderSdkQueryFn
  readonly auth: unknown
  readonly deleteSessionFn?: (sessionId: string) => Promise<void>
  readonly listModels?: () => Promise<readonly QoderBridgeModel[]>
  readonly sdk?: QoderSdkModule
}

function json(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(text)),
  })
  response.end(text)
}

function errorBody(response: ServerResponse, status: number, message: string): void {
  json(response, status, { error: { message } })
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.byteLength
    if (size > MAX_BODY_BYTES) throw new Error('request body is too large')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

async function readJson<T>(request: IncomingMessage): Promise<T> {
  const body = await readBody(request)
  if (body.byteLength === 0) return {} as T
  const parsed = JSON.parse(body.toString('utf8')) as unknown
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('request body must be a JSON object')
  return parsed as T
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function stringArray(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const values = [...new Set(value.flatMap(item => typeof item === 'string' && item.trim() !== '' ? [item.trim()] : []))]
  return values.length === 0 ? undefined : values
}

function defaultAllowedTools(): readonly string[] {
  const configured = stringArray((process.env.QODER_BRIDGE_ALLOWED_TOOLS ?? '').split(','))
  return configured ?? ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash']
}

function configuredModels(): readonly QoderBridgeModel[] {
  const raw = process.env.QODER_BRIDGE_MODELS?.trim()
  if (raw === undefined || raw === '') return []
  return raw.split(',').flatMap(item => {
    const value = item.trim()
    if (value === '') return []
    const [id, name] = value.split('=', 2)
    if (id === undefined || id.trim() === '') return []
    return [{ id: id.trim(), ...(name === undefined || name.trim() === '' ? {} : { name: name.trim() }) }]
  })
}

function captureQoderSessionId(session: SessionRecord, message: unknown): void {
  const record = objectValue(message)
  const sessionId = record === undefined ? undefined : stringValue(record.session_id)
  if (sessionId !== undefined) session.qoderSessionId = sessionId
}

function recordSdkMessage(session: SessionRecord, message: unknown, now: number): void {
  session.nextSequence += 1
  session.messages.push({ sequence: session.nextSequence, at: now, message })
  if (session.messages.length > MAX_RECORDED_MESSAGES) session.messages.splice(0, session.messages.length - MAX_RECORDED_MESSAGES)
}

function viewOf(session: SessionRecord): QoderBridgeSessionView {
  return {
    sessionId: session.sessionId,
    sessionKey: session.sessionKey,
    workspacePath: session.workspacePath,
    status: session.status,
    ...(session.qoderSessionId === undefined ? {} : { qoderSessionId: session.qoderSessionId }),
    createdAt: session.createdAt,
    ...(session.lastActivityAt === undefined ? {} : { lastActivityAt: session.lastActivityAt }),
    ...(session.detail === undefined ? {} : { detail: session.detail }),
    messageCount: session.messages.length,
  }
}

type SessionRouteKind = 'session' | 'prompt' | 'cancel' | 'messages' | 'interaction' | 'tool-request'

function parseSessionPath(pathname: string): { readonly kind: SessionRouteKind; readonly sessionId: string; readonly interactionId?: string; readonly requestId?: string } | undefined {
  const toolRequest = /^\/v1\/sessions\/([^/]+)\/tool-requests\/([^/]+)$/.exec(pathname)
  if (toolRequest?.[1] !== undefined && toolRequest[2] !== undefined) {
    return { kind: 'tool-request', sessionId: decodeURIComponent(toolRequest[1]), requestId: decodeURIComponent(toolRequest[2]) }
  }
  const interaction = /^\/v1\/sessions\/([^/]+)\/interactions\/([^/]+)$/.exec(pathname)
  if (interaction?.[1] !== undefined && interaction[2] !== undefined) {
    return { kind: 'interaction', sessionId: decodeURIComponent(interaction[1]), interactionId: decodeURIComponent(interaction[2]) }
  }
  const messages = /^\/v1\/sessions\/([^/]+)\/messages$/.exec(pathname)
  if (messages?.[1] !== undefined) return { kind: 'messages', sessionId: decodeURIComponent(messages[1]) }
  const prompt = /^\/v1\/sessions\/([^/]+)\/prompt$/.exec(pathname)
  if (prompt?.[1] !== undefined) return { kind: 'prompt', sessionId: decodeURIComponent(prompt[1]) }
  const cancel = /^\/v1\/sessions\/([^/]+)\/cancel$/.exec(pathname)
  if (cancel?.[1] !== undefined) return { kind: 'cancel', sessionId: decodeURIComponent(cancel[1]) }
  const session = /^\/v1\/sessions\/([^/]+)$/.exec(pathname)
  if (session?.[1] !== undefined) return { kind: 'session', sessionId: decodeURIComponent(session[1]) }
  return undefined
}

function interactionReply(value: QoderBridgeInteractionReply): { readonly behavior: 'allow'; readonly updatedInput?: Readonly<Record<string, unknown>> } | { readonly behavior: 'deny'; readonly message: string } {
  if (value.decision === 'deny') return { behavior: 'deny', message: value.message?.trim() || 'Denied by SHE host.' }
  if (value.input !== undefined && value.input.trim() !== '') {
    let parsed: unknown
    try {
      parsed = JSON.parse(value.input) as unknown
    } catch {
      throw new Error('interaction input must be a valid JSON object string')
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('interaction input must be a JSON object')
    return { behavior: 'allow', updatedInput: parsed as Record<string, unknown> }
  }
  return { behavior: 'allow' }
}

/**
 * Local bridge server. It deliberately owns no Docker/broker socket and only
 * writes session metadata in memory; qoderclicn owns its own session store in
 * the sandbox home.
 */
export class QoderBridgeServer {
  private readonly sessions = new Map<string, SessionRecord>()
  private readonly now: () => number
  private readonly bridgeVersion: string
  private readonly injectedQueryFn: QoderSdkQueryFn | undefined
  private readonly injectedAuth: (() => Promise<unknown>) | undefined
  private readonly injectedDeleteSession: ((sessionId: string) => Promise<void>) | undefined
  private readonly injectedListModels: (() => Promise<readonly QoderBridgeModel[]>) | undefined
  private readonly enableInteractivePermissions: boolean
  private readonly injectedTeamToolServer: QoderBridgeTeamToolFactory | undefined
  private readonly toolRequestTimeoutMs: number
  private sdkPromise: Promise<QoderSdkModule> | undefined
  private runtimePromise: Promise<ResolvedRuntime> | undefined
  private server: Server | undefined
  private startedAt: number | undefined

  constructor(options: QoderBridgeServerOptions = {}) {
    this.now = options.now ?? Date.now
    this.bridgeVersion = options.bridgeVersion ?? QODER_BRIDGE_VERSION
    this.injectedQueryFn = options.queryFn
    this.injectedAuth = options.resolveAuth
    this.injectedDeleteSession = options.deleteSessionFn
    this.injectedListModels = options.listModels
    this.enableInteractivePermissions = options.enableInteractivePermissions === true
      || process.env.QODER_BRIDGE_ENABLE_INTERACTIVE_PERMISSIONS === 'true'
    this.injectedTeamToolServer = options.createTeamToolServer
    const configuredToolTimeout = Number(process.env.QODER_BRIDGE_TOOL_TIMEOUT_MS ?? DEFAULT_TOOL_REQUEST_TIMEOUT_MS)
    this.toolRequestTimeoutMs = options.toolRequestTimeoutMs ?? (Number.isFinite(configuredToolTimeout) && configuredToolTimeout > 0
      ? configuredToolTimeout
      : DEFAULT_TOOL_REQUEST_TIMEOUT_MS)
  }

  private async runtime(): Promise<ResolvedRuntime> {
    if (this.runtimePromise === undefined) {
      this.runtimePromise = (async () => {
        if (this.injectedQueryFn !== undefined) {
          return {
            queryFn: this.injectedQueryFn,
            auth: this.injectedAuth === undefined ? undefined : await this.injectedAuth(),
            ...(this.injectedDeleteSession === undefined ? {} : { deleteSessionFn: this.injectedDeleteSession }),
            ...(this.injectedListModels === undefined ? {} : { listModels: this.injectedListModels }),
          }
        }
        this.sdkPromise ??= loadQoderSdk()
        const sdk = await this.sdkPromise
        return {
          queryFn: sdk.query,
          sdk,
          auth: this.injectedAuth === undefined ? await resolveQoderAuth(sdk) : await this.injectedAuth(),
          ...(this.injectedDeleteSession === undefined
            ? (typeof sdk.deleteSession === 'function'
                ? { deleteSessionFn: async (sessionId: string) => { await sdk.deleteSession!(sessionId) } }
                : {})
            : { deleteSessionFn: this.injectedDeleteSession }),
          ...(this.injectedListModels === undefined ? {} : { listModels: this.injectedListModels }),
        }
      })().catch(error => {
        this.runtimePromise = undefined
        throw error
      })
    }
    return await this.runtimePromise
  }

  async start(host = '127.0.0.1', port = 0): Promise<{ readonly host: string; readonly port: number; readonly endpoint: string }> {
    if (this.server !== undefined) throw new Error('Qoder bridge is already running')
    const server = createServer((request, response) => {
      void this.handle(request, response).catch(error => {
        if (!response.headersSent) errorBody(response, 500, error instanceof Error ? error.message : String(error))
        else response.destroy()
      })
    })
    await new Promise<void>((resolvePromise, rejectPromise) => {
      server.once('error', rejectPromise)
      server.listen(port, host, () => {
        server.off('error', rejectPromise)
        resolvePromise()
      })
    })
    this.server = server
    this.startedAt = this.now()
    const address = server.address() as AddressInfo | null
    if (address === null) throw new Error('Qoder bridge did not bind a TCP port')
    return { host: address.address, port: address.port, endpoint: `http://${address.address}:${String(address.port)}` }
  }

  async close(): Promise<void> {
    const server = this.server
    this.server = undefined
    if (server === undefined) return
    for (const session of this.sessions.values()) {
      await session.activeQuery?.interrupt?.().catch(() => undefined)
      for (const pending of session.pendingInteractions.values()) {
        clearTimeout(pending.timer)
        pending.resolve({ behavior: 'deny', message: 'Qoder bridge is shutting down.' })
      }
      session.pendingInteractions.clear()
      for (const pending of session.pendingToolRequests.values()) {
        clearTimeout(pending.timer)
        pending.reject(new Error('Qoder bridge is shutting down.'))
      }
      session.pendingToolRequests.clear()
    }
    this.sessions.clear()
    server.closeAllConnections()
    await new Promise<void>((resolvePromise, rejectPromise) => {
      server.close(error => error === undefined ? resolvePromise() : rejectPromise(error))
    })
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const method = request.method ?? 'GET'
    const url = new URL(request.url ?? '/', 'http://she-qoder-bridge.invalid')
    if (method === 'GET' && url.pathname === '/health') {
      const health: QoderBridgeHealth = {
        ok: true,
        bridgeVersion: this.bridgeVersion,
        protocolVersion: QODER_BRIDGE_PROTOCOL_VERSION,
        features: [
          'sessions', 'prompt', 'stream', 'resume', 'cancel', 'status', 'dispose',
          'messages', 'models', 'delete-transcript', 'team-tools-v1',
          ...(this.enableInteractivePermissions ? ['permission-interactions'] : []),
        ],
        sdkLoaded: this.runtimePromise !== undefined,
        ...(stringValue(process.env.QODER_SDK_VERSION) === undefined ? {} : { sdkVersion: stringValue(process.env.QODER_SDK_VERSION)! }),
        ...(stringValue(process.env.QODERCLI_VERSION) === undefined ? {} : { qoderCliVersion: stringValue(process.env.QODERCLI_VERSION)! }),
        ...(this.startedAt === undefined ? {} : { detail: `running since ${String(this.startedAt)}` }),
        checkedAt: this.now(),
      }
      json(response, 200, health)
      return
    }
    if (method === 'GET' && url.pathname === '/v1/models') {
      const runtime = await this.runtime().catch(() => undefined)
      const models = runtime?.listModels === undefined ? configuredModels() : await runtime.listModels()
      const body: QoderBridgeModelsView = {
        models,
        source: runtime?.listModels === undefined && models.length === 0 ? 'unsupported' : 'configured',
      }
      json(response, 200, body)
      return
    }
    if (method === 'GET' && url.pathname === '/v1/sessions') {
      json(response, 200, [...this.sessions.values()].map(viewOf))
      return
    }
    if (method === 'POST' && url.pathname === '/v1/sessions') {
      const input = await readJson<QoderBridgeSessionCreateRequest>(request)
      const sessionId = stringValue(input.sessionId) ?? randomUUID()
      if (this.sessions.has(sessionId)) {
        json(response, 200, viewOf(this.sessions.get(sessionId)!))
        return
      }
      const session: SessionRecord = {
        sessionId,
        sessionKey: stringValue(input.sessionKey) ?? sessionId,
        workspacePath: stringValue(input.workspacePath) ?? '/workspace',
        permissionMode: stringValue(input.permissionMode) ?? 'acceptEdits',
        allowedTools: stringArray(input.allowedTools) ?? defaultAllowedTools(),
        teamTools: input.teamTools === true,
        createdAt: this.now(),
        status: 'ready',
        messages: [],
        nextSequence: 0,
        pendingInteractions: new Map(),
        pendingToolRequests: new Map(),
      }
      if (input.resume === true) session.qoderSessionId = sessionId
      this.sessions.set(sessionId, session)
      json(response, 201, viewOf(session))
      return
    }

    const route = parseSessionPath(url.pathname)
    if (route === undefined) {
      errorBody(response, 404, 'not found')
      return
    }
    const session = this.sessions.get(route.sessionId)
    if (session === undefined) {
      errorBody(response, 404, 'session not found')
      return
    }
    if (method === 'GET' && route.kind === 'session') {
      json(response, 200, viewOf(session))
      return
    }
    if (method === 'GET' && route.kind === 'messages') {
      const after = Number(url.searchParams.get('after') ?? '0')
      const start = Number.isSafeInteger(after) && after > 0 ? after : 0
      const body: QoderBridgeMessagesView = {
        sessionId: session.sessionId,
        messages: session.messages.filter(message => message.sequence > start),
        lastSequence: session.messages.at(-1)?.sequence ?? 0,
      }
      json(response, 200, body)
      return
    }
    if (method === 'POST' && route.kind === 'interaction' && route.interactionId !== undefined) {
      const pending = session.pendingInteractions.get(route.interactionId)
      if (pending === undefined) {
        errorBody(response, 404, 'interaction not found')
        return
      }
      const input = await readJson<QoderBridgeInteractionReply>(request)
      const reply = interactionReply(input)
      session.pendingInteractions.delete(route.interactionId)
      clearTimeout(pending.timer)
      pending.resolve(reply)
      json(response, 200, { ok: true })
      return
    }
    if (method === 'POST' && route.kind === 'tool-request' && route.requestId !== undefined) {
      const pending = session.pendingToolRequests.get(route.requestId)
      if (pending === undefined) {
        errorBody(response, 404, 'tool request not found')
        return
      }
      const input = await readJson<QoderBridgeToolReply>(request)
      if (typeof input.ok !== 'boolean') {
        errorBody(response, 400, 'tool reply ok must be a boolean')
        return
      }
      session.pendingToolRequests.delete(route.requestId)
      clearTimeout(pending.timer)
      if (input.ok) pending.resolve(input.result)
      else {
        const error = new Error(input.error?.message ?? 'SHE team tool failed') as Error & { code?: string }
        if (input.error?.code !== undefined) error.code = input.error.code
        pending.reject(error)
      }
      json(response, 200, { ok: true })
      return
    }
    if (method === 'DELETE' && route.kind === 'session') {
      if (session.activeQuery !== undefined) {
        await session.activeQuery.interrupt?.().catch(() => undefined)
      }
      for (const pending of session.pendingInteractions.values()) {
        clearTimeout(pending.timer)
        pending.resolve({ behavior: 'deny', message: 'Session was disposed.' })
      }
      session.pendingInteractions.clear()
      for (const pending of session.pendingToolRequests.values()) {
        clearTimeout(pending.timer)
        pending.reject(new Error('Session was disposed.'))
      }
      session.pendingToolRequests.clear()
      session.status = 'closed'
      this.sessions.delete(session.sessionId)
      if (url.searchParams.get('deleteTranscript') === 'true' && session.qoderSessionId !== undefined) {
        const runtime = await this.runtime().catch(() => undefined)
        await runtime?.deleteSessionFn?.(session.qoderSessionId).catch(() => undefined)
      }
      json(response, 200, { ok: true })
      return
    }
    if (method === 'POST' && route.kind === 'cancel') {
      for (const pending of session.pendingInteractions.values()) {
        clearTimeout(pending.timer)
        pending.resolve({ behavior: 'deny', message: 'Turn was cancelled.' })
      }
      session.pendingInteractions.clear()
      for (const pending of session.pendingToolRequests.values()) {
        clearTimeout(pending.timer)
        pending.reject(new Error('Prompt was cancelled.'))
      }
      session.pendingToolRequests.clear()
      await session.activeQuery?.interrupt?.().catch(() => undefined)
      json(response, 200, { ok: true })
      return
    }
    if (method === 'POST' && route.kind === 'prompt') {
      await this.prompt(session, request, response)
      return
    }
    errorBody(response, 405, 'method not allowed')
  }

  private async requestPermission(
    session: SessionRecord,
    send: (event: QoderBridgeStreamEvent) => void,
    toolName: string,
    input: Record<string, unknown>,
    options: Record<string, unknown>,
  ): Promise<{ readonly behavior: 'allow'; readonly updatedInput?: Readonly<Record<string, unknown>> } | { readonly behavior: 'deny'; readonly message: string }> {
    const interactionId = randomUUID()
    const request: QoderBridgePermissionRequest = {
      type: 'permission-request',
      interactionId,
      toolName,
      input,
      ...(stringValue(options.toolUseID) === undefined ? {} : { toolUseId: stringValue(options.toolUseID)! }),
      ...(stringValue(options.title) === undefined ? {} : { title: stringValue(options.title)! }),
      ...(stringValue(options.displayName) === undefined ? {} : { displayName: stringValue(options.displayName)! }),
      ...(stringValue(options.description) === undefined ? {} : { description: stringValue(options.description)! }),
      ...(stringValue(options.blockedPath) === undefined ? {} : { blockedPath: stringValue(options.blockedPath)! }),
      ...(stringValue(options.decisionReason) === undefined ? {} : { decisionReason: stringValue(options.decisionReason)! }),
      ...(stringValue(options.permissionKind) === undefined ? {} : { permissionKind: stringValue(options.permissionKind)! }),
    }
    send(request)
    const timeoutMs = Number(process.env.QODER_BRIDGE_PERMISSION_TIMEOUT_MS ?? DEFAULT_PERMISSION_TIMEOUT_MS)
    return await new Promise(resolvePromise => {
      const timer = setTimeout(() => {
        session.pendingInteractions.delete(interactionId)
        resolvePromise({ behavior: 'deny', message: 'Permission request timed out waiting for the SHE host.' })
      }, Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_PERMISSION_TIMEOUT_MS)
      session.pendingInteractions.set(interactionId, { resolve: resolvePromise, timer })
      const signal = options.signal
      if (signal instanceof AbortSignal) {
        signal.addEventListener('abort', () => {
          const pending = session.pendingInteractions.get(interactionId)
          if (pending === undefined) return
          session.pendingInteractions.delete(interactionId)
          clearTimeout(pending.timer)
          pending.resolve({ behavior: 'deny', message: 'Permission request was aborted.' })
        }, { once: true })
      }
    })
  }

  private async requestTool(
    session: SessionRecord,
    send: (event: QoderBridgeStreamEvent) => void,
    toolName: QoderTeamToolName,
    input: Readonly<Record<string, unknown>>,
  ): Promise<unknown> {
    const requestId = randomUUID()
    const expiresAt = this.now() + this.toolRequestTimeoutMs
    send({ type: 'tool-request', requestId, toolName, input, expiresAt })
    return await new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        session.pendingToolRequests.delete(requestId)
        rejectPromise(new Error('SHE team tool request timed out waiting for the host.'))
      }, this.toolRequestTimeoutMs)
      session.pendingToolRequests.set(requestId, { resolve: resolvePromise, reject: rejectPromise, timer })
    })
  }

  private async prompt(session: SessionRecord, request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (session.activeQuery !== undefined) {
      errorBody(response, 409, 'session already has an active prompt')
      return
    }
    const input = await readJson<{ readonly promptId?: unknown; readonly text?: unknown; readonly model?: unknown }>(request)
    const text = stringValue(input.text)
    if (text === undefined) {
      errorBody(response, 400, 'prompt text is required')
      return
    }
    const promptId = stringValue(input.promptId) ?? randomUUID()
    const runtime = await this.runtime()
    const model = stringValue(input.model)
    response.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
    })
    const send = (event: QoderBridgeStreamEvent): void => {
      response.write(`${JSON.stringify(event)}\n`)
    }
    let teamToolServer: QoderTeamToolServerHandle | undefined
    if (session.teamTools) {
      const factory = this.injectedTeamToolServer
        ?? (runtime.sdk === undefined
          ? undefined
          : async (toolContext: QoderBridgeTeamToolFactoryContext) => await createQoderTeamToolServer(runtime.sdk!, toolContext))
      if (factory === undefined) {
        errorBody(response, 503, 'SHE team tools are enabled but the Qoder SDK MCP server is unavailable')
        return
      }
      teamToolServer = await factory({
        requestTool: async (toolName, toolInput) => await this.requestTool(session, send, toolName, toolInput),
      })
    }
    const options: Record<string, unknown> = {
      auth: runtime.auth,
      cwd: session.workspacePath,
      permissionMode: session.permissionMode,
      allowedTools: [...session.allowedTools, ...(teamToolServer?.toolNames ?? [])],
      ...(teamToolServer === undefined ? {} : { mcpServers: { she_team: teamToolServer.server } }),
      ...(this.enableInteractivePermissions
        ? {
            canUseTool: async (toolName: string, toolInput: Record<string, unknown>, toolOptions: Record<string, unknown>) =>
              await this.requestPermission(session, send, toolName, toolInput, toolOptions),
          }
        : {}),
      ...(model === undefined ? {} : { model }),
      ...(session.qoderSessionId === undefined
        ? { sessionId: session.sessionId }
        : { resume: session.qoderSessionId }),
    }
    let query: QoderSdkQuery | undefined
    try {
      query = runtime.queryFn({ prompt: text, options })
      session.activeQuery = query
      session.activePromptId = promptId
      session.status = 'busy'
      session.lastActivityAt = this.now()
      for await (const message of query) {
        captureQoderSessionId(session, message)
        recordSdkMessage(session, message, this.now())
        session.lastActivityAt = this.now()
        send({ type: 'sdk', message })
      }
      session.status = 'idle'
    } catch (error) {
      session.status = 'failed'
      session.detail = error instanceof Error ? error.message : String(error)
      send({ type: 'bridge-error', message: session.detail })
    } finally {
      for (const pending of session.pendingInteractions.values()) {
        clearTimeout(pending.timer)
        pending.resolve({ behavior: 'deny', message: 'Prompt turn ended before permission reply.' })
      }
      session.pendingInteractions.clear()
      for (const pending of session.pendingToolRequests.values()) {
        clearTimeout(pending.timer)
        pending.reject(new Error('Prompt turn ended before tool reply.'))
      }
      session.pendingToolRequests.clear()
      session.activeQuery = undefined
      session.activePromptId = undefined
      session.lastActivityAt = this.now()
      send({ type: 'bridge-end' })
      response.end()
    }
  }
}
