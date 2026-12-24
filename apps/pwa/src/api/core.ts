/** Core gateway.v1 API domain: topics, tasks, sessions, agents, schedules, artifacts. */

import type {
  AddAgentGroupMemberRequest,
  AgentDiagnosticsView,
  AgentModelCatalogView,
  AgentModelRef,
  GroupAgentModelUpdateRequest,
  GroupAgentModelUpdateResultView,
  AgentGroupAuditEventView,
  AgentGroupAuditPageView,
  AgentGroupMemberView,
  AgentGroupView,
  AgentGroupWithMembersView,
  ArchiveAgentGroupRequest,
  CreateAgentGroupRequest,
  CreateTeamAgentRequest,
  TeamAgentCreateResultView,
  AgentInstanceView,
  AgentWorkView,
  AgentRuntimeStatus,
  AgentSessionView,
  ArtifactListItem,
  CancelTaskRequest,
  ClearTopicHistoryResultView,
  ConversationBindingView,
  CreateAgentSessionRequest,
  CreateConversationBindingRequest,
  CreateScheduleRequest,
  CreateTopicRequest,
  CreateWorkspaceRequest,
  CreateTeamFederationLinkRequest,
  CreateTeamLeadGrantRequest,
  TeamLeadGrantView,
  RevokeTeamLeadGrantRequest,
  GatewayHealth,
  GatewaySnapshot,
  GatewayTaskSnapshot,
  RetryTaskRequest,
  RuntimeActivityView,
  ScheduleDetailView,
  ScheduleRunView,
  ScheduleView,
  SendCoordinationRequest,
  SendCoordinationResult,
  SetAgentGroupCoordinatorRequest,
  TeamCoordinatorView,
  ReplySessionInteractionRequest,
  SessionTranscriptView,
  SubmitTaskRequest,
  ClarifyTaskRequest,
  CommunicationDeliveryStatusView,
  CommunicationMessageDetailView,
  CommunicationMessageView,
  CommunicationPageView,
  CommunicationMetricsView,
  DeferredCommunicationStatusView,
  SubmitTaskResponse,
  TaskDetailView,
  TeamFederationLinkView,
  TeamFederationKindView,
  TopicDetailView,
  TopicSummaryView,
  UpdateAgentGroupRequest,
  UpdateAgentRegistrationRequest,
  UpdateScheduleRequest,
  UpdateTeamFederationLinkRequest,
  UpdateTopicRequest,
  WorkspaceView,
} from '@she/protocol'
import { apiBase, getJson, getResult, mutateResult } from './http.js'
export type {
  CommunicationDeliveryStatusView,
  CommunicationMessageDetailView,
  CommunicationMessageView,
  CommunicationPageView,
  CommunicationMetricsView,
  DeferredCommunicationStatusView,
  AgentGroupAuditPageView,
} from '@she/protocol'

export interface SnapshotResult {
  readonly health: GatewayHealth
  readonly snapshot: GatewaySnapshot
}

export async function loadManagedWorkspaces(signal?: AbortSignal): Promise<readonly WorkspaceView[]> {
  return await getResult<readonly WorkspaceView[]>('/v1/workspaces', signal)
}

export async function createManagedWorkspace(input: CreateWorkspaceRequest): Promise<WorkspaceView> {
  return await mutateResult<WorkspaceView>('POST', '/v1/workspaces', input)
}

export async function loadSchedules(query: { readonly topicId?: string; readonly workspaceId?: string; readonly teamGroupId?: string; readonly status?: string; readonly limit?: number; readonly offset?: number } = {}, signal?: AbortSignal): Promise<readonly ScheduleView[]> {
  const params = new URLSearchParams()
  if (query.topicId !== undefined && query.topicId !== '') params.set('topicId', query.topicId)
  if (query.workspaceId !== undefined && query.workspaceId !== '') params.set('workspaceId', query.workspaceId)
  if (query.teamGroupId !== undefined && query.teamGroupId !== '') params.set('teamGroupId', query.teamGroupId)
  if (query.status !== undefined && query.status !== '') params.set('status', query.status)
  if (query.limit !== undefined) params.set('limit', String(query.limit))
  if (query.offset !== undefined) params.set('offset', String(query.offset))
  const suffix = params.size === 0 ? '' : `?${params.toString()}`
  return await getResult<readonly ScheduleView[]>(`/v1/schedules${suffix}`, signal)
}

