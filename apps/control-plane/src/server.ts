/** HTTP/JSON-over-Unix-socket gateway.v1 server for the SHE control plane. */

import { chmod, mkdir, readFile, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { ArtifactRepository, Clock, EventStore, SheDomainEvent, StoredEvent } from '@she/core'
import type {
  CapabilitySet,
  GatewayCommandInvocation,
  GatewayCommandRequest,
  GatewayCommandResult,
  GatewayHealth,
  GatewayHello,
  GatewayInteractionRequest,
  GatewayInteractionResult,
  GatewayMessageEvent,
  GatewayMessageRequest,
  GatewayMessageResult,
  GatewayServerEvent,
  GatewaySnapshot,
  GatewayTaskSnapshot,
  GatewayWelcome,
  GatewayWorkerHealth,
  GatewaySchedulerHealth,
  AgentRuntimeStatus,
  ArtifactListItem,
  AgentDiagnosticsView,
  AgentInstanceView,
  AgentSessionView,
  CancelTaskRequest,
  ConversationBindingView,
  CreateAgentSessionRequest,
  CreateConversationBindingRequest,
  CreateTopicRequest,
  CreateScheduleRequest,
  ScheduleDetailView,
  ScheduleRunView,
  ScheduleView,
  SheError,
  RetryTaskRequest,
  SubmitTaskRequest,
  SubmitTaskResponse,
  TaskDetailView,
  TopicDetailView,
  UpdateAgentRegistrationRequest,
  TopicSummaryView,
  UpdateTopicRequest,
  UpdateScheduleRequest,
} from '@she/protocol'
import {
  CHANNEL_CAPABILITIES_V1,
  GATEWAY_PROTOCOL_VERSION,
  makeCapabilitySet,
  sheError,
} from '@she/protocol'

export interface ControlPlaneHandlers {
  command(command: GatewayCommandInvocation): Promise<GatewayCommandResult>
  message(message: GatewayMessageEvent): Promise<GatewayMessageResult>
  interaction(input: GatewayInteractionRequest['interaction']): Promise<GatewayInteractionResult>
  snapshot(): Promise<GatewaySnapshot>
}

export interface TopicQueryHandlers {
  listTopics(): Promise<readonly TopicSummaryView[]>
  getTopic(topicId: string): Promise<TopicDetailView | undefined>
  listBindings(topicId: string): Promise<readonly ConversationBindingView[]>
  listSessions(topicId: string): Promise<readonly AgentSessionView[]>
  createTopic(input: CreateTopicRequest): Promise<TopicDetailView>
  updateTopic(topicId: string, input: UpdateTopicRequest): Promise<TopicDetailView>
  archiveTopic(topicId: string): Promise<TopicDetailView>
  createBinding(topicId: string, input: CreateConversationBindingRequest): Promise<ConversationBindingView>
  unbind(bindingId: string): Promise<ConversationBindingView>
  createSession(topicId: string, input: CreateAgentSessionRequest): Promise<AgentSessionView>
  resumeSession(sessionId: string): Promise<AgentSessionView>
  closeSession(sessionId: string): Promise<AgentSessionView>
}

export interface AgentTaskManagementHandlers {
  listAgents(): Promise<readonly AgentInstanceView[]>
  updateAgent(agentId: string, input: UpdateAgentRegistrationRequest): Promise<AgentInstanceView | undefined>
  refreshAgentHealth(agentId: string): Promise<AgentInstanceView | undefined>
  getAgentDiagnostics(agentId: string): Promise<AgentDiagnosticsView | undefined>
  listTasks(query: { readonly topicId?: string; readonly status?: string; readonly limit?: number; readonly offset?: number }): Promise<readonly GatewayTaskSnapshot[]>
  getTask(taskId: string): Promise<TaskDetailView | undefined>
  cancelTask(taskId: string, input: CancelTaskRequest): Promise<TaskDetailView>
  retryTask(taskId: string, input: RetryTaskRequest): Promise<SubmitTaskResponse>
  submitTask(input: SubmitTaskRequest): Promise<SubmitTaskResponse>
  listSessions(query: { readonly topicId?: string; readonly agentId?: string; readonly conversationKey?: string }): Promise<readonly AgentSessionView[]>
}

export interface ScheduleManagementHandlers {
  listSchedules(query: { readonly topicId?: string; readonly status?: string; readonly limit?: number; readonly offset?: number }): Promise<readonly ScheduleView[]>
  getSchedule(scheduleId: string): Promise<ScheduleDetailView | undefined>
  createSchedule(input: CreateScheduleRequest): Promise<ScheduleDetailView>
  updateSchedule(scheduleId: string, input: UpdateScheduleRequest): Promise<ScheduleDetailView>
  pauseSchedule(scheduleId: string): Promise<ScheduleDetailView>
  resumeSchedule(scheduleId: string): Promise<ScheduleDetailView>
  runScheduleNow(scheduleId: string): Promise<ScheduleDetailView>
  listScheduleRuns(scheduleId: string): Promise<readonly ScheduleRunView[]>
}

export type GatewayEventMapper = (stored: StoredEvent<SheDomainEvent>) => GatewayServerEvent | undefined

export interface ControlPlaneServerOptions {
  readonly socketPath: string
  readonly token?: string
  readonly serverVersion: string
  readonly capabilities?: CapabilitySet
  readonly handlers: ControlPlaneHandlers
  readonly topics?: TopicQueryHandlers
  readonly agentTasks?: AgentTaskManagementHandlers
  readonly schedules?: ScheduleManagementHandlers
  readonly eventStore: EventStore
  readonly eventMapper?: GatewayEventMapper
  readonly eventPollIntervalMs?: number
  readonly heartbeatIntervalMs?: number
  readonly eventBatchSize?: number
  readonly clock?: Clock
  readonly maxBodyBytes?: number
  readonly workerStatus?: () => Promise<GatewayWorkerHealth> | GatewayWorkerHealth
  readonly schedulerStatus?: () => Promise<GatewaySchedulerHealth> | GatewaySchedulerHealth
  readonly agentStatus?: () => Promise<AgentRuntimeStatus> | AgentRuntimeStatus
  readonly artifacts?: ArtifactRepository
  readonly artifactRoot?: string
  readonly requestShutdown?: () => void
}

export class ControlPlaneHttpError extends Error {
  readonly status: number
  readonly error: SheError

  constructor(status: number, error: SheError) {
    super(error.message)
    this.name = 'ControlPlaneHttpError'
    this.status = status
    this.error = error
  }
}

const SYSTEM_CLOCK: Clock = { now: () => Date.now() }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function wait(ms: number): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms)
    timer.unref()
  })
}

