/** SHE AgentAdapter for the in-sandbox Qoder HTTP bridge. */

import { randomUUID } from 'node:crypto'
import type { AgentAdapter } from '@she/agent-sdk'
import {
  makeCapabilitySet,
  sheError,
  type AgentAdapterDescriptor,
  type AgentEvent,
  type AgentEventEnvelope,
  type AgentHealth,
  type AgentInteractionAnswer,
  type AgentModelOptionView,
  type AgentModelRef,
  type AgentPromptRequest,
  type AgentSessionRef,
  type AgentSessionSpec,
  type AgentSessionStatus,
} from '@she/protocol'
import { QoderBridgeClient } from './client.js'
import type { QoderBridgeStreamEvent, QoderBridgeToolRequest } from './protocol.js'
import type { QoderTeamToolName } from './team-tools.js'

export interface QoderTeamToolInvocationContext {
  readonly agentId: string
  readonly sessionId: string
  readonly promptId: string
  readonly requestId: string
  readonly toolName: QoderTeamToolName
  readonly taskId?: string
  readonly topicId?: string
}

export interface QoderAgentTeamToolsOptions {
  readonly enabled: boolean
  readonly handleToolRequest: (
    request: QoderBridgeToolRequest,
    context: QoderTeamToolInvocationContext,
  ) => Promise<unknown>
}

export interface QoderAgentAdapterOptions {
  readonly baseUrl: string
  readonly fetchImpl?: typeof fetch
  readonly promptTimeoutMs?: number
  readonly defaultModel?: AgentModelRef
  /** Host-known agent identity used by host-mediated Team MCP tools. */
  readonly agentId?: string
  readonly teamTools?: QoderAgentTeamToolsOptions
}

interface SessionState {
  readonly workspacePath: string
  readonly model?: AgentModelRef
  status: AgentSessionStatus['state']
  qoderSessionId?: string
}

