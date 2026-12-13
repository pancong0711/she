/** HTTP/JSON-over-Unix-socket gateway.v1 server for the SHE control plane. */

import { chmod, mkdir, readFile, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { ApprovalEventPayload, ArtifactRepository, Clock, EventStore, SheDomainEvent, StoredEvent } from '@she/core'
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
  AgentWorkView,
  CancelTaskRequest,
  ConversationBindingView,
  ConversationRouteView,
  CreateAgentSessionRequest,
  CreateConversationBindingRequest,
  CreateTopicRequest,
  ClearTopicHistoryResultView,
  CreateScheduleRequest,
  ScheduleDetailView,
  ScheduleRunView,
  ScheduleView,
  SheError,
  StoreIntegrityReportView,
  StoreTransactionStatsView,
  StoreBackupResultView,
  ModelCredentialMetadataView,
  ModelProxyCapabilityView,
  ModelProxyStatusView,
  IssueModelProxyCapabilityRequest,
  IssueModelProxyCapabilityResult,
  RebindModelProxyCapabilityRequest,
  RotateModelProxyCapabilityResult,
  PutConversationRouteRequest,
  RetryTaskRequest,
  SubmitTaskRequest,
  SubmitTaskResponse,
  TaskDetailView,
  TopicDetailView,
  UpdateAgentRegistrationRequest,
  TopicSummaryView,
  UpdateTopicRequest,
  ReplySessionInteractionRequest,
  SessionTranscriptView,
  UpdateScheduleRequest,
  AnyApprovalView,
  ApprovalListQuery,
  CancelApprovalApiRequest,
  CreateTaskProposalRequest,
  ProposalListItemView,
  RequestTaskExecutionApprovalRequest,
  ResolveApprovalApiRequest,
  TaskProposalApprovalResultView,
  TaskProposalView,
} from '@she/protocol'
import {
  CHANNEL_CAPABILITIES_V1,
  GATEWAY_PROTOCOL_VERSION,
  makeCapabilitySet,
  sheError,
} from '@she/protocol'
import { ControlPlaneHttpError, asSheError, domainErrorToHttp as topicHandlerError } from './http/errors.js'
import { jsonWrite, resultErr, resultOk } from './http/respond.js'
import { handleAdminRoutes } from './routes/admin.js'
import { handleAgentRoutes } from './routes/agents.js'
import { handleAgentGroupRoutes, type AgentGroupRouteHandlers } from './routes/agent-groups.js'
import { handleGroupBackupRoutes, type GroupBackupRouteHandlers } from './routes/group-backups.js'
import { handleWorkerDataRoutes, type WorkerDataRouteHandlers } from './routes/worker-data.js'
import { handleArtifactRoutes } from './routes/artifacts.js'
import { handleEventInspectorRoutes } from './routes/events.js'
import { handleGatewayRoutes } from './routes/gateway.js'
import { handleScheduleRoutes } from './routes/schedules.js'
import { handleSecretaryRouteRoutes, type SecretaryRouteHandlers } from './routes/secretary-routes.js'
import { handleConnectorRoutes, type ConnectorRouteHandlers } from './routes/connectors.js'
import { handleCommunicationRoutes, type CommunicationRouteHandlers } from './routes/communications.js'
import { handleCoordinationRoutes, type CoordinationRouteHandlers } from './routes/coordinations.js'
import { handleFederationRoutes, type FederationRouteHandlers } from './routes/federation.js'
import { handleTopicRoutes } from './routes/topics.js'
import { handleTaskRoutes } from './routes/tasks.js'
import { handleConversationRoutes, type ConversationRouteHandlers } from './routes/conversations.js'
import { handleTeamLeadGrantRoutes, type TeamLeadGrantRouteHandlers } from './routes/team-lead-grants.js'
import { handleProposalRoutes, type ProposalRouteHandlers } from './routes/proposals.js'
import { handleWorkTaskRoutes, type WorkTaskRouteHandlers } from './routes/work-tasks.js'
import { handleApprovalRoutes, type ApprovalRouteHandlers } from './routes/approvals.js'
import { handleApprovalGrantRoutes, type ApprovalGrantRouteHandlers } from './routes/approval-grants.js'
import { handleTaskExecutionGrantRoutes, type TaskExecutionGrantRouteHandlers } from './routes/task-execution-grants.js'
import { handleConversationEntryRouteRoutes, type ConversationEntryRouteRouteHandlers } from './routes/conversation-entry-routes.js'
import { handleUserAgentGrantRoutes, type UserAgentGrantRouteHandlers } from './routes/user-agent-grants.js'