function asSheError(error: unknown): SheError {
  if (error instanceof ControlPlaneHttpError) return error.error
  return sheError('internal', error instanceof Error ? error.message : String(error), { retryable: false })
}

function jsonWrite(response: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  response.end(body)
}

function resultOk<T>(value: T): { ok: true; value: T } {
  return { ok: true, value }
}

function resultErr(error: SheError): { ok: false; error: SheError } {
  return { ok: false, error }
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function parseBoundedInt(raw: string | null, name: string, defaultValue: number, min: number, max: number): number {
  if (raw === null || raw.trim() === '') return defaultValue
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ControlPlaneHttpError(400, sheError('invalid_request', `${name} must be an integer between ${min} and ${max}`))
  }
  return value
}

function optionalStringArray(value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) return undefined
  return value as readonly string[]
}

function isCreateTopicRequest(value: unknown): value is CreateTopicRequest {
  if (!isRecord(value)) return false
  return typeof value.title === 'string'
    && typeof value.workspaceKey === 'string'
    && (value.description === undefined || typeof value.description === 'string')
    && (value.defaultAgentId === undefined || typeof value.defaultAgentId === 'string')
    && (value.conversationKey === undefined || typeof value.conversationKey === 'string')
    && (value.concurrencyPolicy === undefined
      || value.concurrencyPolicy === 'serial'
      || value.concurrencyPolicy === 'per-agent'
      || value.concurrencyPolicy === 'per-session'
      || value.concurrencyPolicy === 'parallel')
    && (value.tags === undefined || optionalStringArray(value.tags) !== undefined)
}

function isUpdateTopicRequest(value: unknown): value is UpdateTopicRequest {
  if (!isRecord(value)) return false
  return (value.title === undefined || typeof value.title === 'string')
    && (value.description === undefined || value.description === null || typeof value.description === 'string')
    && (value.workspaceKey === undefined || typeof value.workspaceKey === 'string')
    && (value.defaultAgentId === undefined || value.defaultAgentId === null || typeof value.defaultAgentId === 'string')
    && (value.concurrencyPolicy === undefined
      || value.concurrencyPolicy === 'serial'
      || value.concurrencyPolicy === 'per-agent'
      || value.concurrencyPolicy === 'per-session'
      || value.concurrencyPolicy === 'parallel')
    && (value.tags === undefined || value.tags === null || optionalStringArray(value.tags) !== undefined)
    && (value.status === undefined || value.status === 'active' || value.status === 'paused' || value.status === 'archived')
}

function isCreateBindingRequest(value: unknown): value is CreateConversationBindingRequest {
  if (!isRecord(value) || typeof value.conversationKey !== 'string') return false
  return (value.channel === undefined || typeof value.channel === 'string')
    && (value.externalChatId === undefined || typeof value.externalChatId === 'string')
    && (value.externalThreadId === undefined || typeof value.externalThreadId === 'string')
    && (value.displayName === undefined || typeof value.displayName === 'string')
}

function isSubmitTaskRequest(value: unknown): value is SubmitTaskRequest {
  if (!isRecord(value) || typeof value.request !== 'string' || value.request.trim() === '') return false
  return (value.topicId === undefined || typeof value.topicId === 'string')
    && (value.conversationKey === undefined || typeof value.conversationKey === 'string')
    && (value.workspaceKey === undefined || typeof value.workspaceKey === 'string')
    && (value.title === undefined || typeof value.title === 'string')
    && (value.agentId === undefined || typeof value.agentId === 'string')
    && (value.agentSessionId === undefined || typeof value.agentSessionId === 'string')
    && (value.sessionMode === undefined || value.sessionMode === 'new' || value.sessionMode === 'reuse' || value.sessionMode === 'resume')
    && (value.sandboxName === undefined || typeof value.sandboxName === 'string')
    && (value.idempotencyKey === undefined || typeof value.idempotencyKey === 'string')
    && (value.scheduleId === undefined || typeof value.scheduleId === 'string')
}

function isUpdateAgentRequest(value: unknown): value is UpdateAgentRegistrationRequest {
  if (!isRecord(value)) return false
  return (value.enabled === undefined || typeof value.enabled === 'boolean')
    && (value.displayName === undefined || value.displayName === null || typeof value.displayName === 'string')
}

function isCancelTaskRequest(value: unknown): value is CancelTaskRequest {
  return isRecord(value) && (value.reason === undefined || typeof value.reason === 'string')
}

function isRetryTaskRequest(value: unknown): value is RetryTaskRequest {
  if (!isRecord(value)) return false
  return (value.request === undefined || typeof value.request === 'string')
    && (value.agentId === undefined || typeof value.agentId === 'string')
    && (value.agentSessionId === undefined || typeof value.agentSessionId === 'string')
    && (value.sessionMode === undefined || value.sessionMode === 'new' || value.sessionMode === 'reuse' || value.sessionMode === 'resume')
    && (value.title === undefined || typeof value.title === 'string')
}

function isCreateSessionRequest(value: unknown): value is CreateAgentSessionRequest {
  if (!isRecord(value) || typeof value.agentId !== 'string') return false
  const states = ['starting', 'ready', 'busy', 'idle', 'failed', 'closed']
  return (value.adapterId === undefined || typeof value.adapterId === 'string')
    && (value.sandboxName === undefined || typeof value.sandboxName === 'string')
    && (value.workspaceKey === undefined || typeof value.workspaceKey === 'string')
    && (value.externalSessionId === undefined || typeof value.externalSessionId === 'string')
    && (value.state === undefined || (typeof value.state === 'string' && states.includes(value.state)))
}