interface MappingState {
  readonly seenText: Set<string>
  readonly toolNames: Map<string, string>
  sawTerminal: boolean
  sawText: boolean
  sessionId?: string
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function contentOf(message: unknown): readonly Record<string, unknown>[] {
  const record = objectValue(message)
  const content = record?.content
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  return Array.isArray(content)
    ? content.flatMap(item => objectValue(item) === undefined ? [] : [objectValue(item)!])
    : []
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function toolResultPart(record: Record<string, unknown>): boolean {
  return record.type === 'tool_result'
}

/** Map one raw Qoder SDK message into zero or more SHE events. */
export function mapQoderSdkMessage(message: unknown, state: MappingState): readonly AgentEvent[] {
  const record = objectValue(message)
  if (record === undefined) return []
  const sessionId = stringValue(record.session_id)
  if (sessionId !== undefined) state.sessionId = sessionId
  const type = stringValue(record.type)
  if (type === 'assistant') {
    const nested = objectValue(record.message)
    const messageId = stringValue(nested?.id) ?? stringValue(record.uuid) ?? 'assistant'
    const events: AgentEvent[] = []
    for (const part of contentOf(nested ?? record)) {
      const partType = stringValue(part.type)
      if (partType === 'text') {
        const text = stringValue(part.text)
        if (text === undefined) continue
        const key = `${messageId}:${text}`
        if (state.seenText.has(key)) continue
        state.seenText.add(key)
        state.sawText = true
        events.push({ kind: 'text-delta', text })
      } else if (partType === 'thinking') {
        const text = stringValue(part.thinking)
        if (text !== undefined) events.push({ kind: 'reasoning-delta', text })
      } else if (partType === 'tool_use') {
        const toolName = stringValue(part.name) ?? 'unknown'
        const toolUseId = stringValue(part.id)
        if (toolUseId !== undefined) state.toolNames.set(toolUseId, toolName)
        events.push({ kind: 'tool-call', toolName, status: 'started' })
      }
    }
    return events
  }
  if (type === 'user') {
    const events: AgentEvent[] = []
    for (const part of contentOf(record.message ?? record)) {
      if (!toolResultPart(part)) continue
      const toolUseId = stringValue(part.tool_use_id)
      const toolName = toolUseId === undefined ? 'unknown' : (state.toolNames.get(toolUseId) ?? 'unknown')
      const failed = part.is_error === true
      events.push({
        kind: 'tool-call',
        toolName,
        status: failed ? 'failed' : 'completed',
        ...(failed && typeof part.content === 'string' ? { detail: part.content } : {}),
      })
    }
    return events
  }
  if (type === 'result') {
    const events: AgentEvent[] = []
    const isError = record.is_error === true
      || (typeof record.subtype === 'string' && (record.subtype.startsWith('error') || record.subtype === 'error_during_execution'))
    const usage = objectValue(record.usage) ?? objectValue(objectValue(record.message)?.usage)
    if (usage !== undefined) {
      const inputTokens = numberValue(usage.input_tokens ?? usage.inputTokens)
      const outputTokens = numberValue(usage.output_tokens ?? usage.outputTokens)
      const totalTokens = numberValue(usage.total_tokens ?? usage.totalTokens)
      if (inputTokens !== undefined || outputTokens !== undefined || totalTokens !== undefined) {
        events.push({
          kind: 'usage',
          ...(inputTokens === undefined ? {} : { inputTokens }),
          ...(outputTokens === undefined ? {} : { outputTokens }),
          ...(totalTokens === undefined ? {} : { totalTokens }),
        })
      }
    }
    if (!state.sawText) {
      const resultText = stringValue(record.result)
      if (resultText !== undefined) {
        state.sawText = true
        events.push({ kind: 'text-delta', text: resultText })
      }
    }
    state.sawTerminal = true
    events.push({
      kind: 'turn-end',
      reason: isError ? 'error' : 'completed',
      ...(isError ? { detail: stringValue(record.result) ?? 'Qoder returned an error result' } : {}),
    })
    return events
  }
  if (type === 'error' || type === 'error_notification') {
    state.sawTerminal = true
    const error = sheError(
      'unavailable',
      stringValue(record.error) ?? stringValue(record.message) ?? 'Qoder streaming error',
      { retryable: true },
    )
    return [{ kind: 'error', error }, { kind: 'turn-end', reason: 'error', detail: error.message }]
  }
  return []
}

function createMappingState(): MappingState {
  return { seenText: new Set(), toolNames: new Map(), sawTerminal: false, sawText: false }
}

function permissionEvent(event: Extract<QoderBridgeStreamEvent, { type: 'permission-request' }>): AgentEvent {
  return {
    kind: 'interaction-request',
    interactionId: event.interactionId,
    title: `Qoder permission: ${event.toolName}`,
    body: JSON.stringify({ input: event.input, ...(event.decisionReason === undefined ? {} : { reason: event.decisionReason }) }, null, 2),
    fields: [
      {
        key: 'decision',
        title: 'Decision',
        type: 'select',
        required: true,
        options: [
          { value: 'allow', label: 'Allow' },
          { value: 'deny', label: 'Deny' },
        ],
      },
      { key: 'message', title: 'Reason / denial message', type: 'text' },
    ],
  }
}

export class QoderAgentAdapter implements AgentAdapter {
  readonly descriptor: AgentAdapterDescriptor = {
    adapterId: 'qoder',
    displayName: 'Qoder CN',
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

  private readonly client: QoderBridgeClient
  private readonly promptTimeoutMs: number
  private readonly defaultModel: AgentModelRef | undefined
  private readonly agentId: string | undefined
  private readonly teamTools: QoderAgentTeamToolsOptions | undefined
  private readonly sessions = new Map<string, SessionState>()

  constructor(options: QoderAgentAdapterOptions) {
    this.client = new QoderBridgeClient({
      baseUrl: options.baseUrl,
      ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    })
    this.promptTimeoutMs = options.promptTimeoutMs ?? 30 * 60_000
    this.defaultModel = options.defaultModel
    this.agentId = options.agentId
    this.teamTools = options.teamTools
  }

  async listModels(): Promise<readonly AgentModelOptionView[]> {
    const result = await this.client.listModels()
    return result.models.map(model => ({
      providerId: 'qoder',
      modelId: model.id,
      ...(model.name === undefined ? {} : { name: model.name }),
      variants: [],
    }))
  }

  async health(): Promise<AgentHealth> {
    try {
      const health = await this.client.health()
      const protocolMajor = health.protocolVersion.split('.')[0]
      const compatible = protocolMajor === '1'
      return {
        adapterId: this.descriptor.adapterId,
        ok: health.ok && compatible,
        version: health.bridgeVersion,
        ...(health.detail === undefined && compatible
          ? {}
          : { detail: compatible ? health.detail : `Qoder bridge protocol ${health.protocolVersion} is not compatible with adapter protocol 1.x` }),
        checkedAt: health.checkedAt,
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
    const sessionId = randomUUID()
    const workspacePath = spec.workspace.path ?? '/workspace'
    const model = spec.model ?? this.defaultModel
    const view = await this.client.createSession({
      sessionId,
      sessionKey: spec.sessionKey,
      workspacePath,
      ...(model === undefined ? {} : { model: model.modelId }),
      ...(this.teamTools?.enabled === true ? { teamTools: true } : {}),
    })
    this.sessions.set(sessionId, {
      workspacePath,
      ...(model === undefined ? {} : { model }),
      status: 'ready',
      ...(view.qoderSessionId === undefined ? {} : { qoderSessionId: view.qoderSessionId }),
    })
    return {
      adapterId: this.descriptor.adapterId,
      sessionId,
      sessionKey: spec.sessionKey,
      workspace: spec.workspace,
      createdAt: view.createdAt,
    }
  }

  async resumeSession(sessionId: string): Promise<AgentSessionRef> {
    const existing = this.sessions.get(sessionId)
    const workspacePath = existing?.workspacePath ?? '/workspace'
    const view = await this.client.createSession({
      sessionId,
      workspacePath,
      resume: true,
      ...(this.teamTools?.enabled === true ? { teamTools: true } : {}),
    })
    if (existing === undefined) {
      this.sessions.set(sessionId, { workspacePath, ...(this.defaultModel === undefined ? {} : { model: this.defaultModel }), status: 'idle' })
    }
    return {
      adapterId: this.descriptor.adapterId,
      sessionId,
      sessionKey: view.sessionKey,
      workspace: { key: 'workspace', path: workspacePath },
      createdAt: view.createdAt,
    }
  }

  async *prompt(input: AgentPromptRequest): AsyncIterable<AgentEventEnvelope> {
    let sequence = 0
    const envelope = (event: AgentEvent): AgentEventEnvelope => {
      sequence += 1
      return { eventId: randomUUID(), sessionId: input.sessionId, sequence, emittedAt: Date.now(), event }
    }
    const state = this.sessions.get(input.sessionId) ?? {
      workspacePath: '/workspace',
      ...(this.defaultModel === undefined ? {} : { model: this.defaultModel }),
      status: 'idle' as const,
    }
    this.sessions.set(input.sessionId, state)
    if (input.signal?.aborted === true) {
      yield envelope({ kind: 'turn-end', reason: 'cancelled', detail: 'prompt was cancelled by the caller' })
      return
    }
    state.status = 'busy'
    const mapping = createMappingState()
    const timeout = AbortSignal.timeout(this.promptTimeoutMs)
    const signal = input.signal === undefined ? timeout : AbortSignal.any([input.signal, timeout])
    try {
      for await (const event of this.client.prompt(input.sessionId, {
        promptId: input.promptId,
        text: input.text,
        ...(input.metadata?.modelId === undefined ? {} : { model: input.metadata.modelId }),
      }, signal)) {
        if (event.type === 'sdk') {
          for (const mapped of mapQoderSdkMessage(event.message, mapping)) yield envelope(mapped)
          if (mapping.sessionId !== undefined) state.qoderSessionId = mapping.sessionId
          continue
        }
        if (event.type === 'tool-request') {
          const handler = this.teamTools?.handleToolRequest
          if (this.teamTools?.enabled !== true || handler === undefined || this.agentId === undefined) {
            await this.client.replyToolRequest(input.sessionId, event.requestId, {
              ok: false,
              error: { code: 'forbidden', message: 'SHE Team tools are not enabled for this agent session' },
            }).catch(() => undefined)
            continue
          }
          try {
            const result = await handler(event, {
              agentId: this.agentId,
              sessionId: input.metadata?.agentSessionId ?? input.sessionId,
              promptId: input.promptId,
              requestId: event.requestId,
              toolName: event.toolName as QoderTeamToolName,
              ...(input.metadata?.taskId === undefined ? {} : { taskId: input.metadata.taskId }),
              ...(input.metadata?.topicId === undefined ? {} : { topicId: input.metadata.topicId }),
            })
            await this.client.replyToolRequest(input.sessionId, event.requestId, { ok: true, result })
          } catch (error) {
            const record = typeof error === 'object' && error !== null ? error as Record<string, unknown> : {}
            await this.client.replyToolRequest(input.sessionId, event.requestId, {
              ok: false,
              error: {
                code: typeof record.code === 'string' ? record.code : 'unavailable',
                message: error instanceof Error ? error.message : String(error),
              },
            }).catch(() => undefined)
          }
          continue
        }
        if (event.type === 'permission-request') {
          yield envelope(permissionEvent(event))
          continue
        }
        if (event.type === 'bridge-error') {
          const error = sheError('unavailable', event.message, { retryable: true })
          yield envelope({ kind: 'error', error })
          if (!mapping.sawTerminal) {
            mapping.sawTerminal = true
            yield envelope({ kind: 'turn-end', reason: 'error', detail: error.message })
          }
          continue
        }
        if (!mapping.sawTerminal) {
          mapping.sawTerminal = true
          yield envelope({ kind: 'turn-end', reason: 'completed' })
        }
      }
      state.status = 'idle'
    } catch (error) {
      if (signal.aborted) {
        const reason = timeout.aborted ? 'timeout' : 'cancelled'
        const message = reason === 'cancelled' ? 'Qoder prompt was cancelled' : 'Qoder prompt timed out'
        if (reason === 'cancelled') {
          yield envelope({ kind: 'turn-end', reason: 'cancelled', detail: message })
        } else {
          const mapped = sheError('timeout', message, { retryable: true })
          yield envelope({ kind: 'error', error: mapped })
          yield envelope({ kind: 'turn-end', reason: 'error', detail: message })
        }
      } else {
        const mapped = sheError('unavailable', error instanceof Error ? error.message : String(error), { retryable: true })
        yield envelope({ kind: 'error', error: mapped })
        yield envelope({ kind: 'turn-end', reason: 'error', detail: mapped.message })
      }
      state.status = 'failed'
    }
  }

  async cancel(sessionId: string, _reason?: string): Promise<void> {
    await this.client.cancel(sessionId).catch(() => undefined)
    const state = this.sessions.get(sessionId)
    if (state !== undefined) state.status = 'idle'
  }

  async status(sessionId: string): Promise<AgentSessionStatus> {
    try {
      const view = await this.client.getSession(sessionId)
      return {
        sessionId,
        state: view.status,
        ...(view.lastActivityAt === undefined ? {} : { lastActivityAt: view.lastActivityAt }),
        ...(view.detail === undefined ? {} : { detail: view.detail }),
      }
    } catch {
      return { sessionId, state: this.sessions.get(sessionId)?.status ?? 'idle' }
    }
  }

  async replyInteraction(sessionId: string, interactionId: string, answer: AgentInteractionAnswer): Promise<void> {
    const rawDecision = answer.decision
    const decision = Array.isArray(rawDecision) ? rawDecision[0] : rawDecision
    if (decision !== 'allow' && decision !== 'deny') throw new Error('interaction decision must be allow or deny')
    const rawMessage = answer.message
    const message = Array.isArray(rawMessage) ? rawMessage[0] : rawMessage
    await this.client.replyInteraction(sessionId, interactionId, {
      decision,
      ...(message === undefined || message === '' ? {} : { message }),
    })
  }

  async dispose(sessionId: string, options: { readonly deleteTranscript?: boolean } = {}): Promise<void> {
    await this.client.dispose(sessionId, options).catch(() => undefined)
    const state = this.sessions.get(sessionId)
    if (state !== undefined) state.status = 'closed'
    this.sessions.delete(sessionId)
  }
}
