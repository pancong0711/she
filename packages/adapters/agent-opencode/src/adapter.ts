/** OpenCode implementation of the SHE AgentAdapter contract. */

import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import type { AgentAdapter, AgentHostToolHandler, AgentHostToolRequest } from '@she/agent-sdk'
import type {
  AgentAdapterDescriptor,
  AgentEvent,
  AgentEventEnvelope,
  AgentHealth,
  AgentInteractionAnswer,
  AgentInteractionField,
  AgentModelRef,
  AgentPromptRequest,
  AgentSessionRef,
  AgentSessionSpec,
  AgentSessionStatus,
  SheError,
} from '@she/protocol'
import { makeCapabilitySet, sheError } from '@she/protocol'
import {
  OpenCodeClient,
  OpenCodeError,
  type OpenCodeActiveSessions,
  type OpenCodeMessageInfo,
  type OpenCodeSessionInfo,
} from './client.js'
import { SHE_OPENCODE_PERMISSION_RULES, type OpenCodePermissionRule } from './permissions.js'
import {
  connectOpenCodeClientMcp,
  type OpenCodeClientMcpConnection,
  type OpenCodeClientMcpTool,
  type OpenCodeWebSocketConstructor,
} from './client-mcp.js'
import { createOpenCodeTeamTools } from './team-tools.js'

export interface OpenCodeAgentAdapterOptions {
  readonly baseUrl: string
  readonly username: string
  readonly credential: string
  readonly timeoutMs?: number
  readonly promptTimeoutMs?: number
  readonly pollIntervalMs?: number
  readonly maxReportBytes?: number
  readonly permissionRules?: readonly OpenCodePermissionRule[]
  readonly client?: OpenCodeClient
  /** Host-known agent identity used by host-mediated Team MCP tools. */
  readonly agentId?: string
  readonly hostTools?: AgentHostToolHandler
  readonly enableTeamTools?: boolean
  readonly createClientMcp?: (options: {
    readonly url: string
    readonly name: string
    readonly directory: string
    readonly headers: Readonly<Record<string, string>>
    readonly tools: readonly OpenCodeClientMcpTool[]
  }) => Promise<OpenCodeClientMcpConnection>
  readonly WebSocketImpl?: OpenCodeWebSocketConstructor
}

function assistantMessageText(message: OpenCodeMessageInfo): string {
  if (message.type !== 'assistant') return ''
  const contentText = Array.isArray(message.content)
    ? message.content
        .filter(part => part.type === 'text' && typeof part.text === 'string')
        .map(part => part.text ?? '')
        .join('')
    : ''
  return (contentText || message.text || '').trim()
}

/** Messages are returned newest-first; combine assistant text newer than the prompt. */
function textAfterPrompt(messages: readonly OpenCodeMessageInfo[], promptMessageId: string): string | undefined {
  const promptIndex = messages.findIndex(message => message.id === promptMessageId)
  if (promptIndex < 0) return undefined
  const text = messages
    .slice(0, promptIndex)
    .reverse()
    .map(assistantMessageText)
    .filter(value => value !== '')
    .join('\n\n')
    .trim()
  return text === '' ? undefined : text
}

function lastAssistantErrorOf(messages: readonly OpenCodeMessageInfo[]): string | undefined {
  for (const message of messages) {
    if (message.type !== 'assistant') continue
    const detail = message.error?.message?.trim()
    if (detail !== undefined && detail !== '') return detail
  }
  for (const message of messages) {
    if (message.type === 'idle' && message.error?.message?.trim() !== undefined) return message.error?.message?.trim()
  }
  return undefined
}

