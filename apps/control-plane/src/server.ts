/** HTTP/JSON-over-Unix-socket gateway.v1 server for the SHE control plane. */

import { createHash, timingSafeEqual } from 'node:crypto'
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
  TopicMigrationDryRunReportView,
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
  RuntimeActivityView,
  SubmitTaskRequest,
  SubmitTaskResponse,
  TaskDetailView,
  TaskWaitResultView,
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
  buildTaskTerminalEnvelope,
  makeCapabilitySet,
  sheError,
} from '@she/protocol'
import { ControlPlaneHttpError, domainErrorToHttp } from './http/errors.js'
import { jsonWrite, resultErr, resultOk } from './http/respond.js'
import { handleAdminRoutes } from './routes/admin.js'
import { handleAgentRoutes } from './routes/agents.js'
import { handleAgentGroupRoutes, type AgentGroupRouteHandlers } from './routes/agent-groups.js'
import { handleGroupBackupRoutes, type GroupBackupRouteHandlers } from './routes/group-backups.js'
import { handleWorkerDataRoutes, type WorkerDataRouteHandlers } from './routes/worker-data.js'
import { handleArtifactRoutes } from './routes/artifacts.js'
import { handleAttachmentRoutes, type AttachmentRouteHandlers } from './routes/attachments.js'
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
import { handleSharedWorkspaceRoutes, type SharedWorkspaceRouteHandlers } from './routes/shared-workspaces.js'
import { handleSharedTopologyRoutes, type SharedTopologyRouteHandlers } from './routes/shared-topology.js'
import { handleSandboxRoutes, type SandboxRouteHandlers } from './routes/sandboxes.js'
import { handleWorkspaceRoutes, type WorkspaceRouteHandlers } from './routes/workspaces.js'

export { ControlPlaneHttpError } from './http/errors.js'
import type { ControlPlaneAuthContext } from './routes/types.js'
export type { ControlPlaneAuthContext } from './routes/types.js'

export interface ControlPlaneHandlers {
  command(command: GatewayCommandInvocation, auth?: ControlPlaneAuthContext): Promise<GatewayCommandResult>
  message(message: GatewayMessageEvent, auth?: ControlPlaneAuthContext): Promise<GatewayMessageResult>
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
  listTasks(query: {
    readonly topicId?: string
    readonly workspaceId?: string
    readonly teamGroupId?: string
    readonly agentSessionId?: string
    readonly status?: string
    readonly limit?: number
    readonly offset?: number
  }): Promise<readonly GatewayTaskSnapshot[]>
  getTask(taskId: string): Promise<TaskDetailView | undefined>
  /** Optional bounded wait for a task terminal result; connector tokens are authorized here. */
  waitTask?(
    taskId: string,
    options: { readonly timeoutMs: number; readonly signal?: AbortSignal },
  ): Promise<TaskWaitResultView>
  cancelTask(taskId: string, input: CancelTaskRequest): Promise<TaskDetailView>
  retryTask(taskId: string, input: RetryTaskRequest): Promise<SubmitTaskResponse>
  clarifyTask(taskId: string, input: import('@she/protocol').ClarifyTaskRequest): Promise<TaskDetailView>
  submitTask(input: SubmitTaskRequest): Promise<SubmitTaskResponse>
  listSessions(query: { readonly topicId?: string; readonly workspaceId?: string; readonly agentId?: string; readonly conversationKey?: string }): Promise<readonly AgentSessionView[]>
  getSessionTranscript?(sessionId: string, limit?: number): Promise<SessionTranscriptView | undefined>
  replySessionInteraction?(
    sessionId: string,
    interactionId: string,
    input: ReplySessionInteractionRequest,
  ): Promise<{ readonly replied: true }>
  clearSessionHistory?(sessionId: string): Promise<AgentSessionView | undefined>
}

export interface ScheduleManagementHandlers {
  listSchedules(query: {
    readonly topicId?: string
    readonly workspaceId?: string
    readonly teamGroupId?: string
    readonly status?: string
    readonly limit?: number
    readonly offset?: number
  }): Promise<readonly ScheduleView[]>
  getSchedule(scheduleId: string): Promise<ScheduleDetailView | undefined>
  createSchedule(input: CreateScheduleRequest): Promise<ScheduleDetailView>
  updateSchedule(scheduleId: string, input: UpdateScheduleRequest): Promise<ScheduleDetailView>
  pauseSchedule(scheduleId: string): Promise<ScheduleDetailView>
  resumeSchedule(scheduleId: string): Promise<ScheduleDetailView>
  runScheduleNow(scheduleId: string): Promise<ScheduleDetailView>
  listScheduleRuns(scheduleId: string): Promise<readonly ScheduleRunView[]>
}

export type GatewayEventMapper = (stored: StoredEvent<SheDomainEvent>) => GatewayServerEvent | undefined

/** Hashed connector-scoped bearer token registered by the local companion. */
export interface ControlPlaneScopedToken {
  readonly tokenHash: string
  readonly connectorId: string
  readonly principalId?: string
}

export interface EventStreamScope {
  readonly topicIds?: ReadonlySet<string>
  readonly taskIds?: ReadonlySet<string>
  readonly workspaceIds?: ReadonlySet<string>
  readonly teamGroupIds?: ReadonlySet<string>
  readonly agentSessionIds?: ReadonlySet<string>
  /** Omit user-authored text while keeping task ids/status available. */
  readonly redactUserMessageText?: boolean
}

/** Hard-scope context used for dynamic event authorization. */
export interface EventAuthorizationInput {
  readonly topicId?: string
  readonly taskId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly agentSessionId?: string
}

interface EventStreamSubscriber {
  deliver(item: StoredEvent<SheDomainEvent>): Promise<void> | void
}

export interface EventStreamConnectionMetrics {
  readonly connectionId: number
  readonly startedAt: number
  readonly queueEvents: number
  readonly queueBytes: number
  readonly pendingEvents: number
  readonly pendingBytes: number
  readonly dedupEntries: number
  readonly dedupWindow: number
  readonly sentEvents: number
}

export interface EventStreamMetricsView {
  readonly activeConnections: number
  readonly totalConnections: number
  readonly slowConsumerDisconnects: number
  readonly writeTimeouts: number
  readonly maxObservedQueueEvents: number
  readonly maxObservedQueueBytes: number
  readonly maxQueueEvents: number
  readonly maxQueueBytes: number
  readonly dedupWindow: number
  readonly connections: readonly EventStreamConnectionMetrics[]
}

interface EventStreamConnectionState {
  readonly id: number
  readonly startedAt: number
  queueEvents: number
  queueBytes: number
  pendingEvents: number
  pendingBytes: number
  dedupEntries: number
  dedupWindow: number
  sentEvents: number
}

type EventStreamCloseReason = 'client_closed' | 'slow_consumer' | 'write_timeout' | 'error' | 'server_closed'

/**
 * Per-connection bounded event dedup. The monotonic high-water mark rejects
 * stale replay/live overlap, while a bounded insertion-ordered window still
 * accepts nearby out-of-order sequences without ever growing without bound.
 */
export class BoundedEventDedup {
  private highWater = 0
  private readonly window = new Set<number>()