export async function loadSchedule(scheduleId: string, signal?: AbortSignal): Promise<ScheduleDetailView> {
  return await getResult<ScheduleDetailView>(`/v1/schedules/${encodeURIComponent(scheduleId)}`, signal)
}

export async function createSchedule(input: CreateScheduleRequest): Promise<ScheduleDetailView> {
  return await mutateResult<ScheduleDetailView>('POST', '/v1/schedules', input)
}

export async function updateSchedule(scheduleId: string, input: UpdateScheduleRequest): Promise<ScheduleDetailView> {
  return await mutateResult<ScheduleDetailView>('PATCH', `/v1/schedules/${encodeURIComponent(scheduleId)}`, input)
}

export async function pauseSchedule(scheduleId: string): Promise<ScheduleDetailView> {
  return await mutateResult<ScheduleDetailView>('POST', `/v1/schedules/${encodeURIComponent(scheduleId)}/pause`, {})
}

export async function resumeSchedule(scheduleId: string): Promise<ScheduleDetailView> {
  return await mutateResult<ScheduleDetailView>('POST', `/v1/schedules/${encodeURIComponent(scheduleId)}/resume`, {})
}

export async function runScheduleNow(scheduleId: string): Promise<ScheduleDetailView> {
  return await mutateResult<ScheduleDetailView>('POST', `/v1/schedules/${encodeURIComponent(scheduleId)}/run-now`, {})
}

export async function loadScheduleRuns(scheduleId: string, signal?: AbortSignal): Promise<readonly ScheduleRunView[]> {
  return await getResult<readonly ScheduleRunView[]>(`/v1/schedules/${encodeURIComponent(scheduleId)}/runs`, signal)
}

export async function loadSnapshot(signal?: AbortSignal): Promise<SnapshotResult> {
  const [health, snapshot] = await Promise.all([
    getJson<GatewayHealth>('/v1/health', signal),
    getResult<GatewaySnapshot>('/v1/snapshot', signal),
  ])
  return { health, snapshot }
}

export async function loadGatewayHealth(signal?: AbortSignal): Promise<GatewayHealth> {
  return await getJson<GatewayHealth>('/v1/health', signal)
}

export async function loadTasks(query: {
  readonly topicId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly agentSessionId?: string
  readonly status?: string
  readonly limit?: number
  readonly offset?: number
} = {}, signal?: AbortSignal): Promise<readonly GatewayTaskSnapshot[]> {
  const params = new URLSearchParams()
  if (query.topicId !== undefined && query.topicId !== '') params.set('topicId', query.topicId)
  if (query.workspaceId !== undefined && query.workspaceId !== '') params.set('workspaceId', query.workspaceId)
  if (query.teamGroupId !== undefined && query.teamGroupId !== '') params.set('teamGroupId', query.teamGroupId)
  if (query.agentSessionId !== undefined && query.agentSessionId !== '') params.set('agentSessionId', query.agentSessionId)
  if (query.status !== undefined && query.status !== '') params.set('status', query.status)
  if (query.limit !== undefined) params.set('limit', String(query.limit))
  if (query.offset !== undefined) params.set('offset', String(query.offset))
  const suffix = params.size === 0 ? '' : `?${params.toString()}`
  return await getResult<readonly GatewayTaskSnapshot[]>(`/v1/tasks${suffix}`, signal)
}

export async function loadTaskArtifacts(taskId: string, signal?: AbortSignal): Promise<readonly ArtifactListItem[]> {
  return await getResult<readonly ArtifactListItem[]>(`/v1/artifacts?taskId=${encodeURIComponent(taskId)}`, signal)
}

export function artifactDownloadUrl(artifactId: string): string {
  return `${apiBase()}/v1/artifacts/${encodeURIComponent(artifactId)}/download`
}