export { ControlPlaneHttpError } from './http/errors.js'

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
  selectSessionModel?(sessionId: string, model: import('@she/protocol').AgentModelRef): Promise<AgentSessionView>
  clearTopicHistory?(topicId: string): Promise<ClearTopicHistoryResultView | undefined>
}

export interface AgentTaskManagementHandlers {
  listAgents(): Promise<readonly AgentInstanceView[]>
  updateAgent(agentId: string, input: UpdateAgentRegistrationRequest): Promise<AgentInstanceView | undefined>
  refreshAgentHealth(agentId: string): Promise<AgentInstanceView | undefined>
  getAgentDiagnostics(agentId: string): Promise<AgentDiagnosticsView | undefined>
  getAgentWork?(agentId: string): Promise<AgentWorkView | undefined>
  listAgentTasks?(agentId: string, query: { readonly limit?: number; readonly offset?: number }): Promise<readonly GatewayTaskSnapshot[]>
  listTasks(query: { readonly topicId?: string; readonly status?: string; readonly limit?: number; readonly offset?: number }): Promise<readonly GatewayTaskSnapshot[]>
  getTask(taskId: string): Promise<TaskDetailView | undefined>
  cancelTask(taskId: string, input: CancelTaskRequest): Promise<TaskDetailView>
  retryTask(taskId: string, input: RetryTaskRequest): Promise<SubmitTaskResponse>
  clarifyTask(taskId: string, input: import('@she/protocol').ClarifyTaskRequest): Promise<TaskDetailView>
  submitTask(input: SubmitTaskRequest): Promise<SubmitTaskResponse>
  listSessions(query: { readonly topicId?: string; readonly agentId?: string; readonly conversationKey?: string }): Promise<readonly AgentSessionView[]>
  getSessionTranscript?(sessionId: string, limit?: number): Promise<SessionTranscriptView | undefined>
  replySessionInteraction?(
    sessionId: string,
    interactionId: string,
    input: ReplySessionInteractionRequest,
  ): Promise<{ readonly replied: true }>
  clearSessionHistory?(sessionId: string): Promise<AgentSessionView | undefined>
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
  readonly conversationRoutes?: ConversationRouteHandlers
  readonly teamLeadGrants?: TeamLeadGrantRouteHandlers
  readonly agentGroups?: AgentGroupRouteHandlers
  readonly groupBackups?: GroupBackupRouteHandlers
  readonly workerData?: WorkerDataRouteHandlers
  readonly secretaryRoutes?: SecretaryRouteHandlers
  readonly connectors?: ConnectorRouteHandlers
  readonly communications?: CommunicationRouteHandlers
  readonly coordinations?: CoordinationRouteHandlers
  readonly federation?: FederationRouteHandlers
  readonly schedules?: ScheduleManagementHandlers
  readonly proposals?: ProposalRouteHandlers
  readonly workTasks?: WorkTaskRouteHandlers
  readonly approvals?: ApprovalRouteHandlers
  readonly approvalGrants?: ApprovalGrantRouteHandlers
  readonly taskExecutionGrants?: TaskExecutionGrantRouteHandlers
  readonly conversationEntryRoutes?: ConversationEntryRouteRouteHandlers
  readonly userAgentGrants?: UserAgentGrantRouteHandlers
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
  readonly storeIntegrity?: () => StoreIntegrityReportView | Promise<StoreIntegrityReportView>
  readonly storeStats?: () => StoreTransactionStatsView | Promise<StoreTransactionStatsView>
  readonly backupStore?: () => StoreBackupResultView | Promise<StoreBackupResultView>
  readonly modelCredentials?: () => readonly ModelCredentialMetadataView[] | Promise<readonly ModelCredentialMetadataView[]>
  readonly modelProxyStatus?: () => ModelProxyStatusView | Promise<ModelProxyStatusView>
  readonly modelProxyCapabilities?: () => readonly ModelProxyCapabilityView[] | Promise<readonly ModelProxyCapabilityView[]>
  readonly issueModelProxyCapability?: (input: IssueModelProxyCapabilityRequest) => IssueModelProxyCapabilityResult | Promise<IssueModelProxyCapabilityResult>
  readonly revokeModelProxyCapability?: (capabilityId: string) => boolean | Promise<boolean>
  readonly rotateModelProxyCapability?: (capabilityId: string) => RotateModelProxyCapabilityResult | undefined | Promise<RotateModelProxyCapabilityResult | undefined>
  readonly rebindModelProxyCapability?: (capabilityId: string, input: RebindModelProxyCapabilityRequest) => ModelProxyCapabilityView | undefined | Promise<ModelProxyCapabilityView | undefined>
}