function isScheduleTrigger(value: unknown): value is CreateScheduleRequest['trigger'] {
  if (!isRecord(value)) return false
  if (value.type === 'once') return typeof value.at === 'number' && Number.isSafeInteger(value.at)
  if (value.type === 'interval') {
    return typeof value.everyMs === 'number' && Number.isSafeInteger(value.everyMs)
      && (value.startAt === undefined || (typeof value.startAt === 'number' && Number.isSafeInteger(value.startAt)))
  }
  if (value.type === 'cron') {
    return typeof value.expression === 'string' && value.expression.trim() !== ''
      && typeof value.timezone === 'string' && value.timezone.trim() !== ''
  }
  return false
}

function isCreateScheduleRequest(value: unknown): value is CreateScheduleRequest {
  if (!isRecord(value)) return false
  return typeof value.topicId === 'string' && value.topicId.trim() !== ''
    && typeof value.title === 'string'
    && typeof value.request === 'string' && value.request.trim() !== ''
    && isScheduleTrigger(value.trigger)
    && (value.missedRunPolicy === undefined || value.missedRunPolicy === 'skip' || value.missedRunPolicy === 'run_once')
    && (value.agentId === undefined || typeof value.agentId === 'string')
    && (value.agentSessionId === undefined || typeof value.agentSessionId === 'string')
    && (value.sessionMode === undefined || value.sessionMode === 'new' || value.sessionMode === 'reuse' || value.sessionMode === 'resume')
    && (value.priority === undefined || value.priority === 'interactive' || value.priority === 'background' || value.priority === 'batch')
    && (value.risk === undefined || value.risk === 'read-only' || value.risk === 'workspace-write' || value.risk === 'network')
}

function isUpdateScheduleRequest(value: unknown): value is UpdateScheduleRequest {
  if (!isRecord(value)) return false
  return (value.title === undefined || typeof value.title === 'string')
    && (value.request === undefined || typeof value.request === 'string')
    && (value.trigger === undefined || isScheduleTrigger(value.trigger))
    && (value.missedRunPolicy === undefined || value.missedRunPolicy === 'skip' || value.missedRunPolicy === 'run_once')
    && (value.agentId === undefined || value.agentId === null || typeof value.agentId === 'string')
    && (value.agentSessionId === undefined || value.agentSessionId === null || typeof value.agentSessionId === 'string')
    && (value.sessionMode === undefined || value.sessionMode === 'new' || value.sessionMode === 'reuse' || value.sessionMode === 'resume')
    && (value.priority === undefined || value.priority === 'interactive' || value.priority === 'background' || value.priority === 'batch')
    && (value.risk === undefined || value.risk === 'read-only' || value.risk === 'workspace-write' || value.risk === 'network')
}

function topicHandlerError(error: unknown): { status: number; error: SheError } {
  const code = (error as { readonly code?: unknown } | null)?.code
  const message = error instanceof Error ? error.message : String(error)
  if (code === 'invalid_request') return { status: 400, error: sheError('invalid_request', message) }
  if (code === 'not_found') return { status: 404, error: sheError('not_found', message) }
  if (code === 'conflict') return { status: 409, error: sheError('conflict', message) }
  if (code === 'invalid_transition') return { status: 409, error: sheError('conflict', message) }
  return { status: 500, error: asSheError(error) }
}

/**
 * Map persisted SHE domain events to gateway server events.
 *
 * Topic lifecycle events are intentionally not exposed to channel adapters in
 * v1; they can be added later as optional event types.
 */
export function mapDomainEventToGateway(stored: StoredEvent<SheDomainEvent>): GatewayServerEvent | undefined {
  const event = stored.event
  const base = {
    eventId: event.eventId,
    sequence: stored.sequence,
    cursor: stored.cursor,
    emittedAt: event.occurredAt,
  }
  if (event.aggregateType === 'task' && event.type === 'task.enqueued') {
    const payload = event.payload as {
      taskId: string
      topicId: string
      seq: number
      queuePosition: number
    }
    return {
      type: 'task',
      event: {
        ...base,
        type: 'task.accepted',
        taskId: payload.taskId,
        topicId: payload.topicId,
        taskRef: String(payload.seq),
        queuePosition: payload.queuePosition,
      },
    }
  }
  if (event.aggregateType === 'task' && event.type === 'task.status_changed') {
    const payload = event.payload as {
      taskId: string
      topicId: string
      from: string
      to: string
      reason?: string
      error?: { code: string; message: string; retryable?: boolean }
    }
    if (payload.to === 'succeeded') {
      return {
        type: 'task',
        event: {
          ...base,
          type: 'task.completed',
          taskId: payload.taskId,
          topicId: payload.topicId,
        },
      }
    }
    if (payload.to === 'failed' || payload.to === 'needs_attention' || payload.to === 'interrupted' || payload.to === 'cancelled') {
      const error = payload.error === undefined
        ? sheError(payload.to === 'cancelled' ? 'cancelled' : 'internal', payload.reason ?? `task ${payload.to}`, {
            retryable: payload.to === 'failed' || payload.to === 'needs_attention',
          })
        : sheError('internal', payload.error.message, {
            retryable: payload.error.retryable ?? false,
            details: { domainCode: payload.error.code },
          })
      return {
        type: 'task',
        event: {
          ...base,
          type: 'task.failed',
          taskId: payload.taskId,
          topicId: payload.topicId,
          error,
        },
      }
    }
    return {
      type: 'task',
      event: {
        ...base,
        type: 'task.progress',
        taskId: payload.taskId,
        topicId: payload.topicId,
        stage: payload.to,
        ...(payload.reason === undefined ? {} : { detail: payload.reason }),
      },
    }
  }
  if (event.aggregateType === 'task' && event.type === 'task.agent_event') {
    const payload = event.payload as {
      taskId: string
      topicId: string
      event:
        | { kind: 'text-delta'; text: string }
        | { kind: 'reasoning-delta'; text: string }
        | { kind: 'tool-call'; toolName: string; status: 'started' | 'completed' | 'failed'; detail?: string }
        | { kind: 'usage'; inputTokens?: number; outputTokens?: number; totalTokens?: number }
    }
    const agentEvent = payload.event
    if (agentEvent.kind === 'text-delta') {
      return {
        type: 'task',
        event: {
          ...base,
          type: 'agent.delta',
          taskId: payload.taskId,
          topicId: payload.topicId,
          text: agentEvent.text,
          channel: 'text',
        },
      }
    }
    if (agentEvent.kind === 'reasoning-delta') {
      return {
        type: 'task',
        event: {
          ...base,
          type: 'agent.delta',
          taskId: payload.taskId,
          topicId: payload.topicId,
          text: agentEvent.text,
          channel: 'reasoning',
        },
      }
    }
    if (agentEvent.kind === 'tool-call') {
      return {
        type: 'task',
        event: {
          ...base,
          type: 'tool.call',
          taskId: payload.taskId,
          topicId: payload.topicId,
          toolName: agentEvent.toolName,
          status: agentEvent.status,
          ...(agentEvent.detail === undefined ? {} : { detail: agentEvent.detail }),
        },
      }
    }
    return undefined
  }
  if (event.aggregateType === 'artifact' && event.type === 'artifact.created') {
    const payload = event.payload as {
      artifactId: string
      taskId: string
      kind: 'report' | 'output' | 'diff'
      fileName: string
      bytes: number
    }
    return {
      type: 'task',
      event: {
        ...base,
        type: 'artifact.created',
        taskId: payload.taskId,
        topicId: '',
        artifact: {
          id: payload.artifactId,
          fileName: payload.fileName,
          bytes: payload.bytes,
          taskId: payload.taskId,
        },
      },
    }
  }
  return undefined
}