export async function loadArtifactText(artifactId: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(artifactDownloadUrl(artifactId), {
    cache: 'no-store',
    ...(signal === undefined ? {} : { signal }),
  })
  if (!response.ok) throw new Error(`artifact download failed: HTTP ${response.status}`)
  return await response.text()
}

export async function loadTopics(signal?: AbortSignal): Promise<readonly TopicSummaryView[]> {
  return await getResult<readonly TopicSummaryView[]>('/v1/topics', signal)
}

export async function loadTopic(topicId: string, signal?: AbortSignal): Promise<TopicDetailView> {
  return await getResult<TopicDetailView>(`/v1/topics/${encodeURIComponent(topicId)}`, signal)
}

export async function createTopic(input: CreateTopicRequest): Promise<TopicDetailView> {
  return await mutateResult<TopicDetailView>('POST', '/v1/topics', input)
}

export async function updateTopic(topicId: string, input: UpdateTopicRequest): Promise<TopicDetailView> {
  return await mutateResult<TopicDetailView>('PATCH', `/v1/topics/${encodeURIComponent(topicId)}`, input)
}

export async function archiveTopic(topicId: string): Promise<TopicDetailView> {
  return await mutateResult<TopicDetailView>('POST', `/v1/topics/${encodeURIComponent(topicId)}/archive`, {})
}

export async function createConversationBinding(
  topicId: string,
  input: CreateConversationBindingRequest,
): Promise<ConversationBindingView> {
  return await mutateResult<ConversationBindingView>('POST', `/v1/topics/${encodeURIComponent(topicId)}/bindings`, input)
}

export async function unbindConversation(bindingId: string): Promise<ConversationBindingView> {
  return await mutateResult<ConversationBindingView>('DELETE', `/v1/bindings/${encodeURIComponent(bindingId)}`)
}

export async function createAgentSession(
  topicId: string,
  input: CreateAgentSessionRequest,
): Promise<AgentSessionView> {
  return await mutateResult<AgentSessionView>('POST', `/v1/topics/${encodeURIComponent(topicId)}/sessions`, input)
}

export async function resumeAgentSession(sessionId: string): Promise<AgentSessionView> {
  return await mutateResult<AgentSessionView>('POST', `/v1/sessions/${encodeURIComponent(sessionId)}/resume`, {})
}

export async function closeAgentSession(sessionId: string): Promise<AgentSessionView> {
  return await mutateResult<AgentSessionView>('POST', `/v1/sessions/${encodeURIComponent(sessionId)}/close`, {})
}

export async function selectAgentSessionModel(sessionId: string, model: import('@she/protocol').AgentModelRef): Promise<AgentSessionView> {
  return await mutateResult<AgentSessionView>('PATCH', `/v1/sessions/${encodeURIComponent(sessionId)}/model`, { model })
}

export async function loadAgentRuntime(signal?: AbortSignal): Promise<AgentRuntimeStatus> {
  return await getResult<AgentRuntimeStatus>('/v1/agents', signal)
}

export async function loadAgentRegistry(signal?: AbortSignal): Promise<readonly AgentInstanceView[]> {
  return await getResult<readonly AgentInstanceView[]>('/v1/agent-registry', signal)
}

export async function updateAgentRegistration(agentId: string, input: UpdateAgentRegistrationRequest): Promise<AgentInstanceView> {
  return await mutateResult<AgentInstanceView>('PATCH', `/v1/agents/${encodeURIComponent(agentId)}`, input)
}

export async function refreshAgentHealth(agentId: string): Promise<AgentInstanceView> {
  return await mutateResult<AgentInstanceView>('POST', `/v1/agents/${encodeURIComponent(agentId)}/health`, {})
}

export async function loadAgentDiagnostics(agentId: string, signal?: AbortSignal): Promise<AgentDiagnosticsView> {
  return await getResult<AgentDiagnosticsView>(`/v1/agents/${encodeURIComponent(agentId)}/diagnostics`, signal)
}

export async function loadAgentModels(agentId: string, signal?: AbortSignal): Promise<AgentModelCatalogView> {
  return await getResult<AgentModelCatalogView>(`/v1/agents/${encodeURIComponent(agentId)}/models`, signal)
}