const SYSTEM_CLOCK: Clock = { now: () => Date.now() }

function wait(ms: number): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms)
    timer.unref()
  })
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
      agentSessionId?: string
    }
    return {
      type: 'task',
      event: {
        ...base,
        type: 'task.accepted',
        ...(payload.agentSessionId === undefined ? {} : { agentSessionId: payload.agentSessionId }),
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
      to: 'queued' | 'dispatching' | 'submitted' | 'running' | 'succeeded' | 'failed' | 'interrupted' | 'needs_attention' | 'cancelled'
      reason?: string
      agentSessionId?: string
      error?: { code: string; message: string; retryable?: boolean }
    }
    const sessionRef = payload.agentSessionId === undefined ? {} : { agentSessionId: payload.agentSessionId }
    if (payload.to === 'succeeded') {
      return {
        type: 'task',
        event: {
          ...base,
          ...sessionRef,
          type: 'task.completed',
          taskId: payload.taskId,
          topicId: payload.topicId,
        },
      }
    }
    if (payload.to === 'failed' || payload.to === 'needs_attention' || payload.to === 'interrupted' || payload.to === 'cancelled') {
      const outcome = payload.to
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
          ...sessionRef,
          type: 'task.failed',
          taskId: payload.taskId,
          topicId: payload.topicId,
          outcome,
          terminal: outcome !== 'needs_attention',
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
      agentSessionId?: string
      event:
        | { kind: 'text-delta'; text: string }
        | { kind: 'reasoning-delta'; text: string }
        | { kind: 'tool-call'; toolName: string; status: 'started' | 'completed' | 'failed'; detail?: string }
        | {
            kind: 'interaction-request'
            interactionId: string
            title: string
            body?: string
            fields: readonly import('@she/protocol').AgentInteractionField[]
          }
        | { kind: 'usage'; inputTokens?: number; outputTokens?: number; totalTokens?: number }
    }
    const agentEvent = payload.event
    const eventSessionRef = payload.agentSessionId === undefined ? {} : { agentSessionId: payload.agentSessionId }
    if (agentEvent.kind === 'text-delta') {
      return {
        type: 'task',
        event: {
          ...base,
          ...eventSessionRef,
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
          ...eventSessionRef,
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
          ...eventSessionRef,
          type: 'tool.call',
          taskId: payload.taskId,
          topicId: payload.topicId,
          toolName: agentEvent.toolName,
          status: agentEvent.status,
          ...(agentEvent.detail === undefined ? {} : { detail: agentEvent.detail }),
        },
      }
    }
    if (agentEvent.kind === 'interaction-request') {
      return {
        type: 'task',
        event: {
          ...base,
          ...eventSessionRef,
          type: 'interaction.requested',
          taskId: payload.taskId,
          topicId: payload.topicId,
          interactionId: agentEvent.interactionId,
          title: agentEvent.title,
          ...(agentEvent.body === undefined ? {} : { body: agentEvent.body }),
          fields: agentEvent.fields,
        },
      }
    }
    return undefined
  }
  if (event.aggregateType === 'task' && event.type === 'task.user_message') {
    const payload = event.payload as {
      taskId: string
      topicId: string
      agentSessionId?: string
      agentId?: string
      text: string
    }
    return {
      type: 'task',
      event: {
        ...base,
        ...(payload.agentSessionId === undefined ? {} : { agentSessionId: payload.agentSessionId }),
        type: 'user.message',
        taskId: payload.taskId,
        topicId: payload.topicId,
        text: payload.text,
      },
    }
  }
  if (event.aggregateType === 'approval') {
    const payload = event.payload as ApprovalEventPayload
    const baseApproval = {
      ...base,
      approvalId: payload.approvalId,
      approvalKind: payload.kind,
      ...(payload.taskId === undefined ? {} : { taskId: payload.taskId }),
      ...(payload.topicId === undefined ? {} : { topicId: payload.topicId }),
      ...(payload.teamGroupId === undefined ? {} : { teamGroupId: payload.teamGroupId }),
      approval: payload.approval,
    }
    if (event.type === 'approval.requested' || event.type === 'approval.evaluated') {
      return { type: 'approval', event: { ...baseApproval, type: event.type } }
    }
    if (event.type === 'approval.resolved') {
      const decision = payload.approval.resolution?.decision
      if (decision === undefined) return undefined
      return { type: 'approval', event: { ...baseApproval, type: event.type, decision } }
    }
    if (event.type === 'approval.cancelled' || event.type === 'approval.expired' || event.type === 'approval.reply_failed') {
      return { type: 'approval', event: { ...baseApproval, type: event.type } }
    }
  }
  if (event.aggregateType === 'artifact' && event.type === 'artifact.created') {
    const payload = event.payload as {
      artifactId: string
      taskId: string
      topicId?: string
      kind: 'report' | 'output' | 'diff'
      fileName: string
      bytes: number
      caption?: string
      final?: boolean
      delivery?: 'auto' | 'on-demand' | 'inline'
    }
    return {
      type: 'task',
      event: {
        ...base,
        type: 'artifact.created',
        taskId: payload.taskId,
        topicId: payload.topicId ?? '',
        artifact: {
          id: payload.artifactId,
          fileName: payload.fileName,
          bytes: payload.bytes,
          taskId: payload.taskId,
          kind: payload.kind,
          final: payload.final ?? payload.kind === 'report',
          ...(payload.delivery === undefined ? {} : { delivery: payload.delivery }),
          ...(payload.caption === undefined ? {} : { caption: payload.caption }),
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
  private readonly conversationRoutes: ConversationRouteHandlers | undefined
  private readonly teamLeadGrants: TeamLeadGrantRouteHandlers | undefined
  private readonly agentGroups: AgentGroupRouteHandlers | undefined
  private readonly groupBackups: GroupBackupRouteHandlers | undefined
  private readonly workerData: WorkerDataRouteHandlers | undefined
  private readonly secretaryRoutes: SecretaryRouteHandlers | undefined
  private readonly connectors: ConnectorRouteHandlers | undefined
  private readonly communications: CommunicationRouteHandlers | undefined
  private readonly coordinations: CoordinationRouteHandlers | undefined
  private readonly federation: FederationRouteHandlers | undefined
  private readonly schedules: ScheduleManagementHandlers | undefined
  private readonly proposals: ProposalRouteHandlers | undefined
  private readonly workTasks: WorkTaskRouteHandlers | undefined
  private readonly approvals: ApprovalRouteHandlers | undefined
  private readonly approvalGrants: ApprovalGrantRouteHandlers | undefined
  private readonly taskExecutionGrants: TaskExecutionGrantRouteHandlers | undefined
  private readonly conversationEntryRoutes: ConversationEntryRouteRouteHandlers | undefined
  private readonly userAgentGrants: UserAgentGrantRouteHandlers | undefined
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
  private readonly storeIntegrity: (() => StoreIntegrityReportView | Promise<StoreIntegrityReportView>) | undefined
  private readonly storeStats: (() => StoreTransactionStatsView | Promise<StoreTransactionStatsView>) | undefined
  private readonly backupStore: (() => StoreBackupResultView | Promise<StoreBackupResultView>) | undefined
  private readonly modelCredentials: (() => readonly ModelCredentialMetadataView[] | Promise<readonly ModelCredentialMetadataView[]>) | undefined
  private readonly modelProxyStatus: (() => ModelProxyStatusView | Promise<ModelProxyStatusView>) | undefined
  private readonly modelProxyCapabilities: (() => readonly ModelProxyCapabilityView[] | Promise<readonly ModelProxyCapabilityView[]>) | undefined
  private readonly issueModelProxyCapability: ((input: IssueModelProxyCapabilityRequest) => IssueModelProxyCapabilityResult | Promise<IssueModelProxyCapabilityResult>) | undefined
  private readonly revokeModelProxyCapability: ((capabilityId: string) => boolean | Promise<boolean>) | undefined
  private readonly rotateModelProxyCapability: ((capabilityId: string) => RotateModelProxyCapabilityResult | undefined | Promise<RotateModelProxyCapabilityResult | undefined>) | undefined
  private readonly rebindModelProxyCapability: ((capabilityId: string, input: RebindModelProxyCapabilityRequest) => ModelProxyCapabilityView | undefined | Promise<ModelProxyCapabilityView | undefined>) | undefined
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
    this.conversationRoutes = options.conversationRoutes
    this.teamLeadGrants = options.teamLeadGrants
    this.agentGroups = options.agentGroups
    this.groupBackups = options.groupBackups
    this.workerData = options.workerData
    this.secretaryRoutes = options.secretaryRoutes
    this.connectors = options.connectors
    this.communications = options.communications
    this.coordinations = options.coordinations
    this.federation = options.federation
    this.schedules = options.schedules
    this.proposals = options.proposals
    this.workTasks = options.workTasks
    this.approvals = options.approvals
    this.approvalGrants = options.approvalGrants
    this.taskExecutionGrants = options.taskExecutionGrants
    this.conversationEntryRoutes = options.conversationEntryRoutes
    this.userAgentGrants = options.userAgentGrants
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
    this.storeIntegrity = options.storeIntegrity
    this.storeStats = options.storeStats
    this.backupStore = options.backupStore
    this.modelCredentials = options.modelCredentials
    this.modelProxyStatus = options.modelProxyStatus
    this.modelProxyCapabilities = options.modelProxyCapabilities
    this.issueModelProxyCapability = options.issueModelProxyCapability
    this.revokeModelProxyCapability = options.revokeModelProxyCapability
    this.rotateModelProxyCapability = options.rotateModelProxyCapability
    this.rebindModelProxyCapability = options.rebindModelProxyCapability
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
      const routeContext = {
        request,
        response,
        url,
        readJson: () => this.readJson(request),
      }
      if (await handleTopicRoutes(routeContext, this.topics)) return
      if (await handleGroupBackupRoutes(routeContext, this.groupBackups)) return
      if (await handleAgentGroupRoutes(routeContext, this.agentGroups)) return
      if (await handleWorkerDataRoutes(routeContext, this.workerData)) return
      if (await handleSecretaryRouteRoutes(routeContext, this.secretaryRoutes)) return
      if (await handleConnectorRoutes(routeContext, this.connectors)) return
      if (await handleCommunicationRoutes(routeContext, this.communications)) return
      if (await handleCoordinationRoutes(routeContext, this.coordinations)) return
      if (await handleFederationRoutes(routeContext, this.federation)) return
      if (await handleConversationRoutes(routeContext, this.conversationRoutes)) return
      if (await handleTeamLeadGrantRoutes(routeContext, this.teamLeadGrants)) return
      if (await handleAgentRoutes(routeContext, this.agentTasks)) return
      if (await handleScheduleRoutes(routeContext, this.schedules)) return
      if (await handleProposalRoutes(routeContext, this.proposals)) return
      if (await handleWorkTaskRoutes(routeContext, this.workTasks)) return
      if (await handleApprovalRoutes(routeContext, this.approvals)) return
      if (await handleApprovalGrantRoutes(routeContext, this.approvalGrants)) return
      if (await handleTaskExecutionGrantRoutes(routeContext, this.taskExecutionGrants)) return
      if (await handleConversationEntryRouteRoutes(routeContext, this.conversationEntryRoutes)) return
      if (await handleUserAgentGrantRoutes(routeContext, this.userAgentGrants)) return
      if (await handleTaskRoutes(routeContext, this.agentTasks)) return

      if (request.method === 'GET' && url.pathname === '/v1/agents') {
        if (this.agentStatus === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'agent status is not configured')))
          return
        }
        jsonWrite(response, 200, resultOk(await this.agentStatus()))
        return
      }
      if (await handleArtifactRoutes(routeContext, this.artifacts, this.artifactRoot)) return
      if (await handleEventInspectorRoutes(routeContext, this.eventStore)) return
      if (await handleAdminRoutes(routeContext, {
        ...(this.requestShutdown === undefined ? {} : { requestShutdown: this.requestShutdown }),
        ...(this.storeIntegrity === undefined ? {} : { storeIntegrity: this.storeIntegrity }),
        ...(this.storeStats === undefined ? {} : { storeStats: this.storeStats }),
        ...(this.backupStore === undefined ? {} : { backupStore: this.backupStore }),
        ...(this.modelCredentials === undefined ? {} : { modelCredentials: this.modelCredentials }),
        ...(this.modelProxyStatus === undefined ? {} : { modelProxyStatus: this.modelProxyStatus }),
        ...(this.modelProxyCapabilities === undefined ? {} : { modelProxyCapabilities: this.modelProxyCapabilities }),
        ...(this.issueModelProxyCapability === undefined ? {} : { issueModelProxyCapability: this.issueModelProxyCapability }),
        ...(this.revokeModelProxyCapability === undefined ? {} : { revokeModelProxyCapability: this.revokeModelProxyCapability }),
        ...(this.rotateModelProxyCapability === undefined ? {} : { rotateModelProxyCapability: this.rotateModelProxyCapability }),
        ...(this.rebindModelProxyCapability === undefined ? {} : { rebindModelProxyCapability: this.rebindModelProxyCapability }),
      })) return
      if (await handleGatewayRoutes(routeContext, this.handlers, {
        serverVersion: this.serverVersion,
        capabilities: this.capabilities,
      })) return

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