/**
 * SHE control-plane gateway.v1 server.
 *
 * Transport: HTTP/JSON over a Unix domain socket; events are NDJSON.
 * The server is deliberately thin: task semantics are delegated to
 * `ControlPlaneHandlers`, while event replay/cursor rules stay here.
 */
export class ControlPlaneServer {
  private readonly socketPath: string
  private readonly token: string | undefined
  private readonly serverVersion: string
  private readonly capabilities: CapabilitySet
  private readonly handlers: ControlPlaneHandlers
  private readonly topics: TopicQueryHandlers | undefined
  private readonly agentTasks: AgentTaskManagementHandlers | undefined
  private readonly schedules: ScheduleManagementHandlers | undefined
  private readonly eventStore: EventStore
  private readonly eventMapper: GatewayEventMapper
  private readonly eventPollIntervalMs: number
  private readonly heartbeatIntervalMs: number
  private readonly eventBatchSize: number
  private readonly clock: Clock
  private readonly maxBodyBytes: number
  private readonly workerStatus: (() => Promise<GatewayWorkerHealth> | GatewayWorkerHealth) | undefined
  private readonly schedulerStatus: (() => Promise<GatewaySchedulerHealth> | GatewaySchedulerHealth) | undefined
  private readonly agentStatus: (() => Promise<AgentRuntimeStatus> | AgentRuntimeStatus) | undefined
  private readonly artifacts: ArtifactRepository | undefined
  private readonly artifactRoot: string | undefined
  private readonly requestShutdown: (() => void) | undefined
  private httpServer: Server | undefined
  private readonly streams = new Set<ServerResponse>()

  constructor(options: ControlPlaneServerOptions) {
    if (options.socketPath.trim() === '') throw new Error('socketPath must not be empty')
    this.socketPath = options.socketPath
    this.token = options.token
    this.serverVersion = options.serverVersion
    this.capabilities = options.capabilities ?? makeCapabilitySet(CHANNEL_CAPABILITIES_V1)
    this.handlers = options.handlers
    this.topics = options.topics
    this.agentTasks = options.agentTasks
    this.schedules = options.schedules
    this.eventStore = options.eventStore
    this.eventMapper = options.eventMapper ?? mapDomainEventToGateway
    this.eventPollIntervalMs = options.eventPollIntervalMs ?? 500
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 15_000
    this.eventBatchSize = options.eventBatchSize ?? 100
    this.clock = options.clock ?? SYSTEM_CLOCK
    this.maxBodyBytes = options.maxBodyBytes ?? 1_048_576
    this.workerStatus = options.workerStatus
    this.schedulerStatus = options.schedulerStatus
    this.agentStatus = options.agentStatus
    this.artifacts = options.artifacts
    this.artifactRoot = options.artifactRoot
    this.requestShutdown = options.requestShutdown
    if (this.eventPollIntervalMs < 1) throw new Error('eventPollIntervalMs must be positive')
    if (this.eventBatchSize < 1) throw new Error('eventBatchSize must be positive')
  }