export async function setAgentModel(agentId: string, model: AgentModelRef | null): Promise<AgentModelCatalogView> {
  return await mutateResult<AgentModelCatalogView>('PATCH', `/v1/agents/${encodeURIComponent(agentId)}/model`, { model })
}

export async function loadGroupAgentModels(groupId: string, signal?: AbortSignal): Promise<readonly AgentModelCatalogView[]> {
  return await getResult<readonly AgentModelCatalogView[]>(`/v1/agent-groups/${encodeURIComponent(groupId)}/agents/models`, signal)
}

export async function setGroupAgentModels(groupId: string, input: GroupAgentModelUpdateRequest): Promise<GroupAgentModelUpdateResultView> {
  return await mutateResult<GroupAgentModelUpdateResultView>('PATCH', `/v1/agent-groups/${encodeURIComponent(groupId)}/agents/model`, input)
}

export async function loadSessionTranscript(sessionId: string, limit = 200, signal?: AbortSignal): Promise<SessionTranscriptView> {
  return await getResult<SessionTranscriptView>(`/v1/sessions/${encodeURIComponent(sessionId)}/messages?limit=${String(limit)}`, signal)
}

export async function clearSessionHistory(sessionId: string): Promise<AgentSessionView> {
  return await mutateResult<AgentSessionView>('DELETE', `/v1/sessions/${encodeURIComponent(sessionId)}/messages`)
}

export async function clearTopicHistory(topicId: string): Promise<ClearTopicHistoryResultView> {
  return await mutateResult<ClearTopicHistoryResultView>('DELETE', `/v1/topics/${encodeURIComponent(topicId)}/messages`)
}

export async function replySessionInteraction(
  sessionId: string,
  interactionId: string,
  input: ReplySessionInteractionRequest,
): Promise<{ readonly replied: true }> {
  return await mutateResult<{ readonly replied: true }>(
    'POST',
    `/v1/sessions/${encodeURIComponent(sessionId)}/interactions/${encodeURIComponent(interactionId)}/reply`,
    input,
  )
}

export interface AgentSessionListQuery {
  readonly agentId?: string
  readonly topicId?: string
  readonly workspaceId?: string
  readonly conversationKey?: string
}

export function loadAgentSessions(query?: AgentSessionListQuery, signal?: AbortSignal): Promise<readonly AgentSessionView[]>
export function loadAgentSessions(agentId?: string, topicId?: string, conversationKey?: string, signal?: AbortSignal): Promise<readonly AgentSessionView[]>
export async function loadAgentSessions(
  queryOrAgentId: AgentSessionListQuery | string = {},
  topicIdOrSignal?: string | AbortSignal,
  conversationKey?: string,
  legacySignal?: AbortSignal,
): Promise<readonly AgentSessionView[]> {
  let query: AgentSessionListQuery
  let signal: AbortSignal | undefined
  if (typeof queryOrAgentId === 'object' && queryOrAgentId !== null) {
    query = queryOrAgentId
    signal = topicIdOrSignal instanceof AbortSignal ? topicIdOrSignal : undefined
  } else {
    query = {
      ...(queryOrAgentId === '' ? {} : { agentId: queryOrAgentId }),
      ...(typeof topicIdOrSignal === 'string' && topicIdOrSignal !== '' ? { topicId: topicIdOrSignal } : {}),
      ...(conversationKey === undefined || conversationKey === '' ? {} : { conversationKey }),
    }
    signal = legacySignal
  }
  const params = new URLSearchParams()
  if (query.agentId !== undefined && query.agentId !== '') params.set('agentId', query.agentId)
  if (query.topicId !== undefined && query.topicId !== '') params.set('topicId', query.topicId)
  if (query.workspaceId !== undefined && query.workspaceId !== '') params.set('workspaceId', query.workspaceId)
  if (query.conversationKey !== undefined && query.conversationKey !== '') params.set('conversationKey', query.conversationKey)
  const suffix = params.size === 0 ? '' : `?${params.toString()}`
  return await getResult<readonly AgentSessionView[]>(`/v1/sessions${suffix}`, signal)
}