  constructor(private readonly maxEntries: number) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
      throw new Error('event dedup window must be a positive integer')
    }
  }

  accept(sequence: number): boolean {
    if (!Number.isSafeInteger(sequence) || sequence < 0) return false
    if (this.window.has(sequence)) return false
    if (sequence <= this.highWater && this.highWater - sequence >= this.maxEntries) return false
    if (sequence > this.highWater) this.highWater = sequence
    this.window.add(sequence)
    while (this.window.size > this.maxEntries) {
      const oldest = this.window.values().next().value
      if (oldest === undefined) break
      this.window.delete(oldest)
    }
    return true
  }

  get size(): number {
    return this.window.size
  }

  get windowLimit(): number {
    return this.maxEntries
  }

  get highWaterMark(): number {
    return this.highWater
  }
}

function estimateStoredEventBytes(item: StoredEvent<SheDomainEvent>): number {
  try {
    return Math.max(1, Buffer.byteLength(JSON.stringify(item), 'utf8'))
  } catch {
    return Number.MAX_SAFE_INTEGER
  }
}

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
  readonly sharedWorkspaces?: SharedWorkspaceRouteHandlers
  readonly sharedTopology?: SharedTopologyRouteHandlers
  readonly sandboxes?: SandboxRouteHandlers
  readonly workspaces?: WorkspaceRouteHandlers
  readonly eventStore: EventStore
  readonly eventMapper?: GatewayEventMapper
  /** Default `/v1/events` behavior when neither cursor nor tail is present. */
  readonly eventStreamDefaultTail?: 'latest' | 'earliest'
  /** Optional hashed connector tokens, reloaded on demand for rotation. */
  readonly scopedTokens?: () => Promise<readonly ControlPlaneScopedToken[]> | readonly ControlPlaneScopedToken[]
  /** Derive an event subscription scope from the authenticated principal. */
  readonly eventScopeFor?: (
    auth: ControlPlaneAuthContext,
    url: URL,
    request: IncomingMessage,
  ) => Promise<EventStreamScope | undefined> | EventStreamScope | undefined
  /** Optional scope metadata stamped onto delivered task/approval events. */
  readonly eventScopeMetadata?: (
    auth: ControlPlaneAuthContext,
    input: EventAuthorizationInput,
  ) => Promise<{ readonly connectorId?: string; readonly principalId?: string; readonly conversationKey?: string } | undefined>
    | { readonly connectorId?: string; readonly principalId?: string; readonly conversationKey?: string }
    | undefined
  /**
   * Dynamic per-event authorization. Authorization is derived from
   * Principal/Connector/Session/Task/Team/Workspace ownership; Topic is only
   * an optional legacy fallback/filter.
   */
  readonly eventAuthorization?: (
    auth: ControlPlaneAuthContext,
    input: EventAuthorizationInput,
  ) => Promise<boolean> | boolean
  /**
   * Legacy Topic-only authorization callback. Used only when the host does not
   * configure `eventAuthorization`.
   */
  readonly eventTopicAuthorization?: (
    auth: ControlPlaneAuthContext,
    topicId: string | undefined,
    taskId: string | undefined,
  ) => Promise<boolean> | boolean
  readonly eventPollIntervalMs?: number
  readonly heartbeatIntervalMs?: number
  readonly eventBatchSize?: number
  /** Per-connection live delivery queue cap before the stream is closed as slow. */
  readonly eventStreamMaxQueueEvents?: number
  /** Per-connection approximate queue byte cap before the stream is closed as slow. */
  readonly eventStreamMaxQueueBytes?: number
  /** Bounded out-of-order/replay dedup window per stream connection. */
  readonly eventStreamDedupWindow?: number
  /** Maximum wait for a slow socket drain before closing the stream. */
  readonly eventStreamWriteTimeoutMs?: number
  readonly clock?: Clock
  readonly maxBodyBytes?: number
  readonly workerStatus?: () => Promise<GatewayWorkerHealth> | GatewayWorkerHealth
  readonly schedulerStatus?: () => Promise<GatewaySchedulerHealth> | GatewaySchedulerHealth
  readonly agentStatus?: () => Promise<AgentRuntimeStatus> | AgentRuntimeStatus
  /** Active host turns/waits for `/status` and runtime diagnostics. */
  readonly runtimeActivity?: () => Promise<RuntimeActivityView> | RuntimeActivityView
  readonly artifacts?: ArtifactRepository
  readonly artifactRoot?: string
  /** Host root for sandbox-published outbox artifacts. */
  readonly artifactFilesRoot?: string
  /** Per-connector authorization for artifact list/download; owner requests bypass this check. */
  readonly artifactAuthorization?: (
    auth: ControlPlaneAuthContext,
    input: { readonly taskId?: string; readonly artifactId?: string },
  ) => Promise<boolean> | boolean
  readonly attachments?: AttachmentRouteHandlers
  readonly attachmentMaxBytes?: number
  /** Owner-only attachment quota/lifecycle status for admin diagnostics. */
  readonly attachmentStatus?: () => unknown | Promise<unknown>
  readonly requestShutdown?: () => void
  readonly storeIntegrity?: () => StoreIntegrityReportView | Promise<StoreIntegrityReportView>
  readonly storeStats?: () => StoreTransactionStatsView | Promise<StoreTransactionStatsView>
  readonly topicMigrationDryRun?: () => TopicMigrationDryRunReportView | Promise<TopicMigrationDryRunReportView>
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

function timingSafeEqualText(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, 'utf8')
  const rightBuffer = Buffer.from(right, 'utf8')
  return leftBuffer.byteLength === rightBuffer.byteLength && timingSafeEqual(leftBuffer, rightBuffer)
}

function cursorSequence(cursor: string | null): number | null {
  if (cursor === null) return null
  const match = /^evt:([1-9][0-9]*)$/.exec(cursor)
  if (match === null) return null
  const sequence = Number(match[1])
  return Number.isSafeInteger(sequence) ? sequence : null
}

function isConnectorGatewayEndpoint(method: string | undefined, pathname: string): boolean {
  if (method === 'GET' && pathname === '/v1/events') return true
  if (method === 'GET' && /^\/v1\/tasks\/[^/]+\/wait$/.test(pathname)) return true
  if (method === 'GET' && (pathname === '/v1/health' || pathname === '/v1/snapshot')) return true
  if (method === 'GET' && (pathname === '/v1/artifacts' || /^\/v1\/artifacts\/[^/]+\/download$/.test(pathname))) return true
  if (method === 'POST' && ['/v1/hello', '/v1/messages', '/v1/commands', '/v1/interactions', '/v1/attachments'].includes(pathname)) return true
  return false
}

function eventTopicId(event: GatewayServerEvent): string | undefined {
  return event.type === 'task' || event.type === 'approval' ? event.event.topicId : undefined
}

function eventTaskId(event: GatewayServerEvent): string | undefined {
  return event.type === 'task' || event.type === 'approval' ? event.event.taskId : undefined
}

function eventAuthorizationInput(event: GatewayServerEvent): EventAuthorizationInput {
  if (event.type !== 'task' && event.type !== 'approval') return {}
  const payload = event.event as {
    readonly topicId?: string
    readonly taskId?: string
    readonly workspaceId?: string
    readonly teamGroupId?: string
    readonly agentSessionId?: string
  }
  return {
    ...(payload.topicId === undefined || payload.topicId === '' ? {} : { topicId: payload.topicId }),
    ...(payload.taskId === undefined || payload.taskId === '' ? {} : { taskId: payload.taskId }),
    ...(payload.workspaceId === undefined || payload.workspaceId === '' ? {} : { workspaceId: payload.workspaceId }),
    ...(payload.teamGroupId === undefined || payload.teamGroupId === '' ? {} : { teamGroupId: payload.teamGroupId }),
    ...(payload.agentSessionId === undefined || payload.agentSessionId === '' ? {} : { agentSessionId: payload.agentSessionId }),
  }
}

