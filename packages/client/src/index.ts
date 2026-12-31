/** Thin, dependency-free client for the SHE control-plane gateway.v1 API. */

import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http'
import type {
  AttachmentRef,
  GatewayAttachmentUploadResult,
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
  AgentDiagnosticsView,
  StoreIntegrityReportView,
  GroupBackupConnectionView,
  GroupBackupJobView,
  GroupBackupPreviewView,
  StartGroupBackupAuthorizationRequest,
  StartGroupBackupAuthorizationResult,
  CompleteGroupBackupAuthorizationRequest,
  StartGroupBackupRequest,
  UpdateGroupBackupConnectionRequest,
  GroupRestoreView,
  RequestGroupRestoreRequest,
  StoreTransactionStatsView,
  TopicMigrationDryRunReportView,
  StoreBackupResultView,
  EventInspectorPageView,
  ModelCredentialMetadataView,
  ModelProxyCapabilityView,
  ModelProxyStatusView,
  IssueModelProxyCapabilityRequest,
  IssueModelProxyCapabilityResult,
  RebindModelProxyCapabilityRequest,
  RotateModelProxyCapabilityResult,
  AgentInstanceView,
  AgentWorkView,
  AgentModelCatalogView,
  AgentModelRef,
  GroupAgentModelUpdateRequest,
  GroupAgentModelUpdateResultView,
  AgentRuntimeStatus,
  ArtifactListItem,
  Result,
  SheError,
  AgentSessionView,
  CommunicationDeliveryStatusView,
  CommunicationMetricsView,
  ConversationBindingView,
  ConversationRouteView,
  CreateAgentSessionRequest,
  CreateConversationBindingRequest,
  CreateTopicRequest,
  CreateWorkspaceRequest,
  CancelTaskRequest,
  ClearTopicHistoryResultView,
  CreateScheduleRequest,
  RetryTaskRequest,
  ScheduleDetailView,
  ScheduleRunView,
  ScheduleView,
  PutConversationRouteRequest,
  ReplySessionInteractionRequest,
  SessionTranscriptView,
  SubmitTaskRequest,
  SubmitTaskResponse,
  TaskDetailView,
  TaskWaitResultView,
  TeamLeadGrantView,
  CreateTeamLeadGrantRequest,
  RevokeTeamLeadGrantRequest,
  TopicDetailView,
  UpdateAgentRegistrationRequest,
  TopicSummaryView,
  WorkspaceMigrationShadowReportView,
  WorkspaceView,
  UpdateScheduleRequest,
  UpdateTopicRequest,
  UpdateWorkspaceRequest,
  SandboxBatchLifecycleRequest,
  SandboxBatchLifecycleResult,
  AnyApprovalView,
  ApprovalGrantListQuery,
  ApprovalGrantView,
  ApprovalListQuery,
  CancelApprovalApiRequest,
  CreateApprovalGrantRequest,
  CreateTaskExecutionGrantRequest,
  CreateTaskProposalRequest,
  ExecuteWorkTaskRequest,
  ExecuteWorkTaskResponse,
  ProposalListItemView,
  RequestTaskExecutionApprovalRequest,
  ResolveApprovalApiRequest,
  RevokeApprovalGrantRequest,
  RevokeTaskExecutionGrantRequest,
  TaskExecutionGrantListQuery,
  TaskExecutionGrantView,
  TaskProposalApprovalResultView,
  TaskProposalView,
  CreateWorkTasksFromProposalRequest,
  WorkTaskMaterializationView,
  WorkTaskResultItemView,
  WorkTaskStatusView,
  WorkTaskView,
  SharePersonalSharedFolderRequest,
  SharedWorkspaceView,
  SyncTeamSharedFoldersRequest,
  TeamSharedFolderSyncView,
} from '@she/protocol'
import { SHE_CLIENT_VERSION, SheClientError, type SheClientErrorCode } from './errors.js'
import { approvalActorHeaders, type SheApprovalActorAuth } from './approval-actor.js'
import {
  CHANNEL_CAPABILITIES_V1,
  GATEWAY_PROTOCOL_VERSION,
  makeCapabilitySet,
} from '@she/protocol'

export { SHE_CLIENT_VERSION, SheClientError } from './errors.js'
export type { SheClientErrorCode } from './errors.js'
export { approvalActorHeaders, SHE_APPROVAL_ACTOR_HEADERS, type SheApprovalActorAuth } from './approval-actor.js'

export interface SheClientOptions {
  readonly socketPath: string
  readonly token?: string
  readonly clientVersion?: string
  readonly capabilities?: readonly string[]
  readonly timeoutMs?: number
}

export interface SubscribeOptions {
  readonly cursor?: string
  /** Explicit replay behavior when no cursor is supplied. */
  readonly tail?: 'latest' | 'earliest'
  /** Optional server-side event scope filters. Topic is only a label filter. */
  readonly topicId?: string
  readonly taskId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly agentSessionId?: string
  readonly signal?: AbortSignal
}

type JsonObject = Record<string, unknown>