export async function submitTaskToTarget(input: SubmitTaskRequest): Promise<SubmitTaskResponse> {
  return await mutateResult<SubmitTaskResponse>('POST', '/v1/tasks', input)
}

export async function loadRuntimeActivity(signal?: AbortSignal): Promise<RuntimeActivityView> {
  return await getResult<RuntimeActivityView>('/v1/runtime/activity', signal)
}

export async function loadTaskDetail(taskId: string, signal?: AbortSignal): Promise<TaskDetailView> {
  return await getResult<TaskDetailView>(`/v1/tasks/${encodeURIComponent(taskId)}`, signal)
}

export async function cancelTaskRequest(taskId: string, input: CancelTaskRequest = {}): Promise<TaskDetailView> {
  return await mutateResult<TaskDetailView>('POST', `/v1/tasks/${encodeURIComponent(taskId)}/cancel`, input)
}

export async function retryTaskRequest(taskId: string, input: RetryTaskRequest): Promise<SubmitTaskResponse> {
  return await mutateResult<SubmitTaskResponse>('POST', `/v1/tasks/${encodeURIComponent(taskId)}/retry`, input)
}

export async function clarifyTaskRequest(taskId: string, input: ClarifyTaskRequest): Promise<TaskDetailView> {
  return await mutateResult<TaskDetailView>('POST', `/v1/tasks/${encodeURIComponent(taskId)}/clarify`, input)
}

export interface CommunicationListQuery {
  readonly recipientAgentId?: string
  readonly recipientGroupId?: string
  readonly taskId?: string
  readonly topicId?: string
  readonly state?: string
  readonly limit?: number
  readonly offset?: number
}

function communicationListParams(query: CommunicationListQuery): URLSearchParams {
  const params = new URLSearchParams()
  if (query.recipientAgentId !== undefined) params.set('recipientAgentId', query.recipientAgentId)
  if (query.recipientGroupId !== undefined) params.set('recipientGroupId', query.recipientGroupId)
  if (query.taskId !== undefined) params.set('taskId', query.taskId)
  if (query.topicId !== undefined) params.set('topicId', query.topicId)
  if (query.state !== undefined) params.set('state', query.state)
  if (query.limit !== undefined) params.set('limit', String(query.limit))
  if (query.offset !== undefined) params.set('offset', String(query.offset))
  return params
}

export async function loadCommunications(query: CommunicationListQuery = {}, signal?: AbortSignal): Promise<readonly CommunicationMessageView[]> {
  const params = communicationListParams(query)
  return await getResult<readonly CommunicationMessageView[]>(`/v1/communications${params.size === 0 ? '' : `?${params.toString()}`}`, signal)
}

/** Offset-paginated Communication Log read with explicit continuation metadata. */
export async function loadCommunicationPage(query: CommunicationListQuery = {}, signal?: AbortSignal): Promise<CommunicationPageView> {
  const params = communicationListParams(query)
  return await getResult<CommunicationPageView>(`/v1/communications/page${params.size === 0 ? '' : `?${params.toString()}`}`, signal)
}

export async function loadCommunication(communicationId: string, signal?: AbortSignal): Promise<CommunicationMessageDetailView> {
  return await getResult<CommunicationMessageDetailView>(`/v1/communications/${encodeURIComponent(communicationId)}`, signal)
}

export async function retryCommunication(communicationId: string): Promise<CommunicationMessageView> {
  return await mutateResult<CommunicationMessageView>('POST', `/v1/communications/${encodeURIComponent(communicationId)}/requeue`, {})
}

export async function sendCoordination(input: SendCoordinationRequest): Promise<SendCoordinationResult> {
  return await mutateResult<SendCoordinationResult>('POST', '/v1/coordinations', input)
}

export async function loadAgentWork(agentId: string, signal?: AbortSignal): Promise<AgentWorkView> {
  return await getResult<AgentWorkView>(`/v1/agents/${encodeURIComponent(agentId)}/work`, signal)
}