function eventMatchesScope(event: GatewayServerEvent, scope: EventStreamScope | undefined): boolean {
  if (scope === undefined) return true
  const hasFilters = scope.topicIds !== undefined
    || scope.taskIds !== undefined
    || scope.workspaceIds !== undefined
    || scope.teamGroupIds !== undefined
    || scope.agentSessionIds !== undefined
  if (!hasFilters) return true
  if (event.type !== 'task' && event.type !== 'approval') return false
  const payload = event.event as {
    readonly topicId?: string
    readonly taskId?: string
    readonly workspaceId?: string
    readonly teamGroupId?: string
    readonly agentSessionId?: string
  }
  if (scope.topicIds !== undefined && (payload.topicId === undefined || !scope.topicIds.has(payload.topicId))) return false
  if (scope.taskIds !== undefined && (payload.taskId === undefined || !scope.taskIds.has(payload.taskId))) return false
  if (scope.workspaceIds !== undefined && (payload.workspaceId === undefined || !scope.workspaceIds.has(payload.workspaceId))) return false
  if (scope.teamGroupIds !== undefined && (payload.teamGroupId === undefined || !scope.teamGroupIds.has(payload.teamGroupId))) return false
  if (scope.agentSessionIds !== undefined && (payload.agentSessionId === undefined || !scope.agentSessionIds.has(payload.agentSessionId))) return false
  return true
}

function missingScopeMetadata(
  current: { readonly connectorId?: string; readonly principalId?: string; readonly conversationKey?: string },
  metadata: { readonly connectorId?: string; readonly principalId?: string; readonly conversationKey?: string },
): { readonly connectorId?: string; readonly principalId?: string; readonly conversationKey?: string } {
  return {
    ...(current.connectorId === undefined && metadata.connectorId !== undefined
      ? { connectorId: metadata.connectorId }
      : {}),
    ...(current.principalId === undefined && metadata.principalId !== undefined
      ? { principalId: metadata.principalId }
      : {}),
    ...(current.conversationKey === undefined && metadata.conversationKey !== undefined
      ? { conversationKey: metadata.conversationKey }
      : {}),
  }
}

function applyEventScopeMetadata(
  event: GatewayServerEvent,
  metadata: { readonly connectorId?: string; readonly principalId?: string; readonly conversationKey?: string },
): GatewayServerEvent {
  // TaskOrigin carried by the persisted event wins. Subscription route
  // metadata may only fill fields that an older event did not carry.
  if (event.type === 'task') {
    return { ...event, event: { ...event.event, ...missingScopeMetadata(event.event, metadata) } }
  }
  if (event.type === 'approval') {
    return { ...event, event: { ...event.event, ...missingScopeMetadata(event.event, metadata) } }
  }
  return event
}

function eventForScope(event: GatewayServerEvent, scope: EventStreamScope | undefined): GatewayServerEvent {
  if (scope?.redactUserMessageText !== true) return event
  if (event.type === 'task' && event.event.type === 'user.message') {
    return { ...event, event: { ...event.event, text: '' } }
  }
  return event
}

interface TaskEventIdentityPayload {
  readonly title?: string
  readonly seq?: number
  readonly parentTaskId?: string
  readonly rootTaskId?: string
  readonly resultPath?: string
  readonly sourceAgentId?: string
  readonly sourceAgentRole?: 'coordinator' | 'worker'
  readonly originConnectorId?: string
  readonly originPrincipalId?: string
  readonly originConversationKey?: string
  // Legacy/stream-level aliases.
  readonly connectorId?: string
  readonly principalId?: string
  readonly conversationKey?: string
}

/**
 * Copy additive host-owned task identity fields onto gateway events. Legacy
 * persisted events simply omit these optional fields.
 */
