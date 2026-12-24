/** OpenCode HTTP backend implementing the shared SHE Agent Runtime backend contract. */

import { stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { RuntimeSessionStore } from '@she/agent-runtime'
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
  type AgentInteractionField,
  type AgentModelOptionView,
  type AgentModelRef,
  type SheError,
} from '@she/protocol'
import {
  OpenCodeClient,
  OpenCodeError,
  type OpenCodeActiveSessions,
  type OpenCodeFormInfo,
  type OpenCodeMessageInfo,
  type OpenCodeSessionInfo,
} from './client.js'
import {
  connectOpenCodeClientMcp,
  textToolResult,
  type OpenCodeClientMcpConnection,
  type OpenCodeClientMcpTool,
  type OpenCodeClientMcpToolResult,
  type OpenCodeWebSocketConstructor,
} from './client-mcp.js'
import { SHE_OPENCODE_PERMISSION_RULES, type OpenCodePermissionRule } from './permissions.js'
import { createOpenCodeTeamTools } from './team-tools.js'

const MAX_REPORT_BYTES = 2 * 1024 * 1024
const TEAM_MCP_NAME = 'she_team'

interface ActivePrompt {
  readonly context: RuntimeBackendPromptContext
}

interface SessionRecord {
  view: RuntimeSessionView
  readonly directory: string
}

export interface OpenCodeHttpBackendOptions {
  readonly baseUrl: string
  readonly username: string
  readonly credential: string
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
  readonly promptTimeoutMs?: number
  readonly pollIntervalMs?: number
  readonly maxReportBytes?: number
  readonly permissionRules?: readonly OpenCodePermissionRule[]
  readonly client?: OpenCodeClient
  readonly enableTeamTools?: boolean
  readonly createClientMcp?: (options: {
    readonly url: string
    readonly name: string
    readonly directory: string
    readonly headers: Readonly<Record<string, string>>
    readonly tools: readonly OpenCodeClientMcpTool[]
  }) => Promise<OpenCodeClientMcpConnection>
  readonly WebSocketImpl?: OpenCodeWebSocketConstructor
  readonly now?: () => number
  /** Non-secret sidecar session metadata used to recover after a restart. */
  readonly sessionStatePath?: string
  /** Local SHE Team MCP endpoint registered into OpenCode as a remote MCP server. */
  readonly teamMcpServerUrl?: string
  readonly teamMcpAuthToken?: string
}

interface PersistedOpenCodeSession {
  readonly view: RuntimeSessionView
  readonly directory: string
}

function sameModel(left: AgentModelRef | undefined, right: AgentModelRef): boolean {
  if (left === undefined) return false
  return left.providerId === right.providerId
    && left.modelId === right.modelId
    && (left.variant ?? '') === (right.variant ?? '')
    && (left.effort ?? '') === (right.effort ?? '')
}

function wait(ms: number): Promise<void> {
  return new Promise(resolvePromise => {
    const timer = setTimeout(resolvePromise, ms)
    timer.unref()
  })
}

function assistantMessageText(message: OpenCodeMessageInfo): string {
  if (message.type !== 'assistant') return ''
  const contentText = Array.isArray(message.content)
    ? message.content.filter(part => part.type === 'text' && typeof part.text === 'string').map(part => part.text ?? '').join('')
    : ''
  return (contentText || message.text || '').trim()
}

function textAfterPrompt(messages: readonly OpenCodeMessageInfo[], promptMessageId: string): string | undefined {
  const promptIndex = messages.findIndex(message => message.id === promptMessageId)
  if (promptIndex < 0) return undefined
  const text = messages.slice(0, promptIndex).reverse().map(assistantMessageText).filter(value => value !== '').join('\n\n').trim()
  return text === '' ? undefined : text
}

function lastAssistantErrorOf(messages: readonly OpenCodeMessageInfo[]): string | undefined {
  for (const message of messages) {
    if (message.type !== 'assistant') continue
    const detail = message.error?.message?.trim()
    if (detail !== undefined && detail !== '') return detail
  }
  for (const message of messages) {
    if (message.type === 'idle' && message.error?.message?.trim() !== undefined) return message.error.message.trim()
  }
  return undefined
}