export async function loadAgentTasks(agentId: string, limit = 200, signal?: AbortSignal): Promise<readonly GatewayTaskSnapshot[]> {
  return await getResult<readonly GatewayTaskSnapshot[]>(`/v1/agents/${encodeURIComponent(agentId)}/tasks?limit=${String(limit)}`, signal)
}

export async function loadAgentGroups(signal?: AbortSignal): Promise<readonly AgentGroupView[]> {
  return await getResult<readonly AgentGroupView[]>('/v1/agent-groups', signal)
}

/** Groups and their members in one aggregate read (avoids per-group member N+1). */
export async function loadAgentGroupMemberships(signal?: AbortSignal): Promise<readonly AgentGroupWithMembersView[]> {
  return await getResult<readonly AgentGroupWithMembersView[]>('/v1/agent-groups/memberships', signal)
}

export async function createAgentGroup(input: CreateAgentGroupRequest): Promise<AgentGroupView> {
  return await mutateResult<AgentGroupView>('POST', '/v1/agent-groups', input)
}

export async function updateAgentGroup(groupId: string, input: UpdateAgentGroupRequest): Promise<AgentGroupView> {
  return await mutateResult<AgentGroupView>('PATCH', `/v1/agent-groups/${encodeURIComponent(groupId)}`, input)
}

export async function archiveAgentGroup(groupId: string, input: ArchiveAgentGroupRequest = {}): Promise<AgentGroupView> {
  return await mutateResult<AgentGroupView>('POST', `/v1/agent-groups/${encodeURIComponent(groupId)}/archive`, input)
}

export async function restoreAgentGroup(groupId: string): Promise<AgentGroupView> {
  return await mutateResult<AgentGroupView>('POST', `/v1/agent-groups/${encodeURIComponent(groupId)}/restore`, {})
}

export async function loadAgentGroupAudit(groupId: string, limit = 100, signal?: AbortSignal): Promise<readonly AgentGroupAuditEventView[]> {
  return await getResult<readonly AgentGroupAuditEventView[]>(`/v1/agent-groups/${encodeURIComponent(groupId)}/audit?limit=${String(limit)}`, signal)
}

/** Keyset-paginated AgentGroup audit history, newest first. */
export async function loadAgentGroupAuditPage(groupId: string, query: {
  readonly limit?: number
  readonly cursor?: string | null
} = {}, signal?: AbortSignal): Promise<AgentGroupAuditPageView> {
  const params = new URLSearchParams()
  if (query.limit !== undefined) params.set('limit', String(query.limit))
  if (query.cursor !== undefined && query.cursor !== null && query.cursor !== '') params.set('cursor', query.cursor)
  return await getResult<AgentGroupAuditPageView>(
    `/v1/agent-groups/${encodeURIComponent(groupId)}/audit/page${params.size === 0 ? '' : `?${params.toString()}`}`,
    signal,
  )
}

export async function loadAgentGroupMembers(groupId: string, signal?: AbortSignal): Promise<readonly AgentGroupMemberView[]> {
  return await getResult<readonly AgentGroupMemberView[]>(`/v1/agent-groups/${encodeURIComponent(groupId)}/members`, signal)
}

export async function addAgentGroupMember(groupId: string, input: AddAgentGroupMemberRequest): Promise<AgentGroupMemberView> {
  return await mutateResult<AgentGroupMemberView>('POST', `/v1/agent-groups/${encodeURIComponent(groupId)}/members`, input)
}

export async function createTeamAgent(groupId: string, input: CreateTeamAgentRequest): Promise<TeamAgentCreateResultView> {
  return await mutateResult<TeamAgentCreateResultView>(
    'POST',
    `/v1/agent-groups/${encodeURIComponent(groupId)}/agents`,
    input,
  )
}

export async function removeAgentGroupMember(groupId: string, agentId: string): Promise<{ readonly removed: true }> {
  return await mutateResult<{ readonly removed: true }>('DELETE', `/v1/agent-groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(agentId)}`)
}

export async function setAgentGroupCoordinator(groupId: string, input: SetAgentGroupCoordinatorRequest): Promise<TeamCoordinatorView> {
  return await mutateResult<TeamCoordinatorView>('PUT', `/v1/agent-groups/${encodeURIComponent(groupId)}/coordinator`, input)
}