function taskEventIdentityFields(payload: TaskEventIdentityPayload): TaskEventIdentityPayload {
  const connectorId = payload.originConnectorId ?? payload.connectorId
  const principalId = payload.originPrincipalId ?? payload.principalId
  const conversationKey = payload.originConversationKey ?? payload.conversationKey
  return {
    ...(payload.title === undefined ? {} : { title: payload.title }),
    ...(payload.seq === undefined ? {} : { seq: payload.seq }),
    ...(payload.parentTaskId === undefined ? {} : { parentTaskId: payload.parentTaskId }),
    ...(payload.rootTaskId === undefined ? {} : { rootTaskId: payload.rootTaskId }),
    ...(payload.resultPath === undefined ? {} : { resultPath: payload.resultPath }),
    ...(payload.sourceAgentId === undefined ? {} : { sourceAgentId: payload.sourceAgentId }),
    ...(payload.sourceAgentRole === undefined ? {} : { sourceAgentRole: payload.sourceAgentRole }),
    ...(connectorId === undefined || connectorId === '' ? {} : { connectorId }),
    ...(principalId === undefined || principalId === '' ? {} : { principalId }),
    ...(conversationKey === undefined || conversationKey === '' ? {} : { conversationKey }),
  }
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
    const payload = event.payload as TaskEventIdentityPayload & {
      taskId: string
      topicId?: string
      seq: number
      queuePosition: number
      workspaceId?: string
      teamGroupId?: string
      agentSessionId?: string
    }
    return {
      type: 'task',
      event: {
        ...base,
        ...taskEventIdentityFields(payload),
        type: 'task.accepted',
        ...(payload.agentSessionId === undefined ? {} : { agentSessionId: payload.agentSessionId }),
        taskId: payload.taskId,
        ...(payload.topicId === undefined ? {} : { topicId: payload.topicId }),
        ...(payload.workspaceId === undefined ? {} : { workspaceId: payload.workspaceId }),
        ...(payload.teamGroupId === undefined ? {} : { teamGroupId: payload.teamGroupId }),
        taskRef: String(payload.seq),
        queuePosition: payload.queuePosition,
      },
    }
  }
  if (event.aggregateType === 'task' && event.type === 'task.status_changed') {
    const payload = event.payload as TaskEventIdentityPayload & {
      taskId: string
      topicId?: string
      from: string
      to: 'queued' | 'dispatching' | 'submitted' | 'running' | 'succeeded' | 'failed' | 'interrupted' | 'needs_attention' | 'cancelled'
      reason?: string
      workspaceId?: string
      teamGroupId?: string
      agentSessionId?: string
      error?: { code: string; message: string; retryable?: boolean }
      summary?: string
    }
    const eventIdentity = taskEventIdentityFields(payload)
    const sessionRef = payload.agentSessionId === undefined ? {} : { agentSessionId: payload.agentSessionId }
    const workspaceRef = payload.workspaceId === undefined ? {} : { workspaceId: payload.workspaceId }
    const teamRef = payload.teamGroupId === undefined ? {} : { teamGroupId: payload.teamGroupId }
    if (payload.to === 'succeeded') {
      const summary = payload.summary
        ?? payload.title
        ?? (Array.from((payload.reason ?? '任务已完成').trim()).slice(0, 500).join('') || '任务已完成')
      const terminalEnvelope = buildTaskTerminalEnvelope({
        taskId: payload.taskId,
        status: 'succeeded',
        ...(payload.title === undefined ? {} : { title: payload.title }),
        ...(payload.seq === undefined ? {} : { seq: payload.seq }),
        ...(payload.parentTaskId === undefined ? {} : { parentTaskId: payload.parentTaskId }),
        ...(payload.rootTaskId === undefined ? {} : { rootTaskId: payload.rootTaskId }),
        ...(payload.sourceAgentId === undefined ? {} : { sourceAgentId: payload.sourceAgentId }),
        ...(payload.sourceAgentRole === undefined ? {} : { sourceAgentRole: payload.sourceAgentRole }),
        ...(payload.resultPath === undefined ? {} : { resultPath: payload.resultPath }),
        summary,
      })
      return {
        type: 'task',
        event: {
          ...base,
          ...eventIdentity,
          ...sessionRef,
          ...workspaceRef,
          ...teamRef,
          type: 'task.completed',
          taskId: payload.taskId,
          ...(payload.topicId === undefined ? {} : { topicId: payload.topicId }),
          summary,
          terminalEnvelope,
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
      const terminalEnvelope = buildTaskTerminalEnvelope({
        taskId: payload.taskId,
        status: outcome === 'cancelled'
          ? 'cancelled'
          : outcome === 'interrupted'
            ? 'interrupted'
            : outcome === 'needs_attention'
              ? 'needs_attention'
              : 'failed',
        ...(payload.title === undefined ? {} : { title: payload.title }),
        ...(payload.seq === undefined ? {} : { seq: payload.seq }),
        ...(payload.parentTaskId === undefined ? {} : { parentTaskId: payload.parentTaskId }),
        ...(payload.rootTaskId === undefined ? {} : { rootTaskId: payload.rootTaskId }),
        ...(payload.sourceAgentId === undefined ? {} : { sourceAgentId: payload.sourceAgentId }),
        ...(payload.sourceAgentRole === undefined ? {} : { sourceAgentRole: payload.sourceAgentRole }),
        ...(payload.resultPath === undefined ? {} : { resultPath: payload.resultPath }),
        ...(payload.summary === undefined ? {} : { summary: payload.summary }),
      })
      return {
        type: 'task',
        event: {
          ...base,
          ...eventIdentity,
          ...sessionRef,
          ...workspaceRef,
          ...teamRef,
          type: 'task.failed',
          taskId: payload.taskId,
          ...(payload.topicId === undefined ? {} : { topicId: payload.topicId }),
          outcome,
          terminal: outcome !== 'needs_attention',
          terminalEnvelope,
          error,
        },
      }
    }
    return {
      type: 'task',
      event: {
        ...base,
        ...eventIdentity,
        ...sessionRef,
        ...workspaceRef,
        ...teamRef,
        type: 'task.progress',
        taskId: payload.taskId,
        ...(payload.topicId === undefined ? {} : { topicId: payload.topicId }),
        stage: payload.to,
        ...(payload.reason === undefined ? {} : { detail: payload.reason }),
      },
    }
  }
  if (event.aggregateType === 'task' && event.type === 'task.agent_event') {
    const payload = event.payload as TaskEventIdentityPayload & {
      taskId: string
      topicId?: string
      workspaceId?: string
      teamGroupId?: string
      agentSessionId?: string
      event:
        | { kind: 'text-delta'; text: string }
        | { kind: 'reasoning-delta'; text: string }
        | {
            kind: 'tool-call'
            toolName: string
            status: 'started' | 'completed' | 'failed'
            detail?: string
            toolCallId?: string
            startedAt?: number
            endedAt?: number
            durationMs?: number
          }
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
    const eventIdentity = taskEventIdentityFields(payload)
    const eventTopicRef = payload.topicId === undefined ? {} : { topicId: payload.topicId }
    const eventSessionRef = payload.agentSessionId === undefined ? {} : { agentSessionId: payload.agentSessionId }
    const eventWorkspaceRef = payload.workspaceId === undefined ? {} : { workspaceId: payload.workspaceId }
    const eventTeamRef = payload.teamGroupId === undefined ? {} : { teamGroupId: payload.teamGroupId }
    if (agentEvent.kind === 'text-delta') {
      return {
        type: 'task',
        event: {
          ...base,
          ...eventIdentity,
          ...eventSessionRef,
          ...eventWorkspaceRef,
          ...eventTeamRef,
          type: 'agent.delta',
          taskId: payload.taskId,
          ...eventTopicRef,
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
          ...eventIdentity,
          ...eventSessionRef,
          ...eventWorkspaceRef,
          ...eventTeamRef,
          type: 'agent.delta',
          taskId: payload.taskId,
          ...eventTopicRef,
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
          ...eventIdentity,
          ...eventSessionRef,
          ...eventWorkspaceRef,
          ...eventTeamRef,
          type: 'tool.call',
          taskId: payload.taskId,
          ...eventTopicRef,
          toolName: agentEvent.toolName,
          status: agentEvent.status,
          ...(agentEvent.detail === undefined ? {} : { detail: agentEvent.detail }),
          ...(agentEvent.toolCallId === undefined ? {} : { toolCallId: agentEvent.toolCallId }),
          ...(agentEvent.startedAt === undefined ? {} : { startedAt: agentEvent.startedAt }),
          ...(agentEvent.endedAt === undefined ? {} : { endedAt: agentEvent.endedAt }),
          ...(agentEvent.durationMs === undefined ? {} : { durationMs: agentEvent.durationMs }),
        },
      }
    }
    if (agentEvent.kind === 'interaction-request') {
      return {
        type: 'task',
        event: {
          ...base,
          ...eventIdentity,
          ...eventSessionRef,
          ...eventWorkspaceRef,
          ...eventTeamRef,
          type: 'interaction.requested',
          taskId: payload.taskId,
          ...eventTopicRef,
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
    const payload = event.payload as TaskEventIdentityPayload & {
      taskId: string
      topicId?: string
      workspaceId?: string
      teamGroupId?: string
      agentSessionId?: string
      agentId?: string
      text: string
    }
    return {
      type: 'task',
      event: {
        ...base,
        ...taskEventIdentityFields(payload),
        ...(payload.agentSessionId === undefined ? {} : { agentSessionId: payload.agentSessionId }),
        ...(payload.workspaceId === undefined ? {} : { workspaceId: payload.workspaceId }),
        ...(payload.teamGroupId === undefined ? {} : { teamGroupId: payload.teamGroupId }),
        type: 'user.message',
        taskId: payload.taskId,
        ...(payload.topicId === undefined ? {} : { topicId: payload.topicId }),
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
    const payload = event.payload as TaskEventIdentityPayload & {
      artifactId: string
      taskId: string
      topicId?: string
      workspaceId?: string
      teamGroupId?: string
      agentSessionId?: string
      kind: 'report' | 'output' | 'diff'
      fileName: string
      bytes: number
      sha256?: string
      mediaType?: string
      caption?: string
      final?: boolean
      delivery?: 'auto' | 'on-demand' | 'inline'
    }
    return {
      type: 'task',
      event: {
        ...base,
        ...taskEventIdentityFields(payload),
        type: 'artifact.created',
        taskId: payload.taskId,
        ...(payload.topicId === undefined ? {} : { topicId: payload.topicId }),
        ...(payload.workspaceId === undefined ? {} : { workspaceId: payload.workspaceId }),
        ...(payload.teamGroupId === undefined ? {} : { teamGroupId: payload.teamGroupId }),
        ...(payload.agentSessionId === undefined ? {} : { agentSessionId: payload.agentSessionId }),
        artifact: {
          id: payload.artifactId,
          fileName: payload.fileName,
          bytes: payload.bytes,
          ...(payload.sha256 === undefined ? {} : { sha256: payload.sha256 }),
          ...(payload.mediaType === undefined ? {} : { mediaType: payload.mediaType }),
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
  private readonly sharedWorkspaces: SharedWorkspaceRouteHandlers | undefined
  private readonly sharedTopology: SharedTopologyRouteHandlers | undefined
  private readonly sandboxes: SandboxRouteHandlers | undefined
  private readonly workspaces: WorkspaceRouteHandlers | undefined
  private readonly eventStore: EventStore
  private readonly eventMapper: GatewayEventMapper
  private readonly eventStreamDefaultTail: 'latest' | 'earliest'
  private readonly scopedTokens: (() => Promise<readonly ControlPlaneScopedToken[]> | readonly ControlPlaneScopedToken[]) | undefined
  private readonly eventScopeFor: ControlPlaneServerOptions['eventScopeFor']
  private readonly eventAuthorization: ControlPlaneServerOptions['eventAuthorization']
  private readonly eventTopicAuthorization: ControlPlaneServerOptions['eventTopicAuthorization']
  private readonly eventScopeMetadata: ControlPlaneServerOptions['eventScopeMetadata']
  private readonly eventPollIntervalMs: number
  private readonly heartbeatIntervalMs: number
  private readonly eventBatchSize: number
  private readonly eventStreamMaxQueueEvents: number
  private readonly eventStreamMaxQueueBytes: number
  private readonly eventStreamDedupWindow: number
  private readonly eventStreamWriteTimeoutMs: number
  private readonly clock: Clock
  private readonly maxBodyBytes: number
  private readonly attachments: AttachmentRouteHandlers | undefined
  private readonly attachmentMaxBytes: number
  private readonly attachmentStatus: (() => unknown | Promise<unknown>) | undefined
  private readonly workerStatus: (() => Promise<GatewayWorkerHealth> | GatewayWorkerHealth) | undefined
  private readonly schedulerStatus: (() => Promise<GatewaySchedulerHealth> | GatewaySchedulerHealth) | undefined
  private readonly agentStatus: (() => Promise<AgentRuntimeStatus> | AgentRuntimeStatus) | undefined
  private readonly runtimeActivity: (() => Promise<RuntimeActivityView> | RuntimeActivityView) | undefined
  private readonly artifacts: ArtifactRepository | undefined
  private readonly artifactRoot: string | undefined
  private readonly artifactFilesRoot: string | undefined
  private readonly artifactAuthorization: ControlPlaneServerOptions['artifactAuthorization']
  private readonly requestShutdown: (() => void) | undefined
  private readonly storeIntegrity: (() => StoreIntegrityReportView | Promise<StoreIntegrityReportView>) | undefined
  private readonly storeStats: (() => StoreTransactionStatsView | Promise<StoreTransactionStatsView>) | undefined
  private readonly topicMigrationDryRun: (() => TopicMigrationDryRunReportView | Promise<TopicMigrationDryRunReportView>) | undefined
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
  private readonly eventSubscribers = new Set<EventStreamSubscriber>()
  private eventPollTimer: NodeJS.Timeout | undefined
  private eventBroadcastCursor: string | null = null
  private eventBroadcastPolling = false
  private eventStreamConnectionSequence = 0
  private eventStreamTotalConnections = 0
  private eventStreamSlowConsumerDisconnects = 0
  private eventStreamWriteTimeouts = 0
  private eventStreamMaxObservedQueueEvents = 0
  private eventStreamMaxObservedQueueBytes = 0
  private readonly eventStreamConnectionStates = new Map<number, EventStreamConnectionState>()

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
    this.sharedWorkspaces = options.sharedWorkspaces
    this.sharedTopology = options.sharedTopology
    this.sandboxes = options.sandboxes
    this.workspaces = options.workspaces
    this.eventStore = options.eventStore
    this.eventMapper = options.eventMapper ?? mapDomainEventToGateway
    this.eventStreamDefaultTail = options.eventStreamDefaultTail ?? 'earliest'
    this.scopedTokens = options.scopedTokens
    this.eventScopeFor = options.eventScopeFor
    this.eventAuthorization = options.eventAuthorization
    this.eventTopicAuthorization = options.eventTopicAuthorization
    this.eventScopeMetadata = options.eventScopeMetadata
    this.eventPollIntervalMs = options.eventPollIntervalMs ?? 500
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 15_000
    this.eventBatchSize = options.eventBatchSize ?? 100
    this.eventStreamMaxQueueEvents = options.eventStreamMaxQueueEvents ?? 1_024
    this.eventStreamMaxQueueBytes = options.eventStreamMaxQueueBytes ?? 4 * 1024 * 1024
    this.eventStreamDedupWindow = options.eventStreamDedupWindow ?? 4_096
    this.eventStreamWriteTimeoutMs = options.eventStreamWriteTimeoutMs ?? 15_000
    this.clock = options.clock ?? SYSTEM_CLOCK
    this.maxBodyBytes = options.maxBodyBytes ?? 1_048_576
    this.attachments = options.attachments
    this.attachmentMaxBytes = options.attachmentMaxBytes ?? 10 * 1024 * 1024
    this.attachmentStatus = options.attachmentStatus
    this.workerStatus = options.workerStatus
    this.schedulerStatus = options.schedulerStatus
    this.agentStatus = options.agentStatus
    this.runtimeActivity = options.runtimeActivity
    this.artifacts = options.artifacts
    this.artifactRoot = options.artifactRoot
    this.artifactFilesRoot = options.artifactFilesRoot
    this.artifactAuthorization = options.artifactAuthorization
    this.requestShutdown = options.requestShutdown
    this.storeIntegrity = options.storeIntegrity
    this.storeStats = options.storeStats
    this.topicMigrationDryRun = options.topicMigrationDryRun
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
    for (const [label, value] of [
      ['eventStreamMaxQueueEvents', this.eventStreamMaxQueueEvents],
      ['eventStreamMaxQueueBytes', this.eventStreamMaxQueueBytes],
      ['eventStreamDedupWindow', this.eventStreamDedupWindow],
      ['eventStreamWriteTimeoutMs', this.eventStreamWriteTimeoutMs],
    ] as const) {
      if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${label} must be a positive integer`)
    }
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
      const auth = await this.authenticate(request)
      if (auth === undefined) {
        jsonWrite(response, 401, resultErr(sheError('unauthorized', 'missing or invalid bearer token')))
        return
      }
      const url = new URL(request.url ?? '/', 'http://localhost')
      if (auth.kind === 'connector' && !isConnectorGatewayEndpoint(request.method, url.pathname)) {
        jsonWrite(response, 403, resultErr(sheError('forbidden', 'connector token is limited to gateway endpoints')))
        return
      }
      if (request.method === 'GET' && url.pathname === '/v1/runtime/activity') {
        if (this.runtimeActivity === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'runtime activity is not configured')))
          return
        }
        jsonWrite(response, 200, resultOk(await this.runtimeActivity()))
        return
      }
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
      let cachedBody: Promise<unknown> | undefined
      const readJson = (): Promise<unknown> => (cachedBody ??= this.readJson(request))
      if (auth.kind === 'connector'
        && request.method === 'POST'
        && (url.pathname === '/v1/commands' || url.pathname === '/v1/messages')) {
        const body = await readJson()
        const record = typeof body === 'object' && body !== null ? body as Record<string, unknown> : {}
        const payload = url.pathname === '/v1/commands' ? record.command : record.message
        const supplied = typeof payload === 'object' && payload !== null
          ? (payload as { readonly connectorId?: unknown }).connectorId
          : undefined
        if (supplied !== auth.connectorId) {
          jsonWrite(response, 403, resultErr(sheError('forbidden', 'connector token cannot act for another connector')))
          return
        }
      }
      const routeContext = {
        request,
        response,
        url,
        readJson,
      }
      if (await handleTopicRoutes(routeContext, this.topics)) return
      if (await handleGroupBackupRoutes(routeContext, this.groupBackups)) return
      if (await handleAgentGroupRoutes(routeContext, this.agentGroups)) return
      if (await handleWorkerDataRoutes(routeContext, this.workerData)) return
      if (await handleSecretaryRouteRoutes(routeContext, this.secretaryRoutes)) return
      if (await handleConnectorRoutes(routeContext, this.connectors)) return
      if (await handleAttachmentRoutes(routeContext, this.attachments, auth, this.attachmentMaxBytes)) return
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
      if (await handleSharedWorkspaceRoutes(routeContext, this.sharedWorkspaces, this.attachmentMaxBytes)) return
      if (await handleSharedTopologyRoutes(routeContext, this.sharedTopology)) return
      if (await handleSandboxRoutes(routeContext, this.sandboxes)) return
      if (await handleWorkspaceRoutes(routeContext, this.workspaces)) return
      if (await handleTaskRoutes(routeContext, this.agentTasks, {
        auth,
        authorizeTask: async task => await this.authorizeTaskSnapshot(auth, task),
      })) return

      if (request.method === 'GET' && url.pathname === '/v1/agents') {
        if (this.agentStatus === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'agent status is not configured')))
          return
        }
        jsonWrite(response, 200, resultOk(await this.agentStatus()))
        return
      }
      if (await handleArtifactRoutes(routeContext, this.artifacts, this.artifactRoot, {
        auth,
        ...(this.artifactFilesRoot === undefined ? {} : { artifactFilesRoot: this.artifactFilesRoot }),
        authorize: async input => {
          if (this.artifactAuthorization === undefined) return false
          return await this.artifactAuthorization(auth, {
            ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
            ...(input.artifact === undefined ? {} : { artifactId: input.artifact.id }),
          })
        },
      })) return
      if (await handleEventInspectorRoutes(routeContext, this.eventStore)) return
      if (await handleAdminRoutes(routeContext, {
        eventStreamMetrics: () => this.eventStreamMetrics(),
        ...(this.attachmentStatus === undefined ? {} : { attachmentStatus: this.attachmentStatus }),
        ...(this.requestShutdown === undefined ? {} : { requestShutdown: this.requestShutdown }),
        ...(this.storeIntegrity === undefined ? {} : { storeIntegrity: this.storeIntegrity }),
        ...(this.storeStats === undefined ? {} : { storeStats: this.storeStats }),
        ...(this.topicMigrationDryRun === undefined ? {} : { topicMigrationDryRun: this.topicMigrationDryRun }),
        ...(this.backupStore === undefined ? {} : { backupStore: this.backupStore }),
        ...(this.modelCredentials === undefined ? {} : { modelCredentials: this.modelCredentials }),
        ...(this.modelProxyStatus === undefined ? {} : { modelProxyStatus: this.modelProxyStatus }),
        ...(this.modelProxyCapabilities === undefined ? {} : { modelProxyCapabilities: this.modelProxyCapabilities }),
        ...(this.issueModelProxyCapability === undefined ? {} : { issueModelProxyCapability: this.issueModelProxyCapability }),
        ...(this.revokeModelProxyCapability === undefined ? {} : { revokeModelProxyCapability: this.revokeModelProxyCapability }),
        ...(this.rotateModelProxyCapability === undefined ? {} : { rotateModelProxyCapability: this.rotateModelProxyCapability }),
        ...(this.rebindModelProxyCapability === undefined ? {} : { rebindModelProxyCapability: this.rebindModelProxyCapability }),
      })) return
      if (auth.kind === 'connector' && request.method === 'GET' && url.pathname === '/v1/snapshot') {
        const snapshot = await this.handlers.snapshot()
        const allowedTasks: GatewaySnapshot['tasks'][number][] = []
        for (const task of snapshot.tasks) {
          if (await this.authorizeTaskSnapshot(auth, task)) allowedTasks.push(task)
        }
        jsonWrite(response, 200, resultOk({ ...snapshot, tasks: allowedTasks }))
        return
      }
      if (await handleGatewayRoutes(routeContext, this.handlers, {
        serverVersion: this.serverVersion,
        capabilities: this.capabilities,
      }, auth)) return

      if (request.method === 'GET' && url.pathname === '/v1/events') {
        await this.handleEvents(url, request, response, auth)
        return
      }
      jsonWrite(response, 404, resultErr(sheError('not_found', `unknown endpoint: ${request.method ?? '?'} ${url.pathname}`)))
    } catch (error) {
      if (!response.headersSent) {
        const mapped = domainErrorToHttp(error)
        jsonWrite(response, mapped.status, resultErr(mapped.error))
      } else {
        response.destroy()
      }
    }
  }

  /** Snapshot of bounded event-stream resource and slow-consumer metrics. */
  eventStreamMetrics(): EventStreamMetricsView {
    return {
      activeConnections: this.streams.size,
      totalConnections: this.eventStreamTotalConnections,
      slowConsumerDisconnects: this.eventStreamSlowConsumerDisconnects,
      writeTimeouts: this.eventStreamWriteTimeouts,
      maxObservedQueueEvents: this.eventStreamMaxObservedQueueEvents,
      maxObservedQueueBytes: this.eventStreamMaxObservedQueueBytes,
      maxQueueEvents: this.eventStreamMaxQueueEvents,
      maxQueueBytes: this.eventStreamMaxQueueBytes,
      dedupWindow: this.eventStreamDedupWindow,
      connections: [...this.eventStreamConnectionStates.values()]
        .sort((left, right) => left.id - right.id)
        .map(state => ({
          connectionId: state.id,
          startedAt: state.startedAt,
          queueEvents: state.queueEvents,
          queueBytes: state.queueBytes,
          pendingEvents: state.pendingEvents,
          pendingBytes: state.pendingBytes,
          dedupEntries: state.dedupEntries,
          dedupWindow: state.dedupWindow,
          sentEvents: state.sentEvents,
        })),
    }
  }

  private async handleEvents(
    url: URL,
    request: IncomingMessage,
    response: ServerResponse,
    auth: ControlPlaneAuthContext,
  ): Promise<void> {
    const requestedCursor = url.searchParams.get('cursor')
    let sequence: number | undefined
    if (requestedCursor !== null) {
      try {
        sequence = Number(/^evt:([1-9][0-9]*)$/.exec(requestedCursor)?.[1])
      } catch {
        sequence = undefined
      }
      if (!Number.isSafeInteger(sequence)) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', `invalid cursor: ${requestedCursor}`)))
        return
      }
      const bounds = await this.eventStore.bounds()
      if (bounds.oldestSequence !== null && sequence! < bounds.oldestSequence - 1) {
        jsonWrite(response, 409, resultErr(sheError('cursor_expired', 'event cursor is older than the replay window', {
          retryable: false,
          details: { cursor: requestedCursor, oldestSequence: bounds.oldestSequence, newestSequence: bounds.newestSequence },
        })))
        return
      }
    }

    const tail = url.searchParams.get('tail')?.trim().toLowerCase()
    let currentCursor = requestedCursor
    if (currentCursor === null) {
      const latest = tail === 'latest' || (tail === undefined && this.eventStreamDefaultTail === 'latest')
      if (latest) {
        const bounds = await this.eventStore.bounds()
        currentCursor = bounds.newestSequence === null ? null : `evt:${String(bounds.newestSequence)}`
      }
    }

    let scope: EventStreamScope | undefined
    if (this.eventScopeFor !== undefined) {
      scope = await this.eventScopeFor(auth, url, request)
    } else {
      const topicIds = url.searchParams.getAll('topicId').map(value => value.trim()).filter(Boolean)
      const taskIds = url.searchParams.getAll('taskId').map(value => value.trim()).filter(Boolean)
      const workspaceIds = url.searchParams.getAll('workspaceId').map(value => value.trim()).filter(Boolean)
      const teamGroupIds = url.searchParams.getAll('teamGroupId').map(value => value.trim()).filter(Boolean)
      const agentSessionIds = [...url.searchParams.getAll('agentSessionId'), ...url.searchParams.getAll('sessionId')]
        .map(value => value.trim())
        .filter(Boolean)
      if (topicIds.length > 0 || taskIds.length > 0 || workspaceIds.length > 0 || teamGroupIds.length > 0 || agentSessionIds.length > 0) {
        scope = {
          ...(topicIds.length === 0 ? {} : { topicIds: new Set(topicIds) }),
          ...(taskIds.length === 0 ? {} : { taskIds: new Set(taskIds) }),
          ...(workspaceIds.length === 0 ? {} : { workspaceIds: new Set(workspaceIds) }),
          ...(teamGroupIds.length === 0 ? {} : { teamGroupIds: new Set(teamGroupIds) }),
          ...(agentSessionIds.length === 0 ? {} : { agentSessionIds: new Set(agentSessionIds) }),
        }
      } else if (auth.kind === 'connector') {
        // Fail closed: a scoped connector token must never receive the global
        // stream when the host has not configured a scope resolver.
        scope = { topicIds: new Set(), redactUserMessageText: true }
      }
    }
    if (auth.kind === 'connector' && scope === undefined) {
      scope = { topicIds: new Set(), redactUserMessageText: true }
    }

    response.writeHead(200, {
      'content-type': 'application/x-ndjson',
      'cache-control': 'no-store',
      connection: 'keep-alive',
    })
    // Long-lived streams must expose response headers before the first event;
    // otherwise clients cannot distinguish an established idle stream from a
    // connection that is still pending.
    response.flushHeaders()

    const connectionId = ++this.eventStreamConnectionSequence
    this.eventStreamTotalConnections += 1
    const connectionState: EventStreamConnectionState = {
      id: connectionId,
      startedAt: this.clock.now(),
      queueEvents: 0,
      queueBytes: 0,
      pendingEvents: 0,
      pendingBytes: 0,
      dedupEntries: 0,
      dedupWindow: this.eventStreamDedupWindow,
      sentEvents: 0,
    }
    this.eventStreamConnectionStates.set(connectionId, connectionState)
    this.streams.add(response)

    interface QueuedEvent {
      readonly item: StoredEvent<SheDomainEvent>
      readonly bytes: number
    }
    let closed = false
    let resolveClosed!: () => void
    const closedPromise = new Promise<void>(resolve => { resolveClosed = resolve })
    const dedup = new BoundedEventDedup(this.eventStreamDedupWindow)
    let replaying = true
    const queue: QueuedEvent[] = []
    let queueBytes = 0
    const pending = new Map<number, QueuedEvent>()
    let pendingBytes = 0
    let processing = false
    let heartbeat: NodeJS.Timeout | undefined
    let subscriber: EventStreamSubscriber | undefined
    let onResponseError: (() => void) | undefined

    const syncConnectionMetrics = (): void => {
      connectionState.queueEvents = queue.length
      connectionState.queueBytes = queueBytes
      connectionState.pendingEvents = pending.size
      connectionState.pendingBytes = pendingBytes
      connectionState.dedupEntries = dedup.size
      connectionState.dedupWindow = dedup.windowLimit
      this.eventStreamMaxObservedQueueEvents = Math.max(this.eventStreamMaxObservedQueueEvents, queue.length)
      this.eventStreamMaxObservedQueueBytes = Math.max(this.eventStreamMaxObservedQueueBytes, queueBytes)
    }

    const cleanup = (reason: EventStreamCloseReason, destroy: boolean): void => {
      if (closed) return
      closed = true
      if (heartbeat !== undefined) clearInterval(heartbeat)
      if (subscriber !== undefined) this.eventSubscribers.delete(subscriber)
      if (onResponseError !== undefined) response.off('error', onResponseError)
      this.streams.delete(response)
      this.eventStreamConnectionStates.delete(connectionId)
      if (reason === 'slow_consumer') this.eventStreamSlowConsumerDisconnects += 1
      if (reason === 'write_timeout') this.eventStreamWriteTimeouts += 1
      if (this.eventSubscribers.size === 0) this.stopEventPoller()
      if (destroy && !response.destroyed) response.destroy()
      resolveClosed()
    }

    const waitForDrain = async (): Promise<void> => {
      if (closed || response.destroyed || response.writableEnded) return
      await new Promise<void>(resolve => {
        let settled = false
        let timer: NodeJS.Timeout | undefined
        const finish = (timeout: boolean): void => {
          if (settled) return
          settled = true
          if (timer !== undefined) clearTimeout(timer)
          response.off('drain', onDrain)
          response.off('close', onClose)
          response.off('error', onWaitError)
          if (timeout) cleanup('write_timeout', true)
          resolve()
        }
        const onDrain = (): void => finish(false)
        const onClose = (): void => finish(false)
        const onWaitError = (): void => finish(false)
        timer = setTimeout(() => finish(true), this.eventStreamWriteTimeoutMs)
        timer.unref()
        response.once('drain', onDrain)
        response.once('close', onClose)
        response.once('error', onWaitError)
      })
    }

    const writeItem = async (item: StoredEvent<SheDomainEvent>): Promise<void> => {
      if (closed) return
      const mapped = this.eventMapper(item)
      if (mapped === undefined || !eventMatchesScope(mapped, scope)) return
      const authorizationInput = eventAuthorizationInput(mapped)
      if (this.eventAuthorization !== undefined) {
        const allowed = await this.eventAuthorization(auth, authorizationInput)
        if (!allowed || closed) return
      } else if (this.eventTopicAuthorization !== undefined) {
        const allowed = await this.eventTopicAuthorization(auth, eventTopicId(mapped), eventTaskId(mapped))
        if (!allowed || closed) return
      }
      // Only authorized, deliverable events consume the bounded dedup window.
      if (!dedup.accept(item.sequence)) {
        syncConnectionMetrics()
        return
      }
      let scoped = eventForScope(mapped, scope)
      if (this.eventScopeMetadata !== undefined && (scoped.type === 'task' || scoped.type === 'approval')) {
        const metadata = await this.eventScopeMetadata(auth, authorizationInput)
        if (metadata !== undefined) scoped = applyEventScopeMetadata(scoped, metadata)
      }
      if (closed) return
      const frame = `${JSON.stringify(scoped)}\n`
      try {
        const ok = response.write(frame)
        connectionState.sentEvents += 1
        syncConnectionMetrics()
        if (!ok) await waitForDrain()
      } catch {
        cleanup('error', true)
      }
    }

    const pushQueue = (entry: QueuedEvent): boolean => {
      if (closed) return false
      if (
        queue.length + 1 > this.eventStreamMaxQueueEvents
        || queueBytes + entry.bytes > this.eventStreamMaxQueueBytes
      ) {
        cleanup('slow_consumer', true)
        return false
      }
      queue.push(entry)
      queueBytes += entry.bytes
      syncConnectionMetrics()
      return true
    }

    const drainQueue = async (): Promise<void> => {
      if (processing || closed) return
      processing = true
      try {
        while (!closed && queue.length > 0) {
          const entry = queue.shift()
          if (entry === undefined) break
          queueBytes -= entry.bytes
          syncConnectionMetrics()
          await writeItem(entry.item)
        }
      } finally {
        processing = false
        syncConnectionMetrics()
        if (!closed && queue.length > 0) void drainQueue()
      }
    }

    subscriber = {
      deliver: item => {
        if (closed) return
        const entry: QueuedEvent = { item, bytes: estimateStoredEventBytes(item) }
        if (replaying) {
          if (pending.has(item.sequence)) return
          if (
            pending.size + 1 > this.eventStreamMaxQueueEvents
            || pendingBytes + entry.bytes > this.eventStreamMaxQueueBytes
          ) {
            cleanup('slow_consumer', true)
            return
          }
          pending.set(item.sequence, entry)
          pendingBytes += entry.bytes
          syncConnectionMetrics()
          return
        }
        if (pushQueue(entry)) void drainQueue()
      },
    }
    this.eventSubscribers.add(subscriber)

    heartbeat = setInterval(() => {
      if (closed) return
      if (queue.length > 0 || response.writableNeedDrain) return
      try {
        const event: GatewayServerEvent = { type: 'heartbeat', at: this.clock.now() }
        const ok = response.write(`${JSON.stringify(event)}\n`)
        if (!ok) cleanup('slow_consumer', true)
      } catch {
        cleanup('error', true)
      }
    }, this.heartbeatIntervalMs)
    heartbeat.unref()

    onResponseError = () => cleanup('error', true)
    response.on('error', onResponseError)
    request.once('close', () => cleanup('client_closed', false))
    response.once('close', () => cleanup('client_closed', false))

    try {
      if (this.eventSubscribers.size === 1) await this.startEventPoller()
      while (!closed) {
        const page = await this.eventStore.readAfter(currentCursor, this.eventBatchSize)
        for (const item of page.events) {
          if (closed) break
          currentCursor = item.cursor
          await writeItem(item)
        }
        if (!page.hasMore) break
      }
      if (!closed) {
        const buffered = [...pending.values()].sort((left, right) => left.item.sequence - right.item.sequence)
        pending.clear()
        pendingBytes = 0
        replaying = false
        syncConnectionMetrics()
        for (const entry of buffered) {
          if (!pushQueue(entry)) break
        }
        if (!closed) void drainQueue()
      }
      await closedPromise
    } finally {
      cleanup('client_closed', false)
      if (!response.writableEnded && !response.destroyed) response.end()
    }
  }

  /** Start a single shared SQLite event poller for all active streams. */
  private async startEventPoller(): Promise<void> {
    if (this.eventBroadcastPolling) return
    this.eventBroadcastPolling = true
    const bounds = await this.eventStore.bounds()
    if (!this.eventBroadcastPolling || this.eventSubscribers.size === 0) {
      this.eventBroadcastPolling = false
      return
    }
    this.eventBroadcastCursor = bounds.newestSequence === null ? null : `evt:${String(bounds.newestSequence)}`
    this.scheduleEventPoll(0)
  }

  private stopEventPoller(): void {
    this.eventBroadcastPolling = false
    if (this.eventPollTimer !== undefined) {
      clearTimeout(this.eventPollTimer)
      this.eventPollTimer = undefined
    }
    this.eventBroadcastCursor = null
  }

  private scheduleEventPoll(delayMs: number): void {
    if (!this.eventBroadcastPolling || this.eventSubscribers.size === 0) return
    if (this.eventPollTimer !== undefined) return
    this.eventPollTimer = setTimeout(() => {
      this.eventPollTimer = undefined
      void this.pollBroadcastEvents()
    }, delayMs)
    this.eventPollTimer.unref()
  }

  private async pollBroadcastEvents(): Promise<void> {
    if (!this.eventBroadcastPolling || this.eventSubscribers.size === 0) return
    try {
      while (this.eventSubscribers.size > 0) {
        const page = await this.eventStore.readAfter(this.eventBroadcastCursor, this.eventBatchSize)
        for (const item of page.events) {
          this.eventBroadcastCursor = item.cursor
          for (const subscriber of [...this.eventSubscribers]) await subscriber.deliver(item)
        }
        if (!page.hasMore) break
      }
    } finally {
      this.scheduleEventPoll(this.eventPollIntervalMs)
    }
  }

  /**
   * Authorize one task-scoped read for a connector principal. Shared by the
   * snapshot filter and `GET /v1/tasks/:id/wait`; owner callers bypass it.
   */
  private async authorizeTaskSnapshot(
    auth: ControlPlaneAuthContext,
    task: Pick<GatewayTaskSnapshot, 'taskId' | 'topicId' | 'workspaceId' | 'teamGroupId' | 'agentSessionId'>,
  ): Promise<boolean> {
    if (auth.kind === 'owner') return true
    const input: EventAuthorizationInput = {
      ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
      taskId: task.taskId,
      ...(task.workspaceId === undefined ? {} : { workspaceId: task.workspaceId }),
      ...(task.teamGroupId === undefined ? {} : { teamGroupId: task.teamGroupId }),
      ...(task.agentSessionId === undefined ? {} : { agentSessionId: task.agentSessionId }),
    }
    if (this.eventAuthorization !== undefined) return await this.eventAuthorization(auth, input)
    if (this.eventTopicAuthorization !== undefined) return await this.eventTopicAuthorization(auth, task.topicId, task.taskId)
    return false
  }

  /** Constant-time bearer authentication with optional connector scoping. */
  private async authenticate(request: IncomingMessage): Promise<ControlPlaneAuthContext | undefined> {
    if (this.token === undefined || this.token === '') return { kind: 'owner' }
    const header = request.headers.authorization
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) return undefined
    const presented = header.slice('Bearer '.length)
    if (timingSafeEqualText(presented, this.token)) return { kind: 'owner' }
    if (this.scopedTokens === undefined) return undefined
    const digest = createHash('sha256').update(presented, 'utf8').digest('hex')
    const tokens = typeof this.scopedTokens === 'function' ? await this.scopedTokens() : await this.scopedTokens
    const match = tokens.find(item => timingSafeEqualText(digest, item.tokenHash))
    if (match === undefined) return undefined
    return {
      kind: 'connector',
      connectorId: match.connectorId,
      ...(match.principalId === undefined ? {} : { principalId: match.principalId }),
    }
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