function interactionFieldsOf(form: OpenCodeFormInfo): readonly AgentInteractionField[] {
  return (form.fields ?? []).map(field => ({
    key: field.key,
    title: field.title,
    ...(field.description === undefined ? {} : { description: field.description }),
    type: field.options !== undefined && field.options.length > 0 ? 'select' as const : 'text' as const,
    required: true,
    ...(field.options === undefined ? {} : {
      options: field.options.map(option => ({
        value: option.value,
        label: option.label,
        ...(option.description === undefined ? {} : { description: option.description }),
      })),
    }),
  }))
}

function toSheError(error: unknown): SheError {
  if (error instanceof OpenCodeError) {
    const code = error.code === 'cancelled'
      ? 'cancelled'
      : error.code === 'timeout'
        ? 'timeout'
        : error.code === 'unauthorized'
          ? 'unauthorized'
          : error.code === 'not_found'
            ? 'not_found'
            : 'unavailable'
    return sheError(code, error.message, { retryable: error.code === 'unreachable' || error.code === 'http_error' })
  }
  return sheError('internal', error instanceof Error ? error.message : String(error), { retryable: true })
}

/** OpenCode HTTP backend; the shared sidecar owns transport and tool request/reply. */
export class OpenCodeHttpBackend implements RuntimeBackend {
  private readonly client: OpenCodeClient
  private readonly options: OpenCodeHttpBackendOptions
  private readonly sessions = new Map<string, SessionRecord>()
  private readonly activePrompts = new Map<string, ActivePrompt>()
  private readonly sessionStore: RuntimeSessionStore<PersistedOpenCodeSession>
  private readonly mcpConnections = new Map<string, Promise<OpenCodeClientMcpConnection>>()
  private readonly remoteMcpDirectories = new Map<string, Promise<void>>()
  private teamMcpServerUrl: string | undefined
  private teamMcpAuthToken: string | undefined
  private readonly now: () => number
  private readonly promptTimeoutMs: number
  private readonly pollIntervalMs: number
  private readonly maxReportBytes: number
  private readonly permissionRules: readonly OpenCodePermissionRule[]

  constructor(options: OpenCodeHttpBackendOptions) {
    this.options = options
    this.client = options.client ?? new OpenCodeClient({
      baseUrl: options.baseUrl,
      username: options.username,
      credential: options.credential,
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    })
    this.now = options.now ?? Date.now
    this.promptTimeoutMs = options.promptTimeoutMs ?? 30 * 60_000
    this.pollIntervalMs = options.pollIntervalMs ?? 250
    this.maxReportBytes = options.maxReportBytes ?? MAX_REPORT_BYTES
    this.permissionRules = options.permissionRules ?? SHE_OPENCODE_PERMISSION_RULES
    this.sessionStore = new RuntimeSessionStore(options.sessionStatePath)
    this.teamMcpServerUrl = options.teamMcpServerUrl
    this.teamMcpAuthToken = options.teamMcpAuthToken
  }

  /** Called by the sidecar once its local Team MCP listener is ready. */
  setTeamMcpServer(serverUrl: string | undefined, authToken?: string): void {
    this.teamMcpServerUrl = serverUrl
    this.teamMcpAuthToken = authToken
    this.remoteMcpDirectories.clear()
  }

  /** Route an OpenCode remote-MCP tool call to the exact active prompt session. */
  async callTeamTool(toolName: string, input: Readonly<Record<string, unknown>>, sessionID?: string): Promise<unknown> {
    if (sessionID === undefined || sessionID === '') {
      throw sheError('conflict', 'OpenCode team tool request did not include a session id')
    }
    const active = this.activePrompts.get(sessionID)
    if (active === undefined) throw sheError('conflict', `no active OpenCode prompt for session ${sessionID}`)
    return await active.context.requestTool(toolName, input)
  }

  private async restoreSession(sessionId: string): Promise<SessionRecord | undefined> {
    const local = this.sessions.get(sessionId)
    if (local !== undefined) return local
    const persisted = await this.sessionStore.get(sessionId)
    if (persisted === undefined) return undefined
    try {
      await this.client.getSession(sessionId)
    } catch {
      await this.sessionStore.delete(sessionId)
      return undefined
    }
    const restored: SessionRecord = { view: persisted.view, directory: persisted.directory }
    this.sessions.set(sessionId, restored)
    return restored
  }