export async function clearAgentGroupCoordinator(groupId: string): Promise<TeamCoordinatorView> {
  return await mutateResult<TeamCoordinatorView>('DELETE', `/v1/agent-groups/${encodeURIComponent(groupId)}/coordinator`)
}


export async function loadTeamFederationLinks(
  query: { readonly sourceGroupId?: string; readonly targetGroupId?: string } = {},
  signal?: AbortSignal,
): Promise<readonly TeamFederationLinkView[]> {
  const params = new URLSearchParams()
  if (query.sourceGroupId !== undefined) params.set('sourceGroupId', query.sourceGroupId)
  if (query.targetGroupId !== undefined) params.set('targetGroupId', query.targetGroupId)
  return await getResult<readonly TeamFederationLinkView[]>(`/v1/team-federation-links${params.size === 0 ? '' : `?${params.toString()}`}`, signal)
}

export async function loadTeamLeadGrants(
  query: { readonly teamGroupId?: string; readonly rootTaskId?: string } = {},
  signal?: AbortSignal,
): Promise<readonly TeamLeadGrantView[]> {
  const params = new URLSearchParams()
  if (query.teamGroupId !== undefined) params.set('teamGroupId', query.teamGroupId)
  if (query.rootTaskId !== undefined) params.set('rootTaskId', query.rootTaskId)
  return await getResult<readonly TeamLeadGrantView[]>(`/v1/team-lead-grants${params.size === 0 ? '' : `?${params.toString()}`}`, signal)
}

export async function createTeamLeadGrant(input: CreateTeamLeadGrantRequest): Promise<TeamLeadGrantView> {
  return await mutateResult<TeamLeadGrantView>('POST', '/v1/team-lead-grants', input)
}

export async function revokeTeamLeadGrant(grantId: string, input: RevokeTeamLeadGrantRequest = {}): Promise<TeamLeadGrantView> {
  return await mutateResult<TeamLeadGrantView>('POST', `/v1/team-lead-grants/${encodeURIComponent(grantId)}/revoke`, input)
}

export async function createTeamFederationLink(input: CreateTeamFederationLinkRequest): Promise<TeamFederationLinkView> {
  return await mutateResult<TeamFederationLinkView>('POST', '/v1/team-federation-links', input)
}

export async function updateTeamFederationLink(linkId: string, input: UpdateTeamFederationLinkRequest): Promise<TeamFederationLinkView> {
  return await mutateResult<TeamFederationLinkView>('PATCH', `/v1/team-federation-links/${encodeURIComponent(linkId)}`, input)
}

export async function revokeTeamFederationLink(linkId: string): Promise<TeamFederationLinkView> {
  return await mutateResult<TeamFederationLinkView>('POST', `/v1/team-federation-links/${encodeURIComponent(linkId)}/revoke`, {})
}

export async function sendFederatedCoordination(input: {
  readonly requestId: string
  readonly senderAgentId: string
  readonly senderSessionId?: string
  readonly sourceGroupId: string
  readonly targetGroupId: string
  readonly kind: TeamFederationKindView
  readonly text: string
  readonly priority?: 'normal' | 'high' | 'urgent'
  readonly replyToMessageId?: string
}): Promise<{ readonly message: import('@she/protocol').CommunicationMessageView }> {
  return await mutateResult('POST', '/v1/team-federation/messages', input)
}


export async function loadDeferredCommunicationStatus(signal?: AbortSignal): Promise<DeferredCommunicationStatusView> {
  return await getResult<DeferredCommunicationStatusView>('/v1/communications/deferred/status', signal)
}

export async function loadCommunicationDeliveryStatus(signal?: AbortSignal): Promise<CommunicationDeliveryStatusView> {
  return await getResult<CommunicationDeliveryStatusView>('/v1/communications/delivery/status', signal)
}

export async function loadCommunicationMetrics(limit = 5, signal?: AbortSignal): Promise<CommunicationMetricsView> {
  return await getResult<CommunicationMetricsView>(`/v1/communications/metrics?limit=${String(Math.max(1, Math.min(50, Math.trunc(limit))))}`, signal)
}