  async start(): Promise<void> {
    if (this.httpServer !== undefined) return
    await mkdir(dirname(this.socketPath), { recursive: true, mode: 0o700 })
    await chmod(dirname(this.socketPath), 0o700).catch(() => undefined)
    await unlink(this.socketPath).catch(() => undefined)
    const server = createServer((request, response) => {
      void this.handle(request, response)
    })
    this.httpServer = server
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(this.socketPath, () => resolve())
    })
    await chmod(this.socketPath, 0o600)
  }

  async close(): Promise<void> {
    const server = this.httpServer
    this.httpServer = undefined
    for (const stream of this.streams) stream.destroy()
    this.streams.clear()
    if (server !== undefined) {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
    await unlink(this.socketPath).catch(() => undefined)
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      if (!this.authorized(request)) {
        jsonWrite(response, 401, resultErr(sheError('unauthorized', 'missing or invalid bearer token')))
        return
      }
      const url = new URL(request.url ?? '/', 'http://localhost')
      if (request.method === 'GET' && url.pathname === '/v1/health') {
        const worker = this.workerStatus === undefined ? undefined : await this.workerStatus()
        const scheduler = this.schedulerStatus === undefined ? undefined : await this.schedulerStatus()
        const health: GatewayHealth = {
          status: 'ok',
          service: 'she-control-plane',
          version: this.serverVersion,
          protocolVersion: GATEWAY_PROTOCOL_VERSION,
          capabilities: this.capabilities,
          checkedAt: this.clock.now(),
          ...(worker === undefined ? {} : { worker }),
          ...(scheduler === undefined ? {} : { scheduler }),
        }
        jsonWrite(response, 200, health)
        return
      }
      if (request.method === 'GET' && url.pathname === '/v1/topics') {
        if (this.topics === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'topic management is not configured')))
          return
        }
        jsonWrite(response, 200, resultOk(await this.topics.listTopics()))
        return
      }
      if (request.method === 'POST' && url.pathname === '/v1/topics') {
        if (this.topics === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'topic management is not configured')))
          return
        }
        const body = await this.readJson(request)
        if (!isCreateTopicRequest(body)) {
          jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid create topic request')))
          return
        }
        try {
          jsonWrite(response, 200, resultOk(await this.topics.createTopic(body)))
        } catch (error) {
          const mapped = topicHandlerError(error)
          jsonWrite(response, mapped.status, resultErr(mapped.error))
        }
        return
      }
      const topicMatch = /^\/v1\/topics\/([^/]+)$/.exec(url.pathname)
      if (request.method === 'GET' && topicMatch !== null) {
        if (this.topics === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'topic management is not configured')))
          return
        }
        const topic = await this.topics.getTopic(decodeURIComponent(topicMatch[1] ?? ''))
        if (topic === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'topic not found')))
          return
        }
        jsonWrite(response, 200, resultOk(topic))
        return
      }
      if (request.method === 'PATCH' && topicMatch !== null) {
        if (this.topics === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'topic management is not configured')))
          return
        }
        const body = await this.readJson(request)
        if (!isUpdateTopicRequest(body)) {
          jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid update topic request')))
          return
        }
        try {
          jsonWrite(response, 200, resultOk(await this.topics.updateTopic(decodeURIComponent(topicMatch[1] ?? ''), body)))
        } catch (error) {
          const mapped = topicHandlerError(error)
          jsonWrite(response, mapped.status, resultErr(mapped.error))
        }
        return
      }
      const topicArchiveMatch = /^\/v1\/topics\/([^/]+)\/archive$/.exec(url.pathname)
      if (request.method === 'POST' && topicArchiveMatch !== null) {
        if (this.topics === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'topic management is not configured')))
          return
        }
        try {
          jsonWrite(response, 200, resultOk(await this.topics.archiveTopic(decodeURIComponent(topicArchiveMatch[1] ?? ''))))
        } catch (error) {
          const mapped = topicHandlerError(error)
          jsonWrite(response, mapped.status, resultErr(mapped.error))
        }
        return
      }
      const topicSessionsMatch = /^\/v1\/topics\/([^/]+)\/sessions$/.exec(url.pathname)
      if (request.method === 'POST' && topicSessionsMatch !== null) {
        if (this.topics === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'topic management is not configured')))
          return
        }
        const body = await this.readJson(request)
        if (!isCreateSessionRequest(body)) {
          jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid create agent session request')))
          return
        }
        try {
          jsonWrite(response, 200, resultOk(await this.topics.createSession(decodeURIComponent(topicSessionsMatch[1] ?? ''), body)))
        } catch (error) {
          const mapped = topicHandlerError(error)
          jsonWrite(response, mapped.status, resultErr(mapped.error))
        }
        return
      }
      if (request.method === 'GET' && topicSessionsMatch !== null) {
        if (this.topics === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'topic management is not configured')))
          return
        }
        jsonWrite(response, 200, resultOk(await this.topics.listSessions(decodeURIComponent(topicSessionsMatch[1] ?? ''))))
        return
      }
      const topicBindingsMatch = /^\/v1\/topics\/([^/]+)\/bindings$/.exec(url.pathname)
      if (request.method === 'POST' && topicBindingsMatch !== null) {
        if (this.topics === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'topic management is not configured')))
          return
        }
        const body = await this.readJson(request)
        if (!isCreateBindingRequest(body)) {
          jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid create conversation binding request')))
          return
        }
        try {
          jsonWrite(response, 200, resultOk(await this.topics.createBinding(decodeURIComponent(topicBindingsMatch[1] ?? ''), body)))
        } catch (error) {
          const mapped = topicHandlerError(error)
          jsonWrite(response, mapped.status, resultErr(mapped.error))
        }
        return
      }
      if (request.method === 'GET' && topicBindingsMatch !== null) {
        if (this.topics === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'topic management is not configured')))
          return
        }
        jsonWrite(response, 200, resultOk(await this.topics.listBindings(decodeURIComponent(topicBindingsMatch[1] ?? ''))))
        return
      }
      const bindingMatch = /^\/v1\/bindings\/([^/]+)$/.exec(url.pathname)
      if (request.method === 'DELETE' && bindingMatch !== null) {
        if (this.topics === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'topic management is not configured')))
          return
        }
        try {
          jsonWrite(response, 200, resultOk(await this.topics.unbind(decodeURIComponent(bindingMatch[1] ?? ''))))
        } catch (error) {
          const mapped = topicHandlerError(error)
          jsonWrite(response, mapped.status, resultErr(mapped.error))
        }
        return
      }
      const sessionActionMatch = /^\/v1\/sessions\/([^/]+)\/(resume|close)$/.exec(url.pathname)
      if (request.method === 'POST' && sessionActionMatch !== null) {
        if (this.topics === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'topic management is not configured')))
          return
        }
        try {
          const sessionId = decodeURIComponent(sessionActionMatch[1] ?? '')
          const action = sessionActionMatch[2]
          const value = action === 'resume'
            ? await this.topics.resumeSession(sessionId)
            : await this.topics.closeSession(sessionId)
          jsonWrite(response, 200, resultOk(value))
        } catch (error) {
          const mapped = topicHandlerError(error)
          jsonWrite(response, mapped.status, resultErr(mapped.error))
        }
        return
      }
      if (request.method === 'GET' && url.pathname === '/v1/agent-registry') {
        if (this.agentTasks === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'agent registry is not configured')))
          return
        }
        jsonWrite(response, 200, resultOk(await this.agentTasks.listAgents()))
        return
      }
      const agentDiagnosticsMatch = /^\/v1\/agents\/([^/]+)\/diagnostics$/.exec(url.pathname)
      if (request.method === 'GET' && agentDiagnosticsMatch !== null) {
        if (this.agentTasks === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'agent registry is not configured')))
          return
        }
        try {
          const diagnostics = await this.agentTasks.getAgentDiagnostics(decodeURIComponent(agentDiagnosticsMatch[1] ?? ''))
          if (diagnostics === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'agent not found')))
          else jsonWrite(response, 200, resultOk(diagnostics))
        } catch (error) {
          const mapped = topicHandlerError(error)
          jsonWrite(response, mapped.status, resultErr(mapped.error))
        }
        return
      }
      const agentHealthMatch = /^\/v1\/agents\/([^/]+)\/health$/.exec(url.pathname)
      if (request.method === 'POST' && agentHealthMatch !== null) {
        if (this.agentTasks === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'agent registry is not configured')))
          return
        }
        try {
          const agent = await this.agentTasks.refreshAgentHealth(decodeURIComponent(agentHealthMatch[1] ?? ''))
          if (agent === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'agent not found')))
          else jsonWrite(response, 200, resultOk(agent))
        } catch (error) {
          const mapped = topicHandlerError(error)
          jsonWrite(response, mapped.status, resultErr(mapped.error))
        }
        return
      }
      const agentMatch = /^\/v1\/agents\/([^/]+)$/.exec(url.pathname)
      if (request.method === 'PATCH' && agentMatch !== null) {
        if (this.agentTasks === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'agent registry is not configured')))
          return
        }
        const body = await this.readJson(request)
        if (!isUpdateAgentRequest(body)) {
          jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid agent update request')))
          return
        }
        try {
          const agent = await this.agentTasks.updateAgent(decodeURIComponent(agentMatch[1] ?? ''), body)
          if (agent === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'agent not found')))
          else jsonWrite(response, 200, resultOk(agent))
        } catch (error) {
          const mapped = topicHandlerError(error)
          jsonWrite(response, mapped.status, resultErr(mapped.error))
        }
        return
      }
      if (request.method === 'GET' && url.pathname === '/v1/schedules') {
        if (this.schedules === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'schedule management is not configured')))
          return
        }
        const topicId = url.searchParams.get('topicId') ?? undefined
        const status = url.searchParams.get('status') ?? undefined
        const limit = parseBoundedInt(url.searchParams.get('limit'), 'limit', 100, 1, 500)
        const offset = parseBoundedInt(url.searchParams.get('offset'), 'offset', 0, 0, 100_000)
        jsonWrite(response, 200, resultOk(await this.schedules.listSchedules({
          ...(topicId === undefined ? {} : { topicId }),
          ...(status === undefined ? {} : { status }),
          limit,
          offset,
        })))
        return
      }
      if (request.method === 'POST' && url.pathname === '/v1/schedules') {
        if (this.schedules === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'schedule management is not configured')))
          return
        }
        const body = await this.readJson(request)
        if (!isCreateScheduleRequest(body)) {
          jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid create schedule request')))
          return
        }
        try {
          jsonWrite(response, 200, resultOk(await this.schedules.createSchedule(body)))
        } catch (error) {
          const mapped = topicHandlerError(error)
          jsonWrite(response, mapped.status, resultErr(mapped.error))
        }
        return
      }
      const scheduleActionMatch = /^\/v1\/schedules\/([^/]+)\/(pause|resume|run-now)$/.exec(url.pathname)
      if (request.method === 'POST' && scheduleActionMatch !== null) {
        if (this.schedules === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'schedule management is not configured')))
          return
        }
        try {
          const scheduleId = decodeURIComponent(scheduleActionMatch[1] ?? '')
          const action = scheduleActionMatch[2]
          const value = action === 'pause'
            ? await this.schedules.pauseSchedule(scheduleId)
            : action === 'resume'
              ? await this.schedules.resumeSchedule(scheduleId)
              : await this.schedules.runScheduleNow(scheduleId)
          jsonWrite(response, 200, resultOk(value))
        } catch (error) {
          const mapped = topicHandlerError(error)
          jsonWrite(response, mapped.status, resultErr(mapped.error))
        }
        return
      }
      const scheduleRunsMatch = /^\/v1\/schedules\/([^/]+)\/runs$/.exec(url.pathname)
      if (request.method === 'GET' && scheduleRunsMatch !== null) {
        if (this.schedules === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'schedule management is not configured')))
          return
        }
        try {
          jsonWrite(response, 200, resultOk(await this.schedules.listScheduleRuns(decodeURIComponent(scheduleRunsMatch[1] ?? ''))))
        } catch (error) {
          const mapped = topicHandlerError(error)
          jsonWrite(response, mapped.status, resultErr(mapped.error))
        }
        return
      }
      const scheduleDetailMatch = /^\/v1\/schedules\/([^/]+)$/.exec(url.pathname)
      if (request.method === 'GET' && scheduleDetailMatch !== null) {
        if (this.schedules === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'schedule management is not configured')))
          return
        }
        const schedule = await this.schedules.getSchedule(decodeURIComponent(scheduleDetailMatch[1] ?? ''))
        if (schedule === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'schedule not found')))
        else jsonWrite(response, 200, resultOk(schedule))
        return
      }
      if (request.method === 'PATCH' && scheduleDetailMatch !== null) {
        if (this.schedules === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'schedule management is not configured')))
          return
        }
        const body = await this.readJson(request)
        if (!isUpdateScheduleRequest(body)) {
          jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid update schedule request')))
          return
        }
        try {
          jsonWrite(response, 200, resultOk(await this.schedules.updateSchedule(decodeURIComponent(scheduleDetailMatch[1] ?? ''), body)))
        } catch (error) {
          const mapped = topicHandlerError(error)
          jsonWrite(response, mapped.status, resultErr(mapped.error))
        }
        return
      }
      if (request.method === 'POST' && url.pathname === '/v1/tasks') {
        if (this.agentTasks === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'task submission is not configured')))
          return
        }
        const body = await this.readJson(request)
        if (!isSubmitTaskRequest(body)) {
          jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid task submit request')))
          return
        }
        try {
          jsonWrite(response, 200, resultOk(await this.agentTasks.submitTask(body)))
        } catch (error) {
          const mapped = topicHandlerError(error)
          jsonWrite(response, mapped.status, resultErr(mapped.error))
        }
        return
      }
      if (request.method === 'GET' && url.pathname === '/v1/tasks') {
        if (this.agentTasks === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'task management is not configured')))
          return
        }
        const topicId = url.searchParams.get('topicId') ?? undefined
        const status = url.searchParams.get('status') ?? undefined
        const limit = parseBoundedInt(url.searchParams.get('limit'), 'limit', 200, 1, 500)
        const offset = parseBoundedInt(url.searchParams.get('offset'), 'offset', 0, 0, 100_000)
        jsonWrite(response, 200, resultOk(await this.agentTasks.listTasks({
          ...(topicId === undefined ? {} : { topicId }),
          ...(status === undefined ? {} : { status }),
          limit,
          offset,
        })))
        return
      }
      const taskActionMatch = /^\/v1\/tasks\/([^/]+)\/(cancel|retry)$/.exec(url.pathname)
      if (request.method === 'POST' && taskActionMatch !== null) {
        if (this.agentTasks === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'task management is not configured')))
          return
        }
        const body = await this.readJson(request)
        try {
          const taskId = decodeURIComponent(taskActionMatch[1] ?? '')
          if (taskActionMatch[2] === 'cancel') {
            if (!isCancelTaskRequest(body)) {
              jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid cancel task request')))
              return
            }
            jsonWrite(response, 200, resultOk(await this.agentTasks.cancelTask(taskId, body)))
          } else {
            if (!isRetryTaskRequest(body)) {
              jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid retry task request')))
              return
            }
            jsonWrite(response, 200, resultOk(await this.agentTasks.retryTask(taskId, body)))
          }
        } catch (error) {
          const mapped = topicHandlerError(error)
          jsonWrite(response, mapped.status, resultErr(mapped.error))
        }
        return
      }
      const taskDetailMatch = /^\/v1\/tasks\/([^/]+)$/.exec(url.pathname)
      if (request.method === 'GET' && taskDetailMatch !== null) {
        if (this.agentTasks === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'task management is not configured')))
          return
        }
        const task = await this.agentTasks.getTask(decodeURIComponent(taskDetailMatch[1] ?? ''))
        if (task === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'task not found')))
        else jsonWrite(response, 200, resultOk(task))
        return
      }
      if (request.method === 'GET' && url.pathname === '/v1/sessions') {
        if (this.agentTasks === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'session management is not configured')))
          return
        }
        const topicId = url.searchParams.get('topicId') ?? undefined
        const agentId = url.searchParams.get('agentId') ?? undefined
        const conversationKey = url.searchParams.get('conversationKey') ?? undefined
        jsonWrite(response, 200, resultOk(await this.agentTasks.listSessions({
          ...(topicId === undefined ? {} : { topicId }),
          ...(agentId === undefined ? {} : { agentId }),
          ...(conversationKey === undefined ? {} : { conversationKey }),
        })))
        return
      }
      if (request.method === 'GET' && url.pathname === '/v1/agents') {
        if (this.agentStatus === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'agent status is not configured')))
          return
        }
        jsonWrite(response, 200, resultOk(await this.agentStatus()))
        return
      }
      if (request.method === 'POST' && url.pathname === '/v1/admin/shutdown') {
        if (this.requestShutdown === undefined) {
          jsonWrite(response, 503, resultErr(sheError('unavailable', 'shutdown callback is not configured')))
          return
        }
        jsonWrite(response, 200, resultOk({ shuttingDown: true }))
        this.requestShutdown()
        return
      }
      if (request.method === 'GET' && url.pathname === '/v1/artifacts') {
        if (this.artifacts === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'artifact store is not configured')))
          return
        }
        const taskId = url.searchParams.get('taskId')?.trim() ?? ''
        if (taskId === '') {
          jsonWrite(response, 400, resultErr(sheError('invalid_request', 'taskId query parameter is required')))
          return
        }
        const artifacts = await this.artifacts.listByTask(taskId)
        const value: ArtifactListItem[] = artifacts.map(artifact => ({
          id: artifact.id,
          fileName: artifact.fileName,
          bytes: artifact.bytes,
          sha256: artifact.sha256,
          taskId: artifact.taskId,
          downloadPath: `/v1/artifacts/${encodeURIComponent(artifact.id)}/download`,
        }))
        jsonWrite(response, 200, resultOk(value))
        return
      }
      if (request.method === 'GET' && /^\/v1\/artifacts\/[^/]+\/download$/.test(url.pathname)) {
        if (this.artifacts === undefined || this.artifactRoot === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'artifact download is not configured')))
          return
        }
        const artifactId = decodeURIComponent(url.pathname.split('/')[3] ?? '')
        const artifact = await this.artifacts.get(artifactId)
        if (artifact === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', `artifact not found: ${artifactId}`)))
          return
        }
        const storageRef = artifact.storageRef.replace(/\\/g, '/')
        const filePath = resolve(this.artifactRoot, storageRef)
        const rel = relative(resolve(this.artifactRoot), filePath)
        if (isAbsolute(storageRef) || rel.startsWith('..') || isAbsolute(rel)) {
          jsonWrite(response, 403, resultErr(sheError('forbidden', 'artifact storage path escapes the workspace')))
          return
        }
        try {
          const bytes = await readFile(filePath)
          response.writeHead(200, {
            'content-type': 'text/markdown; charset=utf-8',
            'content-length': bytes.byteLength,
            'content-disposition': `attachment; filename="${artifact.fileName.replace(/["\\\r\n]/g, '_')}"`,
            'cache-control': 'no-store',
          })
          response.end(bytes)
        } catch {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'artifact file is missing')))
        }
        return
      }
      if (request.method === 'POST' && url.pathname === '/v1/hello') {
        const body = await this.readJson(request)
        const hello = body as GatewayHello
        if (!Array.isArray(hello.protocolVersions) || !hello.protocolVersions.includes(GATEWAY_PROTOCOL_VERSION)) {
          jsonWrite(response, 400, resultErr(sheError('protocol_mismatch', 'gateway.v1 is required')))
          return
        }
        const welcome: GatewayWelcome = {
          protocolVersion: GATEWAY_PROTOCOL_VERSION,
          serverVersion: this.serverVersion,
          capabilities: this.capabilities,
        }
        jsonWrite(response, 200, welcome)
        return
      }
      if (request.method === 'POST' && url.pathname === '/v1/messages') {
        const body = await this.readJson(request) as Partial<GatewayMessageRequest>
        if (body.protocolVersion !== GATEWAY_PROTOCOL_VERSION
          || body.message === undefined
          || body.message.kind !== 'message'
          || typeof body.message.text !== 'string'
          || body.message.text.trim() === ''
          || typeof body.message.requestId !== 'string'
          || body.message.requestId.trim() === ''
          || body.message.actor === undefined
          || typeof body.message.actor.id !== 'string'
          || body.message.actor.id.trim() === ''
          || body.message.conversation === undefined
          || typeof body.message.conversation.id !== 'string'
          || body.message.conversation.id.trim() === '') {
          jsonWrite(response, 400, resultErr(sheError('protocol_mismatch', 'invalid message request')))
          return
        }
        try {
          const value = await this.handlers.message(body.message)
          jsonWrite(response, 200, resultOk(value))
        } catch (error) {
          const typed = error instanceof ControlPlaneHttpError ? error : undefined
          const code = (error as { readonly code?: unknown } | null)?.code
          if (typed !== undefined) jsonWrite(response, typed.status, resultErr(typed.error))
          else if (code === 'invalid_request') jsonWrite(response, 400, resultErr(sheError('invalid_request', error instanceof Error ? error.message : String(error))))
          else if (code === 'not_found') jsonWrite(response, 404, resultErr(sheError('not_found', error instanceof Error ? error.message : String(error))))
          else if (code === 'conflict') jsonWrite(response, 409, resultErr(sheError('conflict', error instanceof Error ? error.message : String(error))))
          else jsonWrite(response, 500, resultErr(asSheError(error)))
        }
        return
      }
      if (request.method === 'POST' && url.pathname === '/v1/commands') {
        const body = await this.readJson(request) as Partial<GatewayCommandRequest>
        if (body.protocolVersion !== GATEWAY_PROTOCOL_VERSION || body.command === undefined) {
          jsonWrite(response, 400, resultErr(sheError('protocol_mismatch', 'invalid command request')))
          return
        }
        try {
          const value = await this.handlers.command(body.command)
          jsonWrite(response, 200, resultOk(value))
        } catch (error) {
          const typed = error instanceof ControlPlaneHttpError ? error : undefined
          jsonWrite(response, typed?.status ?? 500, resultErr(asSheError(error)))
        }
        return
      }
      if (request.method === 'POST' && url.pathname === '/v1/interactions') {
        const body = await this.readJson(request) as Partial<GatewayInteractionRequest>
        if (body.protocolVersion !== GATEWAY_PROTOCOL_VERSION || body.interaction === undefined) {
          jsonWrite(response, 400, resultErr(sheError('protocol_mismatch', 'invalid interaction request')))
          return
        }
        try {
          const value = await this.handlers.interaction(body.interaction)
          jsonWrite(response, 200, resultOk(value))
        } catch (error) {
          const typed = error instanceof ControlPlaneHttpError ? error : undefined
          jsonWrite(response, typed?.status ?? 500, resultErr(asSheError(error)))
        }
        return
      }
      if (request.method === 'GET' && url.pathname === '/v1/snapshot') {
        try {
          jsonWrite(response, 200, resultOk(await this.handlers.snapshot()))
        } catch (error) {
          jsonWrite(response, 500, resultErr(asSheError(error)))
        }
        return
      }
      if (request.method === 'GET' && url.pathname === '/v1/events') {
        await this.handleEvents(url, request, response)
        return
      }
      jsonWrite(response, 404, resultErr(sheError('not_found', `unknown endpoint: ${request.method ?? '?'} ${url.pathname}`)))
    } catch (error) {
      if (!response.headersSent) jsonWrite(response, 500, resultErr(asSheError(error)))
      else response.destroy()
    }
  }

  private async handleEvents(url: URL, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const cursor = url.searchParams.get('cursor')
    if (cursor !== null) {
      let sequence: number
      try {
        sequence = Number(/^evt:([1-9][0-9]*)$/.exec(cursor)?.[1])
      } catch {
        sequence = NaN
      }
      if (!Number.isSafeInteger(sequence)) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', `invalid cursor: ${cursor}`)))
        return
      }
      const bounds = await this.eventStore.bounds()
      if (bounds.oldestSequence !== null && sequence < bounds.oldestSequence - 1) {
        jsonWrite(response, 409, resultErr(sheError('cursor_expired', 'event cursor is older than the replay window', {
          retryable: false,
          details: { cursor, oldestSequence: bounds.oldestSequence, newestSequence: bounds.newestSequence },
        })))
        return
      }
    }

    response.writeHead(200, {
      'content-type': 'application/x-ndjson',
      'cache-control': 'no-store',
      connection: 'keep-alive',
    })
    this.streams.add(response)
    let closed = false
    request.on('close', () => {
      closed = true
      this.streams.delete(response)
    })
    let currentCursor = cursor
    let lastWriteAt = this.clock.now()
    try {
      while (!closed && this.httpServer !== undefined) {
        const page = await this.eventStore.readAfter(currentCursor, this.eventBatchSize)
        for (const item of page.events) {
          currentCursor = item.cursor
          const mapped = this.eventMapper(item)
          if (mapped === undefined) continue
          response.write(`${JSON.stringify(mapped)}\n`)
          lastWriteAt = this.clock.now()
        }
        if (page.hasMore) continue
        if (this.clock.now() - lastWriteAt >= this.heartbeatIntervalMs) {
          const heartbeat: GatewayServerEvent = { type: 'heartbeat', at: this.clock.now() }
          response.write(`${JSON.stringify(heartbeat)}\n`)
          lastWriteAt = this.clock.now()
        }
        await wait(this.eventPollIntervalMs)
      }
    } finally {
      this.streams.delete(response)
      response.end()
    }
  }

  private authorized(request: IncomingMessage): boolean {
    if (this.token === undefined || this.token === '') return true
    return request.headers.authorization === `Bearer ${this.token}`
  }

  private async readJson(request: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of request) {
      const buffer = Buffer.from(chunk)
      size += buffer.byteLength
      if (size > this.maxBodyBytes) throw new ControlPlaneHttpError(413, sheError('invalid_request', 'request body too large'))
      chunks.push(buffer)
    }
    if (chunks.length === 0) throw new ControlPlaneHttpError(400, sheError('invalid_request', 'request body is required'))
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
    } catch {
      throw new ControlPlaneHttpError(400, sheError('invalid_request', 'request body must be valid JSON'))
    }
  }
}