function isRecord(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSheError(value: unknown): value is SheError {
  if (!isRecord(value)) return false
  return (
    typeof value.code === 'string' &&
    typeof value.message === 'string' &&
    typeof value.retryable === 'boolean'
  )
}

function errorFromPayload(payload: unknown, fallbackCode: SheClientErrorCode, fallbackMessage: string): SheClientError {
  if (isRecord(payload) && payload.ok === false && isSheError(payload.error)) {
    return new SheClientError(payload.error.code, payload.error.message, {
      retryable: payload.error.retryable,
      ...(payload.error.details === undefined ? {} : { details: payload.error.details }),
    })
  }
  if (isRecord(payload) && isSheError(payload)) {
    return new SheClientError(payload.code, payload.message, {
      retryable: payload.retryable,
      ...(payload.details === undefined ? {} : { details: payload.details }),
    })
  }
  return new SheClientError(fallbackCode, fallbackMessage)
}

function unwrapResult<T>(payload: unknown, fallbackMessage: string): T {
  if (!isRecord(payload) || typeof payload.ok !== 'boolean') {
    throw new SheClientError('internal', `invalid response: ${fallbackMessage}`)
  }
  if (!payload.ok) throw errorFromPayload(payload, 'internal', fallbackMessage)
  return payload.value as T
}

export class SheClient {
  private readonly socketPath: string
  private readonly token: string | undefined
  private readonly clientVersion: string
  private readonly capabilities: readonly string[]
  private readonly timeoutMs: number
  private closed = false

  constructor(options: SheClientOptions) {
    if (options.socketPath.trim() === '') throw new SheClientError('invalid_request', 'socketPath must not be empty')
    this.socketPath = options.socketPath
    this.token = options.token
    this.clientVersion = options.clientVersion ?? SHE_CLIENT_VERSION
    this.capabilities = options.capabilities ?? CHANNEL_CAPABILITIES_V1
    this.timeoutMs = options.timeoutMs ?? 30_000
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs < 1) {
      throw new SheClientError('invalid_request', 'timeoutMs must be a positive number')
    }
  }

  get endpoint(): string {
    return this.socketPath
  }

  async health(signal?: AbortSignal): Promise<GatewayHealth> {
    return this.requestJson<GatewayHealth>('GET', '/v1/health', undefined, signal)
  }

  async hello(input?: Partial<GatewayHello>): Promise<GatewayWelcome> {
    const hello: GatewayHello = {
      protocolVersions: input?.protocolVersions ?? [GATEWAY_PROTOCOL_VERSION],
      clientVersion: input?.clientVersion ?? this.clientVersion,
      capabilities: input?.capabilities ?? makeCapabilitySet(this.capabilities),
      ...(input?.extensions === undefined ? {} : { extensions: input.extensions }),
    }
    return this.requestJson<GatewayWelcome>('POST', '/v1/hello', hello)
  }

  async command(command: GatewayCommandRequest['command'], signal?: AbortSignal): Promise<GatewayCommandResult> {
    const body: GatewayCommandRequest = { protocolVersion: GATEWAY_PROTOCOL_VERSION, command }
    const response = await this.requestJson<unknown>('POST', '/v1/commands', body, signal)
    return unwrapResult<GatewayCommandResult>(response, 'command failed')
  }

  async message(message: GatewayMessageEvent, signal?: AbortSignal): Promise<GatewayMessageResult> {
    const body: GatewayMessageRequest = { protocolVersion: GATEWAY_PROTOCOL_VERSION, message }
    const response = await this.requestJson<unknown>('POST', '/v1/messages', body, signal)
    return unwrapResult<GatewayMessageResult>(response, 'message failed')
  }

  async interaction(
    interaction: GatewayInteractionRequest['interaction'],
    signal?: AbortSignal,
  ): Promise<GatewayInteractionResult> {
    const body: GatewayInteractionRequest = { protocolVersion: GATEWAY_PROTOCOL_VERSION, interaction }
    const response = await this.requestJson<unknown>('POST', '/v1/interactions', body, signal)
    return unwrapResult<GatewayInteractionResult>(response, 'interaction failed')
  }

  async snapshot(signal?: AbortSignal): Promise<GatewaySnapshot> {
    const response = await this.requestJson<unknown>('GET', '/v1/snapshot', undefined, signal)
    return unwrapResult<GatewaySnapshot>(response, 'snapshot failed')
  }

  /**
   * Upload one inbound attachment and receive the server-owned AttachmentRef
   * to place on a subsequent GatewayMessageEvent or GatewayCommandInvocation.
   */
  async uploadAttachment(input: {
    readonly fileName: string
    readonly mediaType?: string
    readonly bytes: Uint8Array
    readonly signal?: AbortSignal
  }): Promise<AttachmentRef> {
    this.assertOpen()
    const search = new URLSearchParams({ fileName: input.fileName })
    if (input.mediaType !== undefined && input.mediaType.trim() !== '') search.set('mediaType', input.mediaType.trim())
    const payload = Buffer.from(input.bytes)
    const headers: Record<string, string> = {
      accept: 'application/json',
      'content-type': 'application/octet-stream',
      'content-length': String(payload.byteLength),
    }
    if (this.token !== undefined && this.token !== '') headers.authorization = `Bearer ${this.token}`
    const timeout = AbortSignal.timeout(this.timeoutMs)
    const requestSignal = input.signal === undefined ? timeout : AbortSignal.any([input.signal, timeout])
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const request: ClientRequest = httpRequest(
        {
          socketPath: this.socketPath,
          path: `/v1/attachments?${search.toString()}`,
          method: 'POST',
          headers,
          signal: requestSignal,
        },
        resolve,
      )
      request.on('error', error => {
        const message = error instanceof Error ? error.message : String(error)
        reject(new SheClientError('transport_error', `cannot reach SHE control plane: ${message}`, {
          retryable: true,
          details: { socketPath: this.socketPath },
        }))
      })
      request.write(payload)
      request.end()
    })
    const chunks: Buffer[] = []
    for await (const chunk of response) chunks.push(Buffer.from(chunk))
    const text = Buffer.concat(chunks).toString('utf8')
    if (response.statusCode === undefined || response.statusCode < 200 || response.statusCode >= 300) {
      let payload: unknown
      try {
        payload = text === '' ? undefined : JSON.parse(text)
      } catch {
        payload = undefined
      }
      throw errorFromPayload(
        payload,
        'unavailable',
        `SHE control plane returned HTTP ${response.statusCode ?? 'unknown'}`,
      )
    }
    if (text === '') throw new SheClientError('internal', 'empty JSON response from SHE control plane')
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new SheClientError('internal', 'invalid JSON response from SHE control plane')
    }
    return unwrapResult<GatewayAttachmentUploadResult>(parsed, 'attachment upload failed').attachment
  }

  /** List TaskProposals by optional Topic label and/or Workspace/Team hard scope. */
  async proposals(query: {
    readonly topicId?: string
    readonly workspaceId?: string
    readonly teamGroupId?: string
    readonly query?: string
    readonly statuses?: readonly string[]
  } = {}, signal?: AbortSignal): Promise<readonly ProposalListItemView[]> {
    const search = new URLSearchParams()
    if (query.topicId !== undefined && query.topicId.trim() !== '') search.set('topicId', query.topicId)
    if (query.workspaceId !== undefined && query.workspaceId.trim() !== '') search.set('workspaceId', query.workspaceId)
    if (query.teamGroupId !== undefined && query.teamGroupId.trim() !== '') search.set('teamGroupId', query.teamGroupId)
    if (query.query !== undefined && query.query.trim() !== '') search.set('query', query.query)
    for (const status of query.statuses ?? []) search.append('status', status)
    const response = await this.requestJson<unknown>('GET', `/v1/proposals?${search.toString()}`, undefined, signal)
    return unwrapResult<readonly ProposalListItemView[]>(response, 'proposal list failed')
  }

  async proposal(proposalId: string, signal?: AbortSignal): Promise<TaskProposalView> {
    const response = await this.requestJson<unknown>('GET', `/v1/proposals/${encodeURIComponent(proposalId)}`, undefined, signal)
    return unwrapResult<TaskProposalView>(response, 'proposal detail failed')
  }

  async createProposal(input: CreateTaskProposalRequest, signal?: AbortSignal): Promise<TaskProposalView> {
    const response = await this.requestJson<unknown>('POST', '/v1/proposals', input, signal)
    return unwrapResult<TaskProposalView>(response, 'proposal create failed')
  }

  async requestProposalApproval(
    proposalId: string,
    input: RequestTaskExecutionApprovalRequest,
    signal?: AbortSignal,
    actorAuth?: SheApprovalActorAuth,
  ): Promise<TaskProposalApprovalResultView> {
    const path = `/v1/proposals/${encodeURIComponent(proposalId)}/request-approval`
    const response = await this.requestJson<unknown>(
      'POST',
      path,
      input,
      signal,
      actorAuth === undefined ? undefined : approvalActorHeaders(actorAuth, 'POST', path),
    )
    return unwrapResult<TaskProposalApprovalResultView>(response, 'proposal approval request failed')
  }

  async retryProposalMaterialization(proposalId: string, signal?: AbortSignal): Promise<TaskProposalView> {
    const response = await this.requestJson<unknown>(
      'POST',
      `/v1/proposals/${encodeURIComponent(proposalId)}/materialize`,
      undefined,
      signal,
    )
    return unwrapResult<TaskProposalView>(response, 'work task materialization retry failed')
  }

  async workTaskResults(query: {
    readonly topicId?: string
    readonly workspaceId?: string
    readonly teamGroupId?: string
    readonly query?: string
    readonly statuses?: readonly WorkTaskStatusView[]
    readonly includeChildTasks?: boolean
  } = {}, signal?: AbortSignal): Promise<readonly WorkTaskResultItemView[]> {
    const search = new URLSearchParams()
    if (query.topicId !== undefined && query.topicId.trim() !== '') search.set('topicId', query.topicId)
    if (query.workspaceId !== undefined && query.workspaceId.trim() !== '') search.set('workspaceId', query.workspaceId)
    if (query.teamGroupId !== undefined && query.teamGroupId.trim() !== '') search.set('teamGroupId', query.teamGroupId)
    if (query.query !== undefined && query.query.trim() !== '') search.set('query', query.query)
    for (const status of query.statuses ?? []) search.append('status', status)
    if (query.includeChildTasks === true) search.set('includeChildTasks', '1')
    const response = await this.requestJson<unknown>('GET', `/v1/work-tasks?${search.toString()}`, undefined, signal)
    return unwrapResult<readonly WorkTaskResultItemView[]>(response, 'work task result list failed')
  }

  async updateWorkTaskResult(
    taskId: string,
    input: {
      readonly status?: WorkTaskStatusView
      readonly resultSummary?: string
      readonly artifactCount?: number
    },
    signal?: AbortSignal,
  ): Promise<WorkTaskView> {
    const response = await this.requestJson<unknown>(
      'PATCH',
      `/v1/work-tasks/${encodeURIComponent(taskId)}`,
      input,
      signal,
    )
    return unwrapResult<WorkTaskView>(response, 'work task result update failed')
  }

  async executeWorkTask(
    taskId: string,
    input: ExecuteWorkTaskRequest = {},
    signal?: AbortSignal,
  ): Promise<ExecuteWorkTaskResponse> {
    const response = await this.requestJson<unknown>(
      'POST',
      `/v1/work-tasks/${encodeURIComponent(taskId)}/execute`,
      input,
      signal,
    )
    return unwrapResult<ExecuteWorkTaskResponse>(response, 'WorkTask execution failed')
  }

  async createProposalWorkTasks(
    proposalId: string,
    input: CreateWorkTasksFromProposalRequest,
    signal?: AbortSignal,
  ): Promise<WorkTaskMaterializationView> {
    const response = await this.requestJson<unknown>(
      'POST',
      `/v1/proposals/${encodeURIComponent(proposalId)}/work-tasks`,
      input,
      signal,
    )
    return unwrapResult<WorkTaskMaterializationView>(response, 'work task creation failed')
  }

  async approvalGrants(query: ApprovalGrantListQuery = {}, signal?: AbortSignal): Promise<readonly ApprovalGrantView[]> {
    const search = new URLSearchParams()
    if (query.teamGroupId !== undefined && query.teamGroupId.trim() !== '') search.set('teamGroupId', query.teamGroupId)
    if (query.includeRevoked === true) search.set('includeRevoked', '1')
    const suffix = search.size === 0 ? '' : `?${search.toString()}`
    const response = await this.requestJson<unknown>('GET', `/v1/approval-grants${suffix}`, undefined, signal)
    return unwrapResult<readonly ApprovalGrantView[]>(response, 'approval grant list failed')
  }

  async createApprovalGrant(
    input: CreateApprovalGrantRequest,
    signal?: AbortSignal,
    actorAuth?: SheApprovalActorAuth,
  ): Promise<ApprovalGrantView> {
    const path = '/v1/approval-grants'
    const response = await this.requestJson<unknown>(
      'POST',
      path,
      input,
      signal,
      actorAuth === undefined ? undefined : approvalActorHeaders(actorAuth, 'POST', path),
    )
    return unwrapResult<ApprovalGrantView>(response, 'approval grant create failed')
  }

  async revokeApprovalGrant(
    grantId: string,
    input: RevokeApprovalGrantRequest = {},
    signal?: AbortSignal,
    actorAuth?: SheApprovalActorAuth,
  ): Promise<ApprovalGrantView> {
    const path = `/v1/approval-grants/${encodeURIComponent(grantId)}/revoke`
    const response = await this.requestJson<unknown>(
      'POST',
      path,
      input,
      signal,
      actorAuth === undefined ? undefined : approvalActorHeaders(actorAuth, 'POST', path),
    )
    return unwrapResult<ApprovalGrantView>(response, 'approval grant revoke failed')
  }

  async taskExecutionGrants(query: TaskExecutionGrantListQuery = {}, signal?: AbortSignal): Promise<readonly TaskExecutionGrantView[]> {
    const search = new URLSearchParams()
    if (query.topicId !== undefined && query.topicId.trim() !== '') search.set('topicId', query.topicId)
    if (query.workspaceId !== undefined && query.workspaceId.trim() !== '') search.set('workspaceId', query.workspaceId)
    if (query.teamGroupId !== undefined && query.teamGroupId.trim() !== '') search.set('teamGroupId', query.teamGroupId)
    if (query.rootTaskId !== undefined && query.rootTaskId.trim() !== '') search.set('rootTaskId', query.rootTaskId)
    if (query.granteeAgentId !== undefined && query.granteeAgentId.trim() !== '') search.set('granteeAgentId', query.granteeAgentId)
    if (query.includeRevoked === true) search.set('includeRevoked', '1')
    const suffix = search.size === 0 ? '' : `?${search.toString()}`
    const response = await this.requestJson<unknown>('GET', `/v1/task-execution-grants${suffix}`, undefined, signal)
    return unwrapResult<readonly TaskExecutionGrantView[]>(response, 'task execution grant list failed')
  }

  async createTaskExecutionGrant(
    input: CreateTaskExecutionGrantRequest,
    signal?: AbortSignal,
    actorAuth?: SheApprovalActorAuth,
  ): Promise<TaskExecutionGrantView> {
    const path = '/v1/task-execution-grants'
    const response = await this.requestJson<unknown>(
      'POST',
      path,
      input,
      signal,
      actorAuth === undefined ? undefined : approvalActorHeaders(actorAuth, 'POST', path),
    )
    return unwrapResult<TaskExecutionGrantView>(response, 'task execution grant create failed')
  }

  async revokeTaskExecutionGrant(
    grantId: string,
    input: RevokeTaskExecutionGrantRequest = {},
    signal?: AbortSignal,
    actorAuth?: SheApprovalActorAuth,
  ): Promise<TaskExecutionGrantView> {
    const path = `/v1/task-execution-grants/${encodeURIComponent(grantId)}/revoke`
    const response = await this.requestJson<unknown>(
      'POST',
      path,
      input,
      signal,
      actorAuth === undefined ? undefined : approvalActorHeaders(actorAuth, 'POST', path),
    )
    return unwrapResult<TaskExecutionGrantView>(response, 'task execution grant revoke failed')
  }

  async approvals(query: ApprovalListQuery = {}, signal?: AbortSignal): Promise<readonly AnyApprovalView[]> {
    const search = new URLSearchParams()
    if (query.kind !== undefined) search.set('kind', query.kind)
    if (query.status !== undefined) search.set('status', query.status)
    if (query.taskId !== undefined) search.set('taskId', query.taskId)
    if (query.topicId !== undefined) search.set('topicId', query.topicId)
    if (query.teamGroupId !== undefined) search.set('teamGroupId', query.teamGroupId)
    const suffix = search.size === 0 ? '' : `?${search.toString()}`
    const response = await this.requestJson<unknown>('GET', `/v1/approvals${suffix}`, undefined, signal)
    return unwrapResult<readonly AnyApprovalView[]>(response, 'approval list failed')
  }

  async approval(approvalId: string, signal?: AbortSignal): Promise<AnyApprovalView> {
    const response = await this.requestJson<unknown>('GET', `/v1/approvals/${encodeURIComponent(approvalId)}`, undefined, signal)
    return unwrapResult<AnyApprovalView>(response, 'approval detail failed')
  }

  async resolveApproval(
    approvalId: string,
    input: ResolveApprovalApiRequest,
    signal?: AbortSignal,
    actorAuth?: SheApprovalActorAuth,
  ): Promise<AnyApprovalView> {
    const path = `/v1/approvals/${encodeURIComponent(approvalId)}/resolve`
    const response = await this.requestJson<unknown>(
      'POST',
      path,
      input,
      signal,
      actorAuth === undefined ? undefined : approvalActorHeaders(actorAuth, 'POST', path),
    )
    return unwrapResult<AnyApprovalView>(response, 'approval resolve failed')
  }

  async cancelApproval(
    approvalId: string,
    input: CancelApprovalApiRequest = {},
    signal?: AbortSignal,
    actorAuth?: SheApprovalActorAuth,
  ): Promise<AnyApprovalView> {
    const path = `/v1/approvals/${encodeURIComponent(approvalId)}/cancel`
    const response = await this.requestJson<unknown>(
      'POST',
      path,
      input,
      signal,
      actorAuth === undefined ? undefined : approvalActorHeaders(actorAuth, 'POST', path),
    )
    return unwrapResult<AnyApprovalView>(response, 'approval cancel failed')
  }

  /** Read-only Topic list for PWA/CLI management surfaces. */
  async topics(signal?: AbortSignal): Promise<readonly TopicSummaryView[]> {
    const response = await this.requestJson<unknown>('GET', '/v1/topics', undefined, signal)
    return unwrapResult<readonly TopicSummaryView[]>(response, 'topic list failed')
  }

  async topic(topicId: string, signal?: AbortSignal): Promise<TopicDetailView> {
    const response = await this.requestJson<unknown>('GET', `/v1/topics/${encodeURIComponent(topicId)}`, undefined, signal)
    return unwrapResult<TopicDetailView>(response, 'topic detail failed')
  }

  async topicSessions(topicId: string, signal?: AbortSignal): Promise<readonly AgentSessionView[]> {
    const response = await this.requestJson<unknown>('GET', `/v1/topics/${encodeURIComponent(topicId)}/sessions`, undefined, signal)
    return unwrapResult<readonly AgentSessionView[]>(response, 'topic sessions failed')
  }

  async topicBindings(topicId: string, signal?: AbortSignal): Promise<readonly ConversationBindingView[]> {
    const response = await this.requestJson<unknown>('GET', `/v1/topics/${encodeURIComponent(topicId)}/bindings`, undefined, signal)
    return unwrapResult<readonly ConversationBindingView[]>(response, 'topic bindings failed')
  }

  /** Create an independent project topic and return its composed management view. */
  async createTopic(input: CreateTopicRequest, signal?: AbortSignal): Promise<TopicDetailView> {
    const response = await this.requestJson<unknown>('POST', '/v1/topics', input, signal)
    return unwrapResult<TopicDetailView>(response, 'topic create failed')
  }

  async updateTopic(topicId: string, input: UpdateTopicRequest, signal?: AbortSignal): Promise<TopicDetailView> {
    const response = await this.requestJson<unknown>('PATCH', `/v1/topics/${encodeURIComponent(topicId)}`, input, signal)
    return unwrapResult<TopicDetailView>(response, 'topic update failed')
  }

  async archiveTopic(topicId: string, signal?: AbortSignal): Promise<TopicDetailView> {
    const response = await this.requestJson<unknown>('POST', `/v1/topics/${encodeURIComponent(topicId)}/archive`, {}, signal)
    return unwrapResult<TopicDetailView>(response, 'topic archive failed')
  }

  /** Workspace (hard project/file scope) management introduced by Topic demotion Phase 2. */
  async workspaces(signal?: AbortSignal): Promise<readonly WorkspaceView[]> {
    const response = await this.requestJson<unknown>('GET', '/v1/workspaces', undefined, signal)
    return unwrapResult<readonly WorkspaceView[]>(response, 'workspace list failed')
  }

  async workspace(workspaceId: string, signal?: AbortSignal): Promise<WorkspaceView> {
    const response = await this.requestJson<unknown>('GET', `/v1/workspaces/${encodeURIComponent(workspaceId)}`, undefined, signal)
    return unwrapResult<WorkspaceView>(response, 'workspace detail failed')
  }

  async createWorkspace(input: CreateWorkspaceRequest, signal?: AbortSignal): Promise<WorkspaceView> {
    const response = await this.requestJson<unknown>('POST', '/v1/workspaces', input, signal)
    return unwrapResult<WorkspaceView>(response, 'workspace create failed')
  }

  async updateWorkspace(workspaceId: string, input: UpdateWorkspaceRequest, signal?: AbortSignal): Promise<WorkspaceView> {
    const response = await this.requestJson<unknown>('PATCH', `/v1/workspaces/${encodeURIComponent(workspaceId)}`, input, signal)
    return unwrapResult<WorkspaceView>(response, 'workspace update failed')
  }

  /** Control-plane batch restart/recreate across all, Team or explicit Agents. */
  async batchSandboxLifecycle(input: SandboxBatchLifecycleRequest, signal?: AbortSignal): Promise<SandboxBatchLifecycleResult> {
    const response = await this.requestJson<unknown>('POST', '/v1/sandboxes/batch-lifecycle', input, signal)
    return unwrapResult<SandboxBatchLifecycleResult>(response, 'sandbox batch lifecycle failed')
  }

  /** Owner/admin-only share2x for one Agent personal shared folder. */
  async sharePersonalSharedFolder(
    resourceId: string,
    input: SharePersonalSharedFolderRequest,
    signal?: AbortSignal,
  ): Promise<SharedWorkspaceView> {
    const response = await this.requestJson<unknown>(
      'POST',
      `/v1/shared-workspaces/${encodeURIComponent(resourceId)}/share`,
      input,
      signal,
    )
    return unwrapResult<SharedWorkspaceView>(response, 'personal shared folder share failed')
  }

  /** Reconcile automatic per-Agent Team shared folders; retry after busy skips. */
  async syncTeamSharedFolders(
    input: SyncTeamSharedFoldersRequest,
    signal?: AbortSignal,
  ): Promise<TeamSharedFolderSyncView> {
    const response = await this.requestJson<unknown>('POST', '/v1/shared-workspaces/team-sync', input, signal)
    return unwrapResult<TeamSharedFolderSyncView>(response, 'team shared folders sync failed')
  }

  /** One-click create/sync Team shared space using the same idempotent contract. */
  async ensureTeamSharedSpace(
    input: import('@she/protocol').EnsureTeamSharedSpaceRequest,
    signal?: AbortSignal,
  ): Promise<TeamSharedFolderSyncView> {
    const response = await this.requestJson<unknown>('POST', '/v1/shared-workspaces/team-shared-space', input, signal)
    return unwrapResult<TeamSharedFolderSyncView>(response, 'team shared space creation failed')
  }

  async workspaceMigrationShadow(signal?: AbortSignal): Promise<WorkspaceMigrationShadowReportView> {
    const response = await this.requestJson<unknown>('GET', '/v1/workspaces/migration-shadow', undefined, signal)
    return unwrapResult<WorkspaceMigrationShadowReportView>(response, 'workspace migration shadow failed')
  }

  async createTopicBinding(
    topicId: string,
    input: CreateConversationBindingRequest,
    signal?: AbortSignal,
  ): Promise<ConversationBindingView> {
    const response = await this.requestJson<unknown>('POST', `/v1/topics/${encodeURIComponent(topicId)}/bindings`, input, signal)
    return unwrapResult<ConversationBindingView>(response, 'conversation binding failed')
  }

  async unbindConversation(bindingId: string, signal?: AbortSignal): Promise<ConversationBindingView> {
    const response = await this.requestJson<unknown>('DELETE', `/v1/bindings/${encodeURIComponent(bindingId)}`, undefined, signal)
    return unwrapResult<ConversationBindingView>(response, 'conversation unbind failed')
  }

  async createTopicSession(
    topicId: string,
    input: CreateAgentSessionRequest,
    signal?: AbortSignal,
  ): Promise<AgentSessionView> {
    const response = await this.requestJson<unknown>('POST', `/v1/topics/${encodeURIComponent(topicId)}/sessions`, input, signal)
    return unwrapResult<AgentSessionView>(response, 'agent session create failed')
  }

  async resumeAgentSession(sessionId: string, signal?: AbortSignal): Promise<AgentSessionView> {
    const response = await this.requestJson<unknown>('POST', `/v1/sessions/${encodeURIComponent(sessionId)}/resume`, {}, signal)
    return unwrapResult<AgentSessionView>(response, 'agent session resume failed')
  }

  async closeAgentSession(sessionId: string, signal?: AbortSignal): Promise<AgentSessionView> {
    const response = await this.requestJson<unknown>('POST', `/v1/sessions/${encodeURIComponent(sessionId)}/close`, {}, signal)
    return unwrapResult<AgentSessionView>(response, 'agent session close failed')
  }

  /** Read-only OpenCode adapter health and worker workspace authorization view. */
  async agents(signal?: AbortSignal): Promise<AgentRuntimeStatus> {
    const response = await this.requestJson<unknown>('GET', '/v1/agents', undefined, signal)
    return unwrapResult<AgentRuntimeStatus>(response, 'agent status failed')
  }

  /** Routable host and sandbox agent instances. */
  async agentRegistry(signal?: AbortSignal): Promise<readonly AgentInstanceView[]> {
    const response = await this.requestJson<unknown>('GET', '/v1/agent-registry', undefined, signal)
    return unwrapResult<readonly AgentInstanceView[]>(response, 'agent registry failed')
  }

  async updateAgent(agentId: string, input: UpdateAgentRegistrationRequest, signal?: AbortSignal): Promise<AgentInstanceView> {
    const response = await this.requestJson<unknown>('PATCH', `/v1/agents/${encodeURIComponent(agentId)}`, input, signal)
    return unwrapResult<AgentInstanceView>(response, 'agent update failed')
  }

  async refreshAgentHealth(agentId: string, signal?: AbortSignal): Promise<AgentInstanceView> {
    const response = await this.requestJson<unknown>('POST', `/v1/agents/${encodeURIComponent(agentId)}/health`, {}, signal)
    return unwrapResult<AgentInstanceView>(response, 'agent health refresh failed')
  }

  async agentModels(agentId: string, signal?: AbortSignal): Promise<AgentModelCatalogView> {
    const response = await this.requestJson<unknown>('GET', `/v1/agents/${encodeURIComponent(agentId)}/models`, undefined, signal)
    return unwrapResult<AgentModelCatalogView>(response, 'agent model catalog lookup failed')
  }

  async setAgentModel(agentId: string, model: AgentModelRef | null, signal?: AbortSignal): Promise<AgentModelCatalogView> {
    const response = await this.requestJson<unknown>('PATCH', `/v1/agents/${encodeURIComponent(agentId)}/model`, { model }, signal)
    return unwrapResult<AgentModelCatalogView>(response, 'agent model update failed')
  }

  async groupAgentModels(groupId: string, signal?: AbortSignal): Promise<readonly AgentModelCatalogView[]> {
    const response = await this.requestJson<unknown>('GET', `/v1/agent-groups/${encodeURIComponent(groupId)}/agents/models`, undefined, signal)
    return unwrapResult<readonly AgentModelCatalogView[]>(response, 'group model catalog lookup failed')
  }

  async setGroupAgentModels(groupId: string, input: GroupAgentModelUpdateRequest, signal?: AbortSignal): Promise<GroupAgentModelUpdateResultView> {
    const response = await this.requestJson<unknown>('PATCH', `/v1/agent-groups/${encodeURIComponent(groupId)}/agents/model`, input, signal)
    return unwrapResult<GroupAgentModelUpdateResultView>(response, 'group model update failed')
  }

  async agentWork(agentId: string, signal?: AbortSignal): Promise<AgentWorkView> {
    const response = await this.requestJson<unknown>('GET', `/v1/agents/${encodeURIComponent(agentId)}/work`, undefined, signal)
    return unwrapResult<AgentWorkView>(response, 'agent work lookup failed')
  }

  async agentTasks(agentId: string, query: { readonly limit?: number; readonly offset?: number } = {}, signal?: AbortSignal): Promise<readonly GatewayTaskSnapshot[]> {
    const params = new URLSearchParams()
    if (query.limit !== undefined) params.set('limit', String(query.limit))
    if (query.offset !== undefined) params.set('offset', String(query.offset))
    const suffix = params.size === 0 ? '' : `?${params.toString()}`
    const response = await this.requestJson<unknown>('GET', `/v1/agents/${encodeURIComponent(agentId)}/tasks${suffix}`, undefined, signal)
    return unwrapResult<readonly GatewayTaskSnapshot[]>(response, 'agent task list failed')
  }

  async agentDiagnostics(agentId: string, signal?: AbortSignal): Promise<AgentDiagnosticsView> {
    const response = await this.requestJson<unknown>('GET', `/v1/agents/${encodeURIComponent(agentId)}/diagnostics`, undefined, signal)
    return unwrapResult<AgentDiagnosticsView>(response, 'agent diagnostics failed')
  }

  async agentSessions(query: {
    readonly topicId?: string
    readonly workspaceId?: string
    readonly agentId?: string
    readonly conversationKey?: string
  } = {}, signal?: AbortSignal): Promise<readonly AgentSessionView[]> {
    const params = new URLSearchParams()
    if (query.topicId !== undefined) params.set('topicId', query.topicId)
    if (query.workspaceId !== undefined) params.set('workspaceId', query.workspaceId)
    if (query.agentId !== undefined) params.set('agentId', query.agentId)
    if (query.conversationKey !== undefined) params.set('conversationKey', query.conversationKey)
    const suffix = params.size === 0 ? '' : `?${params.toString()}`
    const response = await this.requestJson<unknown>('GET', `/v1/sessions${suffix}`, undefined, signal)
    return unwrapResult<readonly AgentSessionView[]>(response, 'agent session list failed')
  }

  async sessionTranscript(sessionId: string, limit = 200, signal?: AbortSignal): Promise<SessionTranscriptView> {
    const response = await this.requestJson<unknown>('GET', `/v1/sessions/${encodeURIComponent(sessionId)}/messages?limit=${String(limit)}`, undefined, signal)
    return unwrapResult<SessionTranscriptView>(response, 'session transcript failed')
  }

  async selectAgentSessionModel(sessionId: string, model: AgentModelRef, signal?: AbortSignal): Promise<AgentSessionView> {
    const response = await this.requestJson<unknown>('PATCH', `/v1/sessions/${encodeURIComponent(sessionId)}/model`, { model }, signal)
    return unwrapResult<AgentSessionView>(response, 'session model selection failed')
  }

  async clearSessionHistory(sessionId: string, signal?: AbortSignal): Promise<AgentSessionView> {
    const response = await this.requestJson<unknown>('DELETE', `/v1/sessions/${encodeURIComponent(sessionId)}/messages`, undefined, signal)
    return unwrapResult<AgentSessionView>(response, 'session history clear failed')
  }

  async teamLeadGrants(query: { readonly teamGroupId?: string; readonly rootTaskId?: string } = {}, signal?: AbortSignal): Promise<readonly TeamLeadGrantView[]> {
    const params = new URLSearchParams()
    if (query.teamGroupId !== undefined) params.set('teamGroupId', query.teamGroupId)
    if (query.rootTaskId !== undefined) params.set('rootTaskId', query.rootTaskId)
    const suffix = params.size === 0 ? '' : `?${params.toString()}`
    const response = await this.requestJson<unknown>('GET', `/v1/team-lead-grants${suffix}`, undefined, signal)
    return unwrapResult<readonly TeamLeadGrantView[]>(response, 'team lead grant list failed')
  }

  async createTeamLeadGrant(input: CreateTeamLeadGrantRequest, signal?: AbortSignal): Promise<TeamLeadGrantView> {
    const response = await this.requestJson<unknown>('POST', '/v1/team-lead-grants', input, signal)
    return unwrapResult<TeamLeadGrantView>(response, 'team lead grant creation failed')
  }

  async revokeTeamLeadGrant(grantId: string, input: RevokeTeamLeadGrantRequest = {}, signal?: AbortSignal): Promise<TeamLeadGrantView> {
    const response = await this.requestJson<unknown>(
      'POST',
      `/v1/team-lead-grants/${encodeURIComponent(grantId)}/revoke`,
      input,
      signal,
    )
    return unwrapResult<TeamLeadGrantView>(response, 'team lead grant revoke failed')
  }

  async conversationRoute(connectorId: string | undefined, conversationKey: string, signal?: AbortSignal): Promise<ConversationRouteView> {
    const params = new URLSearchParams()
    if (connectorId !== undefined && connectorId.trim() !== '') params.set('connectorId', connectorId.trim())
    const suffix = params.size === 0 ? '' : `?${params.toString()}`
    const response = await this.requestJson<unknown>(
      'GET',
      `/v1/conversations/${encodeURIComponent(conversationKey)}/route${suffix}`,
      undefined,
      signal,
    )
    return unwrapResult<ConversationRouteView>(response, 'conversation route lookup failed')
  }

  async putConversationRoute(
    connectorId: string | undefined,
    conversationKey: string,
    input: PutConversationRouteRequest,
    signal?: AbortSignal,
  ): Promise<ConversationRouteView> {
    const params = new URLSearchParams()
    if (connectorId !== undefined && connectorId.trim() !== '') params.set('connectorId', connectorId.trim())
    const suffix = params.size === 0 ? '' : `?${params.toString()}`
    const response = await this.requestJson<unknown>(
      'PUT',
      `/v1/conversations/${encodeURIComponent(conversationKey)}/route${suffix}`,
      input,
      signal,
    )
    return unwrapResult<ConversationRouteView>(response, 'conversation route update failed')
  }

  async clearTopicHistory(topicId: string, signal?: AbortSignal): Promise<ClearTopicHistoryResultView> {
    const response = await this.requestJson<unknown>('DELETE', `/v1/topics/${encodeURIComponent(topicId)}/messages`, undefined, signal)
    return unwrapResult<ClearTopicHistoryResultView>(response, 'topic history clear failed')
  }

  async replySessionInteraction(
    sessionId: string,
    interactionId: string,
    input: ReplySessionInteractionRequest,
    signal?: AbortSignal,
  ): Promise<{ readonly replied: true }> {
    const response = await this.requestJson<unknown>(
      'POST',
      `/v1/sessions/${encodeURIComponent(sessionId)}/interactions/${encodeURIComponent(interactionId)}/reply`,
      input,
      signal,
    )
    return unwrapResult<{ readonly replied: true }>(response, 'session interaction reply failed')
  }

  async schedules(query: {
    readonly topicId?: string
    readonly workspaceId?: string
    readonly teamGroupId?: string
    readonly status?: string
    readonly limit?: number
    readonly offset?: number
  } = {}, signal?: AbortSignal): Promise<readonly ScheduleView[]> {
    const params = new URLSearchParams()
    if (query.topicId !== undefined) params.set('topicId', query.topicId)
    if (query.workspaceId !== undefined) params.set('workspaceId', query.workspaceId)
    if (query.teamGroupId !== undefined) params.set('teamGroupId', query.teamGroupId)
    if (query.status !== undefined) params.set('status', query.status)
    if (query.limit !== undefined) params.set('limit', String(query.limit))
    if (query.offset !== undefined) params.set('offset', String(query.offset))
    const suffix = params.size === 0 ? '' : `?${params.toString()}`
    const response = await this.requestJson<unknown>('GET', `/v1/schedules${suffix}`, undefined, signal)
    return unwrapResult<readonly ScheduleView[]>(response, 'schedule list failed')
  }

  async schedule(scheduleId: string, signal?: AbortSignal): Promise<ScheduleDetailView> {
    const response = await this.requestJson<unknown>('GET', `/v1/schedules/${encodeURIComponent(scheduleId)}`, undefined, signal)
    return unwrapResult<ScheduleDetailView>(response, 'schedule detail failed')
  }

  async createSchedule(input: CreateScheduleRequest, signal?: AbortSignal): Promise<ScheduleDetailView> {
    const response = await this.requestJson<unknown>('POST', '/v1/schedules', input, signal)
    return unwrapResult<ScheduleDetailView>(response, 'schedule create failed')
  }

  async updateSchedule(scheduleId: string, input: UpdateScheduleRequest, signal?: AbortSignal): Promise<ScheduleDetailView> {
    const response = await this.requestJson<unknown>('PATCH', `/v1/schedules/${encodeURIComponent(scheduleId)}`, input, signal)
    return unwrapResult<ScheduleDetailView>(response, 'schedule update failed')
  }

  async pauseSchedule(scheduleId: string, signal?: AbortSignal): Promise<ScheduleDetailView> {
    const response = await this.requestJson<unknown>('POST', `/v1/schedules/${encodeURIComponent(scheduleId)}/pause`, {}, signal)
    return unwrapResult<ScheduleDetailView>(response, 'schedule pause failed')
  }

  async resumeSchedule(scheduleId: string, signal?: AbortSignal): Promise<ScheduleDetailView> {
    const response = await this.requestJson<unknown>('POST', `/v1/schedules/${encodeURIComponent(scheduleId)}/resume`, {}, signal)
    return unwrapResult<ScheduleDetailView>(response, 'schedule resume failed')
  }

  async runScheduleNow(scheduleId: string, signal?: AbortSignal): Promise<ScheduleDetailView> {
    const response = await this.requestJson<unknown>('POST', `/v1/schedules/${encodeURIComponent(scheduleId)}/run-now`, {}, signal)
    return unwrapResult<ScheduleDetailView>(response, 'schedule run-now failed')
  }

  async scheduleRuns(scheduleId: string, signal?: AbortSignal): Promise<readonly ScheduleRunView[]> {
    const response = await this.requestJson<unknown>('GET', `/v1/schedules/${encodeURIComponent(scheduleId)}/runs`, undefined, signal)
    return unwrapResult<readonly ScheduleRunView[]>(response, 'schedule runs failed')
  }

  async submitTask(input: SubmitTaskRequest, signal?: AbortSignal): Promise<SubmitTaskResponse> {
    const response = await this.requestJson<unknown>('POST', '/v1/tasks', input, signal)
    return unwrapResult<SubmitTaskResponse>(response, 'task submit failed')
  }

  async tasks(query: {
    readonly topicId?: string
    readonly workspaceId?: string
    readonly teamGroupId?: string
    readonly agentSessionId?: string
    readonly status?: string
    readonly limit?: number
    readonly offset?: number
  } = {}, signal?: AbortSignal): Promise<readonly GatewayTaskSnapshot[]> {
    const params = new URLSearchParams()
    if (query.topicId !== undefined) params.set('topicId', query.topicId)
    if (query.workspaceId !== undefined) params.set('workspaceId', query.workspaceId)
    if (query.teamGroupId !== undefined) params.set('teamGroupId', query.teamGroupId)
    if (query.agentSessionId !== undefined) params.set('agentSessionId', query.agentSessionId)
    if (query.status !== undefined) params.set('status', query.status)
    if (query.limit !== undefined) params.set('limit', String(query.limit))
    if (query.offset !== undefined) params.set('offset', String(query.offset))
    const suffix = params.size === 0 ? '' : `?${params.toString()}`
    const response = await this.requestJson<unknown>('GET', `/v1/tasks${suffix}`, undefined, signal)
    return unwrapResult<readonly GatewayTaskSnapshot[]>(response, 'task list failed')
  }

  async task(taskId: string, signal?: AbortSignal): Promise<TaskDetailView> {
    const response = await this.requestJson<unknown>('GET', `/v1/tasks/${encodeURIComponent(taskId)}`, undefined, signal)
    return unwrapResult<TaskDetailView>(response, 'task detail failed')
  }

  /**
   * Wait up to a bounded window for a Task to reach a terminal status and read
   * the latest assistant reply. Intended for headless channel bridges.
   */
  async waitTask(
    taskId: string,
    options: { readonly timeoutMs?: number } = {},
    signal?: AbortSignal,
  ): Promise<TaskWaitResultView> {
    const params = new URLSearchParams()
    if (options.timeoutMs !== undefined) params.set('timeoutMs', String(options.timeoutMs))
    const suffix = params.size === 0 ? '' : `?${params.toString()}`
    const requestTimeoutMs = Math.max(this.timeoutMs, (options.timeoutMs ?? 30_000) + 5_000)
    const response = await this.requestJson<unknown>(
      'GET',
      `/v1/tasks/${encodeURIComponent(taskId)}/wait${suffix}`,
      undefined,
      signal,
      undefined,
      { timeoutMs: requestTimeoutMs },
    )
    return unwrapResult<TaskWaitResultView>(response, 'task result wait failed')
  }

  async cancelTask(taskId: string, input: CancelTaskRequest = {}, signal?: AbortSignal): Promise<TaskDetailView> {
    const response = await this.requestJson<unknown>('POST', `/v1/tasks/${encodeURIComponent(taskId)}/cancel`, input, signal)
    return unwrapResult<TaskDetailView>(response, 'task cancel failed')
  }

  async retryTask(taskId: string, input: RetryTaskRequest, signal?: AbortSignal): Promise<SubmitTaskResponse> {
    const response = await this.requestJson<unknown>('POST', `/v1/tasks/${encodeURIComponent(taskId)}/retry`, input, signal)
    return unwrapResult<SubmitTaskResponse>(response, 'task retry failed')
  }

  async downloadArtifact(artifactId: string, signal?: AbortSignal): Promise<{
    readonly bytes: Uint8Array
    readonly contentType: string | undefined
    readonly contentDisposition: string | undefined
  }> {
    this.assertOpen()
    const response = await this.openRequest('GET', `/v1/artifacts/${encodeURIComponent(artifactId)}/download`, undefined, signal)
    const chunks: Buffer[] = []
    for await (const chunk of response) chunks.push(Buffer.from(chunk))
    const bytes = Buffer.concat(chunks)
    if (response.statusCode === undefined || response.statusCode < 200 || response.statusCode >= 300) {
      let payload: unknown
      try { payload = JSON.parse(bytes.toString('utf8')) } catch { payload = undefined }
      throw errorFromPayload(payload, 'not_found', `artifact download failed: HTTP ${response.statusCode ?? 'unknown'}`)
    }
    return {
      bytes,
      contentType: typeof response.headers['content-type'] === 'string' ? response.headers['content-type'] : undefined,
      contentDisposition: typeof response.headers['content-disposition'] === 'string' ? response.headers['content-disposition'] : undefined,
    }
  }

  async listGroupBackupConnections(signal?: AbortSignal): Promise<readonly GroupBackupConnectionView[]> {
    const response = await this.requestJson<unknown>('GET', '/v1/group-backup-connections', undefined, signal)
    return unwrapResult<readonly GroupBackupConnectionView[]>(response, 'group backup connections failed')
  }

  async getGroupBackupConnection(groupId: string, signal?: AbortSignal): Promise<GroupBackupConnectionView | undefined> {
    const response = await this.requestJson<unknown>('GET', `/v1/agent-groups/${encodeURIComponent(groupId)}/backup/connection`, undefined, signal)
    return unwrapResult<GroupBackupConnectionView | undefined>(response, 'group backup connection failed')
  }

  async startGroupBackupAuthorization(groupId: string, input: StartGroupBackupAuthorizationRequest = {}): Promise<StartGroupBackupAuthorizationResult> {
    const response = await this.requestJson<unknown>('POST', `/v1/agent-groups/${encodeURIComponent(groupId)}/backup/baidu/authorize/start`, input)
    return unwrapResult<StartGroupBackupAuthorizationResult>(response, 'Baidu authorization start failed')
  }

  async completeGroupBackupAuthorization(groupId: string, input: CompleteGroupBackupAuthorizationRequest): Promise<GroupBackupConnectionView> {
    const response = await this.requestJson<unknown>('POST', `/v1/agent-groups/${encodeURIComponent(groupId)}/backup/baidu/authorize/complete`, input)
    return unwrapResult<GroupBackupConnectionView>(response, 'Baidu authorization completion failed')
  }

  async updateGroupBackupConnection(groupId: string, input: UpdateGroupBackupConnectionRequest): Promise<GroupBackupConnectionView> {
    const response = await this.requestJson<unknown>('PATCH', `/v1/agent-groups/${encodeURIComponent(groupId)}/backup/connection`, input)
    return unwrapResult<GroupBackupConnectionView>(response, 'group backup connection update failed')
  }

  async disconnectGroupBackup(groupId: string): Promise<boolean> {
    const response = await this.requestJson<unknown>('DELETE', `/v1/agent-groups/${encodeURIComponent(groupId)}/backup/connection`, undefined)
    const value = unwrapResult<{ readonly disconnected: boolean }>(response, 'group backup disconnect failed')
    return value.disconnected
  }

  async previewGroupBackup(groupId: string, signal?: AbortSignal): Promise<GroupBackupPreviewView> {
    const response = await this.requestJson<unknown>('POST', `/v1/agent-groups/${encodeURIComponent(groupId)}/backups/preview`, {}, signal)
    return unwrapResult<GroupBackupPreviewView>(response, 'group backup preview failed')
  }

  async startGroupBackup(groupId: string, input: StartGroupBackupRequest, channel: 'pwa' | 'cli' | 'feishu' | 'dingtalk' | 'api' | 'agent' = 'cli'): Promise<GroupBackupJobView> {
    const response = await this.requestJson<unknown>(
      'POST',
      `/v1/agent-groups/${encodeURIComponent(groupId)}/backups`,
      input,
      undefined,
      { 'x-she-backup-channel': channel },
    )
    return unwrapResult<GroupBackupJobView>(response, 'group backup start failed')
  }

  async listGroupBackupJobs(groupId: string, signal?: AbortSignal): Promise<readonly GroupBackupJobView[]> {
    const response = await this.requestJson<unknown>('GET', `/v1/agent-groups/${encodeURIComponent(groupId)}/backups`, undefined, signal)
    return unwrapResult<readonly GroupBackupJobView[]>(response, 'group backup jobs failed')
  }

  async getGroupBackupJob(groupId: string, jobId: string, signal?: AbortSignal): Promise<GroupBackupJobView | undefined> {
    const response = await this.requestJson<unknown>('GET', `/v1/agent-groups/${encodeURIComponent(groupId)}/backups/${encodeURIComponent(jobId)}`, undefined, signal)
    return unwrapResult<GroupBackupJobView | undefined>(response, 'group backup job failed')
  }

  async requestGroupRestore(groupId: string, input: RequestGroupRestoreRequest): Promise<GroupRestoreView> {
    const response = await this.requestJson<unknown>('POST', `/v1/agent-groups/${encodeURIComponent(groupId)}/restores`, input)
    return unwrapResult<GroupRestoreView>(response, 'group restore request failed')
  }

  async approveGroupRestore(
    groupId: string,
    restoreId: string,
    actorAuth?: SheApprovalActorAuth,
  ): Promise<GroupRestoreView> {
    const path = `/v1/agent-groups/${encodeURIComponent(groupId)}/restores/${encodeURIComponent(restoreId)}/approve`
    const response = await this.requestJson<unknown>(
      'POST',
      path,
      {},
      undefined,
      actorAuth === undefined ? undefined : approvalActorHeaders(actorAuth, 'POST', path),
    )
    return unwrapResult<GroupRestoreView>(response, 'group restore approval failed')
  }

  async rejectGroupRestore(
    groupId: string,
    restoreId: string,
    actorAuth?: SheApprovalActorAuth,
  ): Promise<GroupRestoreView> {
    const path = `/v1/agent-groups/${encodeURIComponent(groupId)}/restores/${encodeURIComponent(restoreId)}/reject`
    const response = await this.requestJson<unknown>(
      'POST',
      path,
      {},
      undefined,
      actorAuth === undefined ? undefined : approvalActorHeaders(actorAuth, 'POST', path),
    )
    return unwrapResult<GroupRestoreView>(response, 'group restore rejection failed')
  }

  async listGroupRestores(groupId: string, signal?: AbortSignal): Promise<readonly GroupRestoreView[]> {
    const response = await this.requestJson<unknown>('GET', `/v1/agent-groups/${encodeURIComponent(groupId)}/restores`, undefined, signal)
    return unwrapResult<readonly GroupRestoreView[]>(response, 'group restores failed')
  }

  async getGroupRestore(groupId: string, restoreId: string, signal?: AbortSignal): Promise<GroupRestoreView | undefined> {
    const response = await this.requestJson<unknown>('GET', `/v1/agent-groups/${encodeURIComponent(groupId)}/restores/${encodeURIComponent(restoreId)}`, undefined, signal)
    return unwrapResult<GroupRestoreView | undefined>(response, 'group restore failed')
  }

  async storeIntegrity(signal?: AbortSignal): Promise<StoreIntegrityReportView> {
    const response = await this.requestJson<unknown>('GET', '/v1/admin/store-integrity', undefined, signal)
    return unwrapResult<StoreIntegrityReportView>(response, 'store integrity check failed')
  }

  async inspectEvents(query: { readonly aggregateType?: string; readonly aggregateId?: string; readonly cursor?: string; readonly limit?: number } = {}, signal?: AbortSignal): Promise<EventInspectorPageView> {
    const params = new URLSearchParams()
    if (query.aggregateType !== undefined) params.set('aggregateType', query.aggregateType)
    if (query.aggregateId !== undefined) params.set('aggregateId', query.aggregateId)
    if (query.cursor !== undefined) params.set('cursor', query.cursor)
    if (query.limit !== undefined) params.set('limit', String(query.limit))
    const suffix = params.size === 0 ? '' : `?${params.toString()}`
    const response = await this.requestJson<unknown>('GET', `/v1/admin/events${suffix}`, undefined, signal)
    return unwrapResult<EventInspectorPageView>(response, 'event inspection failed')
  }

  async storeStats(signal?: AbortSignal): Promise<StoreTransactionStatsView> {
    const response = await this.requestJson<unknown>('GET', '/v1/admin/store-stats', undefined, signal)
    return unwrapResult<StoreTransactionStatsView>(response, 'store transaction stats failed')
  }

  async topicMigrationDryRun(signal?: AbortSignal): Promise<TopicMigrationDryRunReportView> {
    const response = await this.requestJson<unknown>('GET', '/v1/admin/topic-migration-dry-run', undefined, signal)
    return unwrapResult<TopicMigrationDryRunReportView>(response, 'topic migration dry-run failed')
  }

  async storeBackup(signal?: AbortSignal): Promise<StoreBackupResultView> {
    const response = await this.requestJson<unknown>('POST', '/v1/admin/store-backup', {}, signal)
    return unwrapResult<StoreBackupResultView>(response, 'store backup failed')
  }

  async communicationMetrics(query: { readonly limit?: number } = {}, signal?: AbortSignal): Promise<CommunicationMetricsView> {
    const params = new URLSearchParams()
    if (query.limit !== undefined) params.set('limit', String(query.limit))
    const suffix = params.size === 0 ? '' : `?${params.toString()}`
    const response = await this.requestJson<unknown>('GET', `/v1/communications/metrics${suffix}`, undefined, signal)
    return unwrapResult<CommunicationMetricsView>(response, 'communication metrics failed')
  }

  async communicationDeliveryStatus(signal?: AbortSignal): Promise<CommunicationDeliveryStatusView> {
    const response = await this.requestJson<unknown>('GET', '/v1/communications/delivery/status', undefined, signal)
    return unwrapResult<CommunicationDeliveryStatusView>(response, 'communication delivery status failed')
  }

  async modelCredentials(signal?: AbortSignal): Promise<readonly ModelCredentialMetadataView[]> {
    const response = await this.requestJson<unknown>('GET', '/v1/admin/model-credentials', undefined, signal)
    return unwrapResult<readonly ModelCredentialMetadataView[]>(response, 'model credential list failed')
  }

  async modelProxyStatus(signal?: AbortSignal): Promise<ModelProxyStatusView> {
    const response = await this.requestJson<unknown>('GET', '/v1/admin/model-proxy/status', undefined, signal)
    return unwrapResult<ModelProxyStatusView>(response, 'model proxy status failed')
  }

  async modelProxyCapabilities(signal?: AbortSignal): Promise<readonly ModelProxyCapabilityView[]> {
    const response = await this.requestJson<unknown>('GET', '/v1/admin/model-proxy/capabilities', undefined, signal)
    return unwrapResult<readonly ModelProxyCapabilityView[]>(response, 'model proxy capability list failed')
  }

  async issueModelProxyCapability(input: IssueModelProxyCapabilityRequest): Promise<IssueModelProxyCapabilityResult> {
    const response = await this.requestJson<unknown>('POST', '/v1/admin/model-proxy/capabilities', input)
    return unwrapResult<IssueModelProxyCapabilityResult>(response, 'model proxy capability issue failed')
  }

  async rotateModelProxyCapability(capabilityId: string): Promise<RotateModelProxyCapabilityResult> {
    const response = await this.requestJson<unknown>('POST', `/v1/admin/model-proxy/capabilities/${encodeURIComponent(capabilityId)}/rotate`, {})
    return unwrapResult<RotateModelProxyCapabilityResult>(response, 'model proxy capability rotate failed')
  }

  async rebindModelProxyCapability(capabilityId: string, input: RebindModelProxyCapabilityRequest): Promise<ModelProxyCapabilityView> {
    const response = await this.requestJson<unknown>('PATCH', `/v1/admin/model-proxy/capabilities/${encodeURIComponent(capabilityId)}`, input)
    return unwrapResult<ModelProxyCapabilityView>(response, 'model proxy capability rebind failed')
  }

  async revokeModelProxyCapability(capabilityId: string): Promise<{ readonly revoked: boolean }> {
    const response = await this.requestJson<unknown>('DELETE', `/v1/admin/model-proxy/capabilities/${encodeURIComponent(capabilityId)}`, undefined)
    return unwrapResult<{ readonly revoked: boolean }>(response, 'model proxy capability revoke failed')
  }

  async shutdown(): Promise<{ readonly shuttingDown: boolean }> {
    const response = await this.requestJson<unknown>('POST', '/v1/admin/shutdown', {})
    return unwrapResult<{ shuttingDown: boolean }>(response, 'shutdown failed')
  }

  async artifacts(taskId: string, signal?: AbortSignal): Promise<readonly ArtifactListItem[]> {
    const response = await this.requestJson<unknown>('GET', `/v1/artifacts?taskId=${encodeURIComponent(taskId)}`, undefined, signal)
    return unwrapResult<readonly ArtifactListItem[]>(response, 'artifact list failed')
  }

  async *events(options: SubscribeOptions = {}): AsyncIterable<GatewayServerEvent> {
    this.assertOpen()
    const query = new URLSearchParams({ protocolVersion: GATEWAY_PROTOCOL_VERSION })
    if (options.cursor !== undefined) query.set('cursor', options.cursor)
    if (options.tail !== undefined) query.set('tail', options.tail)
    if (options.topicId !== undefined && options.topicId.trim() !== '') query.set('topicId', options.topicId)
    if (options.taskId !== undefined && options.taskId.trim() !== '') query.set('taskId', options.taskId)
    if (options.workspaceId !== undefined && options.workspaceId.trim() !== '') query.set('workspaceId', options.workspaceId)
    if (options.teamGroupId !== undefined && options.teamGroupId.trim() !== '') query.set('teamGroupId', options.teamGroupId)
    if (options.agentSessionId !== undefined && options.agentSessionId.trim() !== '') query.set('agentSessionId', options.agentSessionId)
    const response = await this.openRequest(
      'GET',
      `/v1/events?${query.toString()}`,
      undefined,
      options.signal,
      { timeoutMs: false },
    )
    if (response.statusCode !== undefined && response.statusCode >= 400) {
      const chunks: Buffer[] = []
      for await (const chunk of response) chunks.push(Buffer.from(chunk))
      const text = Buffer.concat(chunks).toString('utf8')
      let payload: unknown
      try {
        payload = text === '' ? undefined : JSON.parse(text)
      } catch {
        payload = undefined
      }
      throw errorFromPayload(
        payload,
        'unavailable',
        `SHE control plane returned HTTP ${response.statusCode}`,
      )
    }
    let buffer = ''
    try {
      for await (const chunk of response) {
        buffer += chunk.toString('utf8')
        let newline = buffer.indexOf('\n')
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim()
          buffer = buffer.slice(newline + 1)
          if (line !== '') yield this.parseEvent(line)
          newline = buffer.indexOf('\n')
        }
      }
      const tail = buffer.trim()
      if (tail !== '') yield this.parseEvent(tail)
    } finally {
      response.destroy()
    }
  }

  async close(): Promise<void> {
    this.closed = true
  }

  private parseEvent(line: string): GatewayServerEvent {
    try {
      return JSON.parse(line) as GatewayServerEvent
    } catch {
      throw new SheClientError('internal', 'invalid NDJSON event from SHE control plane')
    }
  }

  private assertOpen(): void {
    if (this.closed) throw new SheClientError('cancelled', 'SHE client is closed')
  }

  private async requestJson<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    body: unknown,
    signal?: AbortSignal,
    extraHeaders?: Readonly<Record<string, string>>,
    options: { readonly timeoutMs?: number } = {},
  ): Promise<T> {
    const response = await this.openRequest(method, path, body, signal, {
      ...(extraHeaders === undefined ? {} : { headers: extraHeaders }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    })
    const chunks: Buffer[] = []
    for await (const chunk of response) chunks.push(Buffer.from(chunk))
    const text = Buffer.concat(chunks).toString('utf8')
    if (response.statusCode === undefined || response.statusCode < 200 || response.statusCode >= 300) {
      let payload: unknown
      try {
        payload = text === '' ? undefined : JSON.parse(text)
      } catch {
        payload = undefined
      }
      throw errorFromPayload(
        payload,
        'unavailable',
        `SHE control plane returned HTTP ${response.statusCode ?? 'unknown'}`,
      )
    }
    if (text === '') throw new SheClientError('internal', 'empty JSON response from SHE control plane')
    try {
      return JSON.parse(text) as T
    } catch {
      throw new SheClientError('internal', 'invalid JSON response from SHE control plane')
    }
  }

  private async openRequest(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    body: unknown,
    signal?: AbortSignal,
    options: { readonly timeoutMs?: number | false; readonly headers?: Readonly<Record<string, string>> } = {},
  ): Promise<IncomingMessage> {
    this.assertOpen()
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8')
    const headers: Record<string, string> = {
      accept: path.startsWith('/v1/events') ? 'application/x-ndjson' : 'application/json',
    }
    if (payload !== undefined) {
      headers['content-type'] = 'application/json'
      headers['content-length'] = String(payload.byteLength)
    }
    if (this.token !== undefined && this.token !== '') headers.authorization = `Bearer ${this.token}`
    if (options.headers !== undefined) Object.assign(headers, options.headers)

    const timeoutMs = options.timeoutMs === false ? undefined : (options.timeoutMs ?? this.timeoutMs)
    const timeout = timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs)
    const requestSignal = signal === undefined
      ? timeout
      : timeout === undefined
        ? signal
        : AbortSignal.any([signal, timeout])

    return await new Promise<IncomingMessage>((resolve, reject) => {
      const req: ClientRequest = httpRequest(
        {
          socketPath: this.socketPath,
          path,
          method,
          headers,
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        },
        response => {
          if (response.statusCode !== undefined && response.statusCode >= 400) {
            // The JSON body is handled by the caller; return the response so it can
            // produce a structured error from the server payload.
            resolve(response)
            return
          }
          resolve(response)
        },
      )
      req.on('error', error => {
        const message = error instanceof Error ? error.message : String(error)
        reject(new SheClientError('transport_error', `cannot reach SHE control plane: ${message}`, {
          retryable: true,
          details: { socketPath: this.socketPath },
        }))
      })
      if (payload !== undefined) req.write(payload)
      req.end()
    })
  }
}

export type { GatewayCommandResult, GatewayInteractionResult, GatewayServerEvent, Result, SheError }
export * from './broker-client.js'
