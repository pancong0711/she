/** Core gateway.v1 API domain: topics, tasks, sessions, agents, schedules, artifacts. */

import type {
  AgentDiagnosticsView,
  AgentInstanceView,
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
  GatewayHealth,
  GatewaySnapshot,
  GatewayTaskSnapshot,
  RetryTaskRequest,
  ScheduleDetailView,
  ScheduleRunView,
  ScheduleView,
  ReplySessionInteractionRequest,
  SessionTranscriptView,
  SubmitTaskRequest,
  SubmitTaskResponse,
  TaskDetailView,
  TopicDetailView,
  TopicSummaryView,
  AddTeamMemberRequest,
  AssignTopicTeamRequest,
  CreateTeamRequest,
  SetActiveAgentRequest,
  TeamLeaderCandidateView,
  TeamView,
  UpdateAgentRegistrationRequest,
  UpdateScheduleRequest,
  UpdateTeamMemberRequest,
  UpdateTopicRequest,
} from '@she/protocol'
import { apiBase, getJson, getResult, mutateResult } from './http.js'

export interface SnapshotResult {
  readonly health: GatewayHealth
  readonly snapshot: GatewaySnapshot
}

export async function loadSchedules(query: { readonly topicId?: string; readonly status?: string; readonly limit?: number; readonly offset?: number } = {}, signal?: AbortSignal): Promise<readonly ScheduleView[]> {
  const params = new URLSearchParams()
  if (query.topicId !== undefined && query.topicId !== '') params.set('topicId', query.topicId)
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

export async function loadTasks(query: { readonly topicId?: string; readonly status?: string; readonly limit?: number; readonly offset?: number } = {}, signal?: AbortSignal): Promise<readonly GatewayTaskSnapshot[]> {
  const params = new URLSearchParams()
  if (query.topicId !== undefined && query.topicId !== '') params.set('topicId', query.topicId)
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

export async function loadAgentSessions(agentId?: string, topicId?: string, conversationKey?: string, signal?: AbortSignal): Promise<readonly AgentSessionView[]> {
  const params = new URLSearchParams()
  if (agentId !== undefined && agentId !== '') params.set('agentId', agentId)
  if (topicId !== undefined && topicId !== '') params.set('topicId', topicId)
  if (conversationKey !== undefined && conversationKey !== '') params.set('conversationKey', conversationKey)
  const suffix = params.size === 0 ? '' : `?${params.toString()}`
  return await getResult<readonly AgentSessionView[]>(`/v1/sessions${suffix}`, signal)
}

export async function submitTaskToTarget(input: SubmitTaskRequest): Promise<SubmitTaskResponse> {
  return await mutateResult<SubmitTaskResponse>('POST', '/v1/tasks', input)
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


export async function loadTeams(signal?: AbortSignal): Promise<readonly TeamView[]> {
  return await getResult<readonly TeamView[]>('/v1/teams', signal)
}

export async function loadTeam(teamId: string, signal?: AbortSignal): Promise<TeamView> {
  return await getResult<TeamView>(`/v1/teams/${encodeURIComponent(teamId)}`, signal)
}

export async function createTeam(input: CreateTeamRequest): Promise<TeamView> {
  return await mutateResult<TeamView>('POST', '/v1/teams', input)
}

export async function addTeamMember(teamId: string, input: AddTeamMemberRequest): Promise<TeamView> {
  return await mutateResult<TeamView>('POST', `/v1/teams/${encodeURIComponent(teamId)}/members`, input)
}

export async function updateTeamMember(teamId: string, agentId: string, input: UpdateTeamMemberRequest): Promise<TeamView> {
  return await mutateResult<TeamView>('PATCH', `/v1/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(agentId)}`, input)
}

export async function removeTeamMember(teamId: string, agentId: string): Promise<TeamView> {
  return await mutateResult<TeamView>('DELETE', `/v1/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(agentId)}`)
}

export async function loadTeamLeaders(teamId: string, signal?: AbortSignal): Promise<readonly TeamLeaderCandidateView[]> {
  return await getResult<readonly TeamLeaderCandidateView[]>(`/v1/teams/${encodeURIComponent(teamId)}/leaders`, signal)
}

export async function assignTopicTeam(topicId: string, input: AssignTopicTeamRequest): Promise<{ readonly topicId: string; readonly teamId: string; readonly activeAgentId?: string }> {
  return await mutateResult('POST', `/v1/topics/${encodeURIComponent(topicId)}/team`, input)
}

export async function setTopicActiveAgent(topicId: string, input: SetActiveAgentRequest): Promise<{ readonly topicId: string; readonly teamId: string; readonly activeAgentId: string }> {
  return await mutateResult('POST', `/v1/topics/${encodeURIComponent(topicId)}/active-agent`, input)
}