  capabilities(): RuntimeCapabilities {
    return {
      protocolVersion: SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
      adapterId: 'opencode',
      displayName: 'OpenCode',
      capabilities: [
        'session.create',
        'session.resume',
        'session.dispose',
        'prompt.stream',
        'prompt.cancel',
        'interaction.question',
        'interaction.permission',
        'models.list',
        'models.prompt-override',
        ...(this.options.enableTeamTools === false ? [] : ['tools.host-mediated'] as const),
      ],
    }
  }

  async health(): Promise<RuntimeHealth> {
    try {
      const info = await this.client.info()
      return {
        ok: true,
        adapterId: 'opencode',
        protocolVersion: SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
        ...(info.version === undefined ? {} : { version: info.version }),
        checkedAt: this.now(),
      }
    } catch (error) {
      return {
        ok: false,
        adapterId: 'opencode',
        protocolVersion: SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
        detail: error instanceof Error ? error.message : String(error),
        checkedAt: this.now(),
      }
    }
  }

  async listModels(): Promise<readonly AgentModelOptionView[]> {
    const fetchImpl = this.options.fetchImpl ?? fetch
    const response = await fetchImpl(`${this.options.baseUrl.replace(/\/+$/, '')}/api/model`, {
      headers: {
        authorization: `Basic ${Buffer.from(`${this.options.username}:${this.options.credential}`, 'utf8').toString('base64')}`,
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(5_000),
      redirect: 'error',
    }).catch(error => {
      throw toSheError(error)
    })
    if (!response.ok) throw sheError('unavailable', `OpenCode model endpoint HTTP ${String(response.status)}`, { retryable: true })
    const body = await response.json() as { data?: readonly Record<string, unknown>[] }
    return (body.data ?? []).flatMap(item => {
      if (typeof item.providerID !== 'string' || typeof item.modelID !== 'string') return []
      return [{
        providerId: item.providerID,
        modelId: item.modelID,
        ...(typeof item.name === 'string' ? { name: item.name } : {}),
        variants: Array.isArray(item.variants)
          ? item.variants.flatMap(variant => typeof variant === 'object' && variant !== null && typeof (variant as { id?: unknown }).id === 'string' ? [(variant as { id: string }).id] : [])
          : [],
      }]
    })
  }

  async createSession(input: RuntimeSessionCreateRequest): Promise<RuntimeSessionView> {
    const directory = input.workspace.path
    if (directory === undefined || directory.trim() === '') throw sheError('invalid_request', 'OpenCode requires workspace.path')
    // Register Team tools before the session is created. OpenCode snapshots
    // the available tool catalog per session, so late MCP attachment makes a
    // freshly created session permanently miss the SHE Team tools.
    await this.ensureTeamMcp(directory)
    const sessionId = await this.client.createSession({
      title: input.title ?? `SHE ${input.sessionKey}`,
      directory,
      ...(input.model === undefined ? {} : {
        model: {
          providerID: input.model.providerId,
          id: input.model.modelId,
          ...((input.model.variant ?? input.model.effort) === undefined ? {} : { variant: input.model.variant ?? input.model.effort }),
        },
      }),
      permissions: this.permissionRules,
    })
    const view: RuntimeSessionView = {
      sessionId,
      sessionKey: input.sessionKey,
      workspace: input.workspace,
      state: 'ready',
      createdAt: this.now(),
      ...(input.model === undefined ? {} : { model: input.model }),
    }
    const record: SessionRecord = { view, directory }
    this.sessions.set(sessionId, record)
    await this.sessionStore.set(sessionId, { view, directory })
    return view
  }

  async getSession(sessionId: string): Promise<RuntimeSessionView | undefined> {
    const local = await this.restoreSession(sessionId)
    if (local === undefined) return undefined
    const [session, active] = await Promise.all([
      this.client.getSession(sessionId).catch(() => undefined),
      this.client.getActiveSessions().catch((): OpenCodeActiveSessions => ({})),
    ])
    return {
      ...local.view,
      state: active[sessionId]?.type === 'running' ? 'busy' : session?.outcome === 'failed' ? 'failed' : 'idle',
      lastActivityAt: this.now(),
    }
  }

  async resumeSession(sessionId: string): Promise<RuntimeSessionView> {
    const local = await this.restoreSession(sessionId)
    if (local === undefined) throw sheError('not_found', `session not found: ${sessionId}`)
    await this.client.getSession(sessionId)
    return { ...local.view, state: 'idle', lastActivityAt: this.now() }
  }

  async disposeSession(sessionId: string): Promise<void> {
    const local = await this.restoreSession(sessionId)
    if (local === undefined) {
      await this.sessionStore.delete(sessionId)
      return
    }
    await this.client.interrupt(sessionId).catch(() => undefined)
    this.activePrompts.delete(sessionId)
    this.sessions.delete(sessionId)
    await this.sessionStore.delete(sessionId)
    if (![...this.sessions.values()].some(session => session.directory === local.directory)) {
      const connection = await this.mcpConnections.get(local.directory)?.catch(() => undefined)
      await connection?.close().catch(() => undefined)
      this.mcpConnections.delete(local.directory)
    }
  }

  async *prompt(sessionId: string, input: RuntimePromptRequest, context: RuntimeBackendPromptContext): AsyncIterable<AgentEvent> {
    const local = this.sessions.get(sessionId)
    if (local === undefined) throw sheError('not_found', `session not found: ${sessionId}`)
    if (this.activePrompts.has(sessionId)) throw sheError('conflict', 'session already has an active prompt')
    this.activePrompts.set(sessionId, { context })
    try {
      if (input.model !== undefined && !sameModel(local.view.model, input.model)) {
        await this.client.switchModel(sessionId, {
          providerID: input.model.providerId,
          id: input.model.modelId,
          ...((input.model.variant ?? input.model.effort) === undefined
            ? {}
            : { variant: input.model.variant ?? input.model.effort }),
        })
        local.view = { ...local.view, model: input.model }
        await this.sessionStore.set(sessionId, { view: local.view, directory: local.directory })
      }
      await this.ensureTeamMcp(local.directory)
      const startedAt = this.now()
      const baseline = await this.client.messages(sessionId).catch((): readonly OpenCodeMessageInfo[] => [])
      const baselineIds = new Set(baseline.flatMap(message => message.id === undefined ? [] : [message.id]))
      const promptMessageId = await this.client.prompt(sessionId, input.text)
      let emittedText = ''
      let started = false
      const emittedInteractions = new Set<string>()
      const emittedTools = new Map<string, string>()
      while (true) {
        if (context.signal.aborted) {
          await this.client.interrupt(sessionId).catch(() => undefined)
          yield { kind: 'turn-end', reason: 'cancelled', detail: 'prompt was cancelled by the caller' }
          return
        }
        if (this.now() - startedAt > this.promptTimeoutMs) {
          await this.client.interrupt(sessionId).catch(() => undefined)
          const error = sheError('timeout', 'OpenCode prompt timed out', { retryable: true })
          yield { kind: 'error', error }
          yield { kind: 'turn-end', reason: 'error', detail: error.message }
          return
        }
        let session: OpenCodeSessionInfo
        let active: OpenCodeActiveSessions
        let messages: readonly OpenCodeMessageInfo[]
        let forms: readonly OpenCodeFormInfo[]
        try {
          ;[session, active, messages, forms] = await Promise.all([
            this.client.getSession(sessionId),
            this.client.getActiveSessions().catch((): OpenCodeActiveSessions => ({})),
            this.client.messages(sessionId).catch((): readonly OpenCodeMessageInfo[] => []),
            this.client.forms(sessionId).catch((): readonly OpenCodeFormInfo[] => []),
          ])
        } catch (error) {
          const mapped = toSheError(error)
          yield { kind: 'error', error: mapped }
          yield { kind: 'turn-end', reason: 'error', detail: mapped.message }
          return
        }
        const promptSeen = messages.some(message => message.id === promptMessageId)
        const newMessageSeen = messages.some(message => message.id !== undefined && !baselineIds.has(message.id))
        started = started || promptSeen || newMessageSeen || active[sessionId]?.type === 'running'
        if (!started) {
          if (this.now() - startedAt > 10_000) {
            const error = sheError('unavailable', 'OpenCode did not accept the prompt within 10 seconds', { retryable: true })
            yield { kind: 'error', error }
            yield { kind: 'turn-end', reason: 'error', detail: error.message }
            return
          }
          await wait(this.pollIntervalMs)
          continue
        }
        const promptIndex = messages.findIndex(message => message.id === promptMessageId)
        const currentMessages = promptIndex < 0 ? [] : messages.slice(0, promptIndex)
        const lastText = textAfterPrompt(messages, promptMessageId)
        if (lastText !== undefined) {
          if (lastText.startsWith(emittedText)) {
            const delta = lastText.slice(emittedText.length)
            if (delta !== '') yield { kind: 'text-delta', text: delta }
          } else if (lastText !== emittedText) {
            yield { kind: 'text-delta', text: lastText }
          }
          emittedText = lastText
        }
        for (const message of [...currentMessages].reverse()) {
          for (const part of message.content ?? []) {
            if (part.type !== 'tool' || part.id === undefined) continue
            const status = part.state?.status ?? 'running'
            const previous = emittedTools.get(part.id)
            if (part.name === 'question' || previous === status) continue
            emittedTools.set(part.id, status)
            yield {
              kind: 'tool-call',
              toolName: part.name ?? 'tool',
              status: status === 'completed' ? 'completed' : status === 'failed' || status === 'error' ? 'failed' : 'started',
              toolCallId: part.id,
              ...(part.state?.input === undefined ? {} : { detail: JSON.stringify(part.state.input).slice(0, 2_000) }),
            }
          }
        }
        for (const form of forms) {
          if (emittedInteractions.has(form.id)) continue
          emittedInteractions.add(form.id)
          const fields = interactionFieldsOf(form)
          yield {
            kind: 'interaction-request',
            interactionId: form.id,
            title: form.title || 'Agent 需要你的确认',
            ...(fields.length === 0 ? {} : { body: fields.map(field => field.description ?? field.title).join('\n') }),
            fields,
          }
        }
        if (active[sessionId]?.type !== 'running') {
          if (session.outcome === 'succeeded' || session.outcome === 'failed' || session.outcome === 'interrupted') {
            const reportError = await this.validateReport(input, local.directory)
            if (reportError !== undefined) {
              yield { kind: 'error', error: reportError }
              yield { kind: 'turn-end', reason: 'error', detail: reportError.message }
              return
            }
            if (session.outcome === 'succeeded') yield { kind: 'turn-end', reason: 'completed' }
            else if (session.outcome === 'interrupted') yield { kind: 'turn-end', reason: 'cancelled', ...(lastText === undefined ? {} : { detail: lastText }) }
            else {
              const error = sheError('internal', lastAssistantErrorOf(currentMessages) ?? lastText ?? 'OpenCode session failed', { retryable: true })
              yield { kind: 'error', error }
              yield { kind: 'turn-end', reason: 'error', detail: error.message }
            }
            return
          }
        }
        await wait(this.pollIntervalMs)
      }
    } finally {
      this.activePrompts.delete(sessionId)
    }
  }

  async cancel(sessionId: string, _reason?: string): Promise<void> {
    await this.client.interrupt(sessionId)
  }

  async replyInteraction(sessionId: string, interactionId: string, answer: AgentInteractionAnswer): Promise<void> {
    await this.client.replyForm(sessionId, interactionId, answer)
  }

  async close(): Promise<void> {
    for (const connection of await Promise.all([...this.mcpConnections.values()].map(item => item.catch(() => undefined)))) {
      await connection?.close().catch(() => undefined)
    }
    this.mcpConnections.clear()
    this.remoteMcpDirectories.clear()
    this.sessions.clear()
    this.activePrompts.clear()
  }

  private async ensureTeamMcp(directory: string): Promise<void> {
    if (this.options.enableTeamTools === false) return
    if (this.teamMcpServerUrl !== undefined) {
      await this.ensureRemoteMcp(directory)
      return
    }
    await this.ensureClientMcp(directory)
  }

  private async ensureRemoteMcp(directory: string): Promise<void> {
    const serverUrl = this.teamMcpServerUrl
    if (serverUrl === undefined || serverUrl === '') throw sheError('unavailable', 'OpenCode Team MCP endpoint is not configured')
    const existing = this.remoteMcpDirectories.get(directory)
    if (existing !== undefined) {
      await existing
      return
    }
    const registration = (async () => {
      const endpoint = new URL('api/experimental/mcp/she_team', this.options.baseUrl.replace(/\/+$/, '') + '/')
      endpoint.searchParams.set('location[directory]', directory)
      const fetchImpl = this.options.fetchImpl ?? fetch
      const response = await fetchImpl(endpoint, {
        method: 'PUT',
        headers: {
          authorization: `Basic ${Buffer.from(`${this.options.username}:${this.options.credential}`, 'utf8').toString('base64')}`,
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          config: {
            type: 'remote',
            url: serverUrl,
            codemode: false,
            ...(this.teamMcpAuthToken === undefined || this.teamMcpAuthToken === ''
              ? {}
              : { headers: { authorization: `Bearer ${this.teamMcpAuthToken}` } }),
          },
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw sheError('unavailable', `OpenCode Team MCP registration failed: HTTP ${String(response.status)}${detail === '' ? '' : ` ${detail.slice(0, 300)}`}`, { retryable: true })
      }
    })()
    this.remoteMcpDirectories.set(directory, registration)
    try {
      await registration
    } catch (error) {
      this.remoteMcpDirectories.delete(directory)
      throw error
    }
  }

  private async ensureClientMcp(directory: string): Promise<void> {
    if (this.options.enableTeamTools === false) return
    if (this.mcpConnections.has(directory)) {
      await this.mcpConnections.get(directory)
      return
    }
    const tools = createOpenCodeTeamTools({
      requestTool: async (toolName, input, sessionID) => {
        if (sessionID === undefined) throw new Error('OpenCode team tool request did not include a session id')
        const active = this.activePrompts.get(sessionID)
        if (active === undefined) throw new Error(`no active OpenCode prompt for session ${sessionID}`)
        return await active.context.requestTool(toolName, input)
      },
    })
    const headers: Record<string, string> = {
      authorization: `Basic ${Buffer.from(`${this.options.username}:${this.options.credential}`, 'utf8').toString('base64')}`,
    }
    const connection = this.options.createClientMcp === undefined
      ? Promise.resolve(connectOpenCodeClientMcp({
          url: this.options.baseUrl,
          name: TEAM_MCP_NAME,
          directory,
          headers,
          tools,
          ...(this.options.WebSocketImpl === undefined ? {} : { WebSocketImpl: this.options.WebSocketImpl }),
        }))
      : this.options.createClientMcp({
          url: this.options.baseUrl,
          name: TEAM_MCP_NAME,
          directory,
          headers,
          tools,
        })
    this.mcpConnections.set(directory, connection)
    try {
      const connected = await connection
      if (connected.ready !== undefined) {
        await Promise.race([
          connected.ready,
          new Promise<never>((_resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('OpenCode client-MCP initialize timed out')), 5_000)
            timer.unref()
          }),
        ])
      }
    } catch (error) {
      this.mcpConnections.delete(directory)
      throw error
    }
  }

  private async validateReport(input: RuntimePromptRequest, directory: string): Promise<SheError | undefined> {
    const reportPath = input.metadata?.reportPath
    if (reportPath === undefined || reportPath === '') return undefined
    const rel = relative(resolve(directory), resolve(reportPath))
    if (rel.startsWith('..') || isAbsolute(rel)) return sheError('report_outside_workspace', 'report path must stay inside the session workspace')
    try {
      const info = await stat(reportPath)
      if (!info.isFile()) return sheError('report_missing', 'report path is not a regular file')
      if (info.size > this.maxReportBytes) return sheError('report_too_large', `report exceeds ${String(this.maxReportBytes)} bytes`)
      return undefined
    } catch {
      return sheError('report_missing', 'report file was not written')
    }
  }
}