function interactionFieldsOf(form: import('./client.js').OpenCodeFormInfo): readonly AgentInteractionField[] {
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

/**
 * OpenCode agent adapter.
 *
 * The current OpenCode HttpApi prompt endpoint is asynchronous: prompt returns
 * a message id immediately, then session outcome/messages are polled until a
 * terminal outcome is visible. This adapter converts that polling model into
 * the SHE AgentAdapter event stream.
 */
export class OpenCodeAgentAdapter implements AgentAdapter {
  readonly descriptor: AgentAdapterDescriptor = {
    adapterId: 'opencode',
    displayName: 'OpenCode',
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

  private readonly client: OpenCodeClient
  private readonly baseUrl: string
  private readonly authorization: string
  private readonly promptTimeoutMs: number
  private readonly pollIntervalMs: number
  private readonly maxReportBytes: number
  private readonly permissionRules: readonly OpenCodePermissionRule[]
  private readonly sessionDirectories = new Map<string, string>()
  private readonly sessionModels = new Map<string, AgentModelRef>()
  private readonly mcpConnections = new Map<string, Promise<OpenCodeClientMcpConnection>>()
  private readonly activeHostRequests = new Map<string, (toolName: string, input: Readonly<Record<string, unknown>>) => Promise<unknown>>()
  private readonly agentId: string | undefined
  private readonly hostTools: AgentHostToolHandler | undefined
  private readonly enableTeamTools: boolean
  private readonly createClientMcp: OpenCodeAgentAdapterOptions['createClientMcp']
  private readonly WebSocketImpl: OpenCodeWebSocketConstructor | undefined

  constructor(options: OpenCodeAgentAdapterOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.authorization = `Basic ${Buffer.from(`${options.username}:${options.credential}`, 'utf8').toString('base64')}`
    this.client = options.client ?? new OpenCodeClient({
      baseUrl: options.baseUrl,
      username: options.username,
      credential: options.credential,
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    })
    this.promptTimeoutMs = options.promptTimeoutMs ?? 30 * 60_000
    this.pollIntervalMs = options.pollIntervalMs ?? 250
    this.maxReportBytes = options.maxReportBytes ?? 2 * 1024 * 1024
    this.permissionRules = options.permissionRules ?? SHE_OPENCODE_PERMISSION_RULES
    this.agentId = options.agentId
    this.hostTools = options.hostTools
    this.enableTeamTools = options.enableTeamTools !== false
    this.createClientMcp = options.createClientMcp
    this.WebSocketImpl = options.WebSocketImpl
    if (this.pollIntervalMs < 1) throw new OpenCodeError('invalid_request', 'pollIntervalMs must be positive')
  }

  async health(): Promise<AgentHealth> {
    try {
      const info = await this.client.info()
      return {
        adapterId: this.descriptor.adapterId,
        ok: true,
        ...(info.version === undefined ? {} : { version: info.version }),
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
    const directory = spec.workspace.path
    if (directory === undefined || directory.trim() === '') {
      throw new OpenCodeError('invalid_request', 'OpenCode requires workspace.path')
    }
    const sessionId = await this.client.createSession({
      title: spec.metadata?.title ?? `SHE ${spec.sessionKey}`,
      directory,
      ...(spec.model === undefined ? {} : {
        model: {
          providerID: spec.model.providerId,
          id: spec.model.modelId,
          ...((spec.model.variant ?? spec.model.effort) === undefined
            ? {}
            : { variant: spec.model.variant ?? spec.model.effort }),
        },
      }),
      permissions: this.permissionRules,
    })
    this.sessionDirectories.set(sessionId, directory)
    if (spec.model !== undefined) this.sessionModels.set(sessionId, spec.model)
    return {
      adapterId: this.descriptor.adapterId,
      sessionId,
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
      workspace: { key: sessionId },
      createdAt: Date.now(),
    }
  }

  async *prompt(input: AgentPromptRequest): AsyncIterable<AgentEventEnvelope> {
    let sequence = 0
    const nextEvent = (event: AgentEvent): AgentEventEnvelope => {
      sequence += 1
      return {
        eventId: randomUUID(),
        sessionId: input.sessionId,
        sequence,
        emittedAt: Date.now(),
        event,
      }
    }

    if (input.model !== undefined && !sameModel(this.sessionModels.get(input.sessionId), input.model)) {
      try {
        await this.client.switchModel(input.sessionId, {
          providerID: input.model.providerId,
          id: input.model.modelId,
          ...((input.model.variant ?? input.model.effort) === undefined
            ? {}
            : { variant: input.model.variant ?? input.model.effort }),
        })
        this.sessionModels.set(input.sessionId, input.model)
      } catch (error) {
        const mapped = toSheError(error)
        yield nextEvent({ kind: 'error', error: mapped })
        yield nextEvent({ kind: 'turn-end', reason: 'error', detail: mapped.message })
        return
      }
    }

    if (this.enableTeamTools && this.hostTools?.enabled === true && this.agentId !== undefined) {
      this.activeHostRequests.set(input.sessionId, async (toolName, toolInput) => {
        const requestId = randomUUID()
        const request: AgentHostToolRequest = { requestId, toolName, input: toolInput }
        return await this.hostTools!.handleToolRequest(request, {
          agentId: this.agentId!,
          sessionId: input.metadata?.agentSessionId ?? input.sessionId,
          promptId: input.promptId,
          requestId,
          ...(input.metadata?.taskId === undefined ? {} : { taskId: input.metadata.taskId }),
          ...(input.metadata?.topicId === undefined ? {} : { topicId: input.metadata.topicId }),
          ...(input.metadata?.workspaceId === undefined ? {} : { workspaceId: input.metadata.workspaceId }),
        })
      })
      try {
        await this.ensureClientMcp(input.sessionId)
      } catch (error) {
        this.activeHostRequests.delete(input.sessionId)
        const mapped = toSheError(error)
        yield nextEvent({ kind: 'error', error: mapped })
        yield nextEvent({ kind: 'turn-end', reason: 'error', detail: mapped.message })
        return
      }
    }
    const startedAt = Date.now()
    const baseline = await this.client.messages(input.sessionId).catch((): OpenCodeMessageInfo[] => [])
    const baselineIds = new Set(baseline.flatMap(message => message.id === undefined ? [] : [message.id]))
    const promptMessageId = await this.client.prompt(input.sessionId, input.text)
    let emittedText = ''
    let started = false
    const emittedInteractions = new Set<string>()
    const emittedTools = new Map<string, string>()

    try {
    while (true) {
      if (input.signal?.aborted === true) {
        await this.client.interrupt(input.sessionId).catch(() => undefined)
        yield nextEvent({
          kind: 'turn-end',
          reason: 'cancelled',
          detail: 'prompt was cancelled by the caller',
        })
        return
      }
      if (Date.now() - startedAt > this.promptTimeoutMs) {
        await this.client.interrupt(input.sessionId).catch(() => undefined)
        const error = sheError('timeout', 'OpenCode prompt timed out', { retryable: true })
        yield nextEvent({ kind: 'error', error })
        yield nextEvent({ kind: 'turn-end', reason: 'error', detail: error.message })
        return
      }

      let session: OpenCodeSessionInfo
      let active: Awaited<ReturnType<OpenCodeClient['getActiveSessions']>>
      let messages: readonly OpenCodeMessageInfo[]
      let forms: Awaited<ReturnType<OpenCodeClient['forms']>>
      try {
        ;[session, active, messages, forms] = await Promise.all([
          this.client.getSession(input.sessionId),
          this.client.getActiveSessions().catch((): OpenCodeActiveSessions => ({})),
          this.client.messages(input.sessionId).catch((): readonly OpenCodeMessageInfo[] => []),
          this.client.forms(input.sessionId).catch((): Awaited<ReturnType<OpenCodeClient['forms']>> => []),
        ])
      } catch (error) {
        const mapped = toSheError(error)
        yield nextEvent({ kind: 'error', error: mapped })
        yield nextEvent({ kind: 'turn-end', reason: 'error', detail: mapped.message })
        return
      }

      const promptSeen = messages.some(message => message.id === promptMessageId)
      const newMessageSeen = messages.some(message => message.id !== undefined && !baselineIds.has(message.id))
      // A reused OpenCode session can still expose the previous turn's terminal
      // outcome before the new prompt starts. Never treat that stale outcome as
      // completion: require the newly submitted prompt or an active execution.
      started = started || promptSeen || newMessageSeen || active[input.sessionId]?.type === 'running'
      if (!started) {
        if (Date.now() - startedAt > 10_000) {
          const error = sheError('unavailable', 'OpenCode did not accept the prompt within 10 seconds', { retryable: true })
          yield nextEvent({ kind: 'error', error })
          yield nextEvent({ kind: 'turn-end', reason: 'error', detail: error.message })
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
          if (delta !== '') yield nextEvent({ kind: 'text-delta', text: delta })
        } else if (lastText !== emittedText) {
          yield nextEvent({ kind: 'text-delta', text: lastText })
        }
        emittedText = lastText
      }

      // Surface tool progress and interactive questions while the turn is active.
      for (const message of [...currentMessages].reverse()) {
        for (const part of message.content ?? []) {
          if (part.type !== 'tool' || part.id === undefined) continue
          const status = part.state?.status ?? 'running'
          const previous = emittedTools.get(part.id)
          if (part.name === 'question') continue
          if (previous === status) continue
          emittedTools.set(part.id, status)
          yield nextEvent({
            kind: 'tool-call',
            toolName: part.name ?? 'tool',
            status: status === 'completed' ? 'completed' : status === 'failed' || status === 'error' ? 'failed' : 'started',
            toolCallId: part.id,
            ...(part.state?.input === undefined ? {} : { detail: JSON.stringify(part.state.input).slice(0, 2_000) }),
          })
        }
      }
      for (const form of forms) {
        const interactionId = form.id
        if (emittedInteractions.has(interactionId)) continue
        emittedInteractions.add(interactionId)
        const fields = interactionFieldsOf(form)
        yield nextEvent({
          kind: 'interaction-request',
          interactionId,
          title: form.title || 'Agent 需要你的确认',
          ...(fields.length === 0 ? {} : { body: fields.map(field => field.description ?? field.title).join('\n') }),
          fields,
        })
      }

      if (active[input.sessionId]?.type !== 'running') {
        if (session.outcome === 'succeeded' || session.outcome === 'failed' || session.outcome === 'interrupted') {
          const reportError = await this.validateReport(input)
          if (reportError !== undefined) {
            yield nextEvent({ kind: 'error', error: reportError })
            yield nextEvent({ kind: 'turn-end', reason: 'error', detail: reportError.message })
            return
          }
          if (session.outcome === 'succeeded') {
            yield nextEvent({ kind: 'turn-end', reason: 'completed' })
          } else if (session.outcome === 'interrupted') {
            yield nextEvent({ kind: 'turn-end', reason: 'cancelled', ...(lastText === undefined ? {} : { detail: lastText }) })
          } else {
            const error = sheError('internal', lastAssistantErrorOf(currentMessages) ?? lastText ?? 'OpenCode session failed', { retryable: true })
            yield nextEvent({ kind: 'error', error })
            yield nextEvent({ kind: 'turn-end', reason: 'error', detail: error.message })
          }
          return
        }
      }
      await wait(this.pollIntervalMs)
    }
    } finally {
      this.activeHostRequests.delete(input.sessionId)
    }
  }

  async selectModel(sessionId: string, model: AgentModelRef): Promise<void> {
    await this.client.switchModel(sessionId, {
      providerID: model.providerId,
      id: model.modelId,
      ...((model.variant ?? model.effort) === undefined ? {} : { variant: model.variant ?? model.effort }),
    })
    this.sessionModels.set(sessionId, model)
  }

  async cancel(sessionId: string, _reason?: string): Promise<void> {
    await this.client.interrupt(sessionId)
  }

  async replyInteraction(
    sessionId: string,
    interactionId: string,
    answer: AgentInteractionAnswer,
  ): Promise<void> {
    await this.client.replyForm(sessionId, interactionId, answer)
  }

  async status(sessionId: string): Promise<AgentSessionStatus> {
    const [session, active] = await Promise.all([
      this.client.getSession(sessionId),
      this.client.getActiveSessions().catch((): OpenCodeActiveSessions => ({})),
    ])
    if (active[sessionId]?.type === 'running') {
      return { sessionId, state: 'busy', lastActivityAt: Date.now() }
    }
    if (session.outcome === 'failed') return { sessionId, state: 'failed', lastActivityAt: Date.now() }
    return { sessionId, state: 'idle', lastActivityAt: Date.now() }
  }

  async dispose(_sessionId: string): Promise<void> {
    // OpenCode sessions are persistent; disposal is handled by explicit
    // control-plane policy rather than adapter teardown.
  }

  private async ensureClientMcp(sessionId: string): Promise<void> {
    const directory = this.sessionDirectories.get(sessionId)
    if (directory === undefined) throw new Error(`OpenCode session workspace is unknown: ${sessionId}`)
    const existing = this.mcpConnections.get(directory)
    if (existing !== undefined) {
      await existing
      return
    }
    const tools = createOpenCodeTeamTools({
      requestTool: async (toolName, input, openCodeSessionID) => {
        if (openCodeSessionID === undefined) throw new Error('OpenCode team tool request did not include a session id')
        const handler = this.activeHostRequests.get(openCodeSessionID)
        if (handler === undefined) throw new Error(`no active OpenCode prompt for session ${openCodeSessionID}`)
        return await handler(toolName, input)
      },
    })
    const connection = this.createClientMcp === undefined
      ? Promise.resolve(connectOpenCodeClientMcp({
          url: this.baseUrl,
          name: 'she_team',
          directory,
          headers: this.webSocketHeaders(),
          tools,
          ...(this.WebSocketImpl === undefined ? {} : { WebSocketImpl: this.WebSocketImpl }),
        }))
      : this.createClientMcp({
          url: this.baseUrl,
          name: 'she_team',
          directory,
          headers: this.webSocketHeaders(),
          tools,
        })
    this.mcpConnections.set(directory, connection)
    try {
      await connection
    } catch (error) {
      this.mcpConnections.delete(directory)
      throw error
    }
  }

  private webSocketHeaders(): Readonly<Record<string, string>> {
    return {
      authorization: this.authorization,
    }
  }

  private async validateReport(input: AgentPromptRequest): Promise<SheError | undefined> {
    const reportPath = input.metadata?.reportPath
    if (reportPath === undefined || reportPath === '') return undefined
    const directory = this.sessionDirectories.get(input.sessionId)
    if (directory !== undefined) {
      const rel = relative(resolve(directory), resolve(reportPath))
      if (rel.startsWith('..') || isAbsolute(rel)) {
        return sheError('report_outside_workspace', 'report path must stay inside the session workspace')
      }
    }
    try {
      const info = await stat(reportPath)
      if (!info.isFile()) return sheError('report_missing', 'report path is not a regular file')
      if (info.size > this.maxReportBytes) {
        return sheError('report_too_large', `report exceeds ${String(this.maxReportBytes)} bytes`)
      }
      return undefined
    } catch {
      return sheError('report_missing', 'report file was not written')
    }
  }
}
