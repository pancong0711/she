/** Read/write topic-centric management contracts for PWA, CLI and AI clients. */

import type { AgentModelRef } from './agent.js'
import type { ArtifactListItem, GatewayTaskSnapshot } from './gateway.js'

export type TopicStatusView = 'active' | 'paused' | 'archived'
export type TopicConcurrencyPolicyView = 'serial' | 'per-agent' | 'per-session' | 'parallel'
export type AgentSessionStateView = 'starting' | 'ready' | 'busy' | 'idle' | 'failed' | 'closed'

export interface TopicSummaryView {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly status: TopicStatusView
  readonly workspaceKey: string
  readonly teamId?: string
  readonly defaultAgentId?: string
  readonly concurrencyPolicy: TopicConcurrencyPolicyView
  readonly tags?: readonly string[]
  readonly counts: {
    readonly agents: number
    readonly sessions: number
    readonly tasks: number
    readonly runningTasks: number
  }
  readonly createdAt: number
  readonly updatedAt: number
  readonly lastActiveAt: number
}

export interface ConversationBindingView {
  readonly id: string
  readonly topicId: string
  readonly conversationKey: string
  readonly channel: string
  readonly externalChatId?: string
  readonly externalThreadId?: string
  readonly displayName?: string
  readonly active: boolean
  readonly createdAt: number
  readonly lastSeenAt: number
}

export interface AgentSessionView {
  readonly id: string
  readonly topicId: string
  readonly agentId: string
  readonly adapterId: string
  readonly sandboxName?: string
  readonly workspaceKey: string
  readonly externalSessionId?: string
  readonly state: AgentSessionStateView
  readonly lastTaskId?: string
  readonly lastActivityAt?: number
  readonly createdAt: number
  readonly updatedAt: number
  /** Chat transcript projection hides messages at or before this epoch ms. */
  readonly historyClearedAt?: number
  readonly metadata?: Readonly<Record<string, string>>
}

export interface SessionInteractionView {
  readonly interactionId: string
  readonly title: string
  readonly body?: string
  readonly fields: readonly import('./agent.js').AgentInteractionField[]
  readonly resolved?: boolean
}

export interface SessionMessageView {
  readonly id: string
  readonly sessionId: string
  readonly topicId: string
  readonly taskId?: string
  readonly role: 'user' | 'assistant' | 'tool' | 'system' | 'interaction'
  readonly text: string
  readonly at: number
  readonly status?: 'running' | 'completed' | 'failed' | 'interrupted'
  readonly interaction?: SessionInteractionView
}

export interface SessionTranscriptView {
  readonly session: AgentSessionView
  readonly messages: readonly SessionMessageView[]
  readonly tasks: readonly GatewayTaskSnapshot[]
}

export interface ReplySessionInteractionRequest {
  readonly answer: import('./agent.js').AgentInteractionAnswer
}

export interface ClearTopicHistoryResultView {
  readonly topicId: string
  readonly clearedAt: number
  readonly sessions: readonly AgentSessionView[]
}

export interface TopicAgentSessionPreferenceView {
  readonly topicId: string
  readonly agentId: string
  readonly sessionId: string
  readonly updatedAt: number
}

export interface TopicDetailView extends TopicSummaryView {
  readonly bindings: readonly ConversationBindingView[]
  readonly sessions: readonly AgentSessionView[]
  readonly tasks: readonly GatewayTaskSnapshot[]
  /** Preferred continuation session per Agent. Historical tasks remain unchanged. */
  readonly preferredSessions?: readonly TopicAgentSessionPreferenceView[]
}

/** Create an independent project topic. Omit conversationKey for PWA/CLI-only topics. */
export interface CreateTopicRequest {
  readonly title: string
  readonly workspaceKey: string
  readonly description?: string
  readonly teamId?: string
  readonly defaultAgentId?: string
  readonly concurrencyPolicy?: TopicConcurrencyPolicyView
  readonly tags?: readonly string[]
  /** Optional legacy-compatible external conversation entry. */
  readonly conversationKey?: string
}

/** Patch project metadata. `null` clears optional values. */
export interface UpdateTopicRequest {
  readonly title?: string
  readonly description?: string | null
  readonly workspaceKey?: string
  readonly defaultAgentId?: string | null
  readonly concurrencyPolicy?: TopicConcurrencyPolicyView
  readonly tags?: readonly string[] | null
  readonly status?: TopicStatusView
}

export interface CreateConversationBindingRequest {
  readonly conversationKey: string
  readonly channel?: string
  readonly externalChatId?: string
  readonly externalThreadId?: string
  readonly displayName?: string
}

export interface CreateAgentSessionRequest {
  readonly agentId: string
  readonly adapterId?: string
  readonly sandboxName?: string
  readonly workspaceKey?: string
  readonly externalSessionId?: string
  readonly state?: AgentSessionStateView
  readonly metadata?: Readonly<Record<string, string>>
}

export type AgentRuntimeHealthView = 'unknown' | 'healthy' | 'degraded' | 'unhealthy'

/**
 * Security/runtime class for an agent instance.
 *
 * - `managed`: SHE owns the model credential boundary (for example model-proxy).
 * - `custom`: the agent has its own login/runtime semantics and needs explicit trust.
 * - `remote`: execution is delegated to a remote managed agent service.
 */
export type AgentRuntimeClass = 'managed' | 'custom' | 'remote'

/** Where the credential material is trusted to live. */
export type AgentAuthMode =
  | 'host-model-proxy'
  | 'host-token-broker'
  | 'sandbox-native-account'
  | 'remote-managed'
  | 'none'

/** The strongest credential exposure implied by the runtime. */
export type AgentCredentialBoundary =
  | 'host-only'
  | 'short-lived-token-in-sandbox'
  | 'long-lived-secret-in-sandbox'
  | 'none'

/** Non-secret classification metadata surfaced by the control plane and PWA. */
export interface AgentRuntimeClassification {
  readonly runtimeClass: AgentRuntimeClass
  readonly authMode: AgentAuthMode
  readonly credentialBoundary: AgentCredentialBoundary
  /** True when the agent expects a human/account login rather than a plain provider key. */
  readonly requiresUserLogin: boolean
  /** Optional short human-readable warning shown before routing work to the agent. */
  readonly detail?: string
}

export interface TeamMemberCapabilitiesView {
  readonly canExecute: boolean
  readonly canDelegate: boolean
  readonly canReadTeamResults: boolean
  readonly canCancelOwnChildren: boolean
}

export interface TeamMemberModelPolicyView {
  readonly defaultModel?: AgentModelRef
  readonly allowedModels?: readonly AgentModelRef[]
  readonly maxCreditsPerTask?: number
}

export interface TeamMemberView {
  readonly teamId: string
  readonly agentId: string
  readonly capabilities: TeamMemberCapabilitiesView
  readonly allowedDelegateTargets: readonly string[]
  readonly modelPolicy?: TeamMemberModelPolicyView
  readonly createdAt: number
  readonly updatedAt: number
}

export interface TeamView {
  readonly id: string
  readonly name: string
  readonly members: readonly TeamMemberView[]
  readonly createdAt: number
  readonly updatedAt: number
}

export interface TeamLeaderCandidateView extends TeamMemberView {
  readonly agent: AgentInstanceView
}

export interface CreateTeamRequest {
  readonly name: string
}

export interface AddTeamMemberRequest {
  readonly agentId: string
  readonly canExecute?: boolean
  readonly canDelegate?: boolean
  readonly canReadTeamResults?: boolean
  readonly canCancelOwnChildren?: boolean
  readonly allowedDelegateTargets?: readonly string[]
  readonly modelPolicy?: TeamMemberModelPolicyView
}

export interface UpdateTeamMemberRequest {
  readonly canExecute?: boolean
  readonly canDelegate?: boolean
  readonly canReadTeamResults?: boolean
  readonly canCancelOwnChildren?: boolean
  readonly allowedDelegateTargets?: readonly string[]
  readonly modelPolicy?: TeamMemberModelPolicyView | null
}

export interface AssignTopicTeamRequest {
  readonly teamId: string
  readonly activeAgentId?: string
}

export interface SetActiveAgentRequest {
  readonly agentId: string
}

export interface TopicActiveAgentView {
  readonly topicId: string
  readonly teamId: string
  readonly activeAgentId: string
}

/** One routable agent instance. `kind` is the adapter type; `id` is the stable instance. */
export interface AgentInstanceView {
  readonly id: string
  readonly displayName: string
  readonly kind: string
  readonly adapterId: string
  readonly runtime: 'host' | 'sandbox'
  readonly endpoint?: string
  readonly sandboxName?: string
  readonly workspaceKey?: string
  readonly health: AgentRuntimeHealthView
  /** Effective routing state. False can mean user-disabled or unhealthy. */
  readonly enabled: boolean
  /** True only when the user explicitly disabled this Agent registration. */
  readonly disabledByUser?: boolean
  readonly version?: string
  readonly detail?: string
  readonly capabilities: readonly string[]
  readonly lastCheckedAt?: number
  /** Per-agent model selected in SHE; sandbox sessions use this for new sessions. */
  readonly model?: import('./agent.js').AgentModelRef
  /** Security/runtime classification. Optional for compatibility with older callers. */
  readonly classification?: AgentRuntimeClassification
}

/** Submit a task to an explicit agent/session target. */
export interface SubmitTaskRequest {
  readonly request: string
  readonly topicId?: string
  readonly conversationKey?: string
  readonly workspaceKey?: string
  readonly title?: string
  readonly agentId?: string
  readonly agentSessionId?: string
  readonly sessionMode?: 'new' | 'reuse' | 'resume'
  readonly sandboxName?: string
  readonly idempotencyKey?: string
  /** Set by the scheduler so the generated task remains traceable to its schedule. */
  readonly scheduleId?: string
}

export interface UpdateAgentRegistrationRequest {
  readonly enabled?: boolean
  /** `null` clears the user display-name override. */
  readonly displayName?: string | null
  /** `null` clears the per-agent model override. */
  readonly model?: import('./agent.js').AgentModelRef | null
}

export interface SubmitTaskResponse {
  readonly task: GatewayTaskSnapshot
  readonly topicId: string
  readonly agentSessionId?: string
  readonly sessionMode: 'new' | 'reuse' | 'resume'
  readonly deduplicated: boolean
}


export interface TaskTimelineEventView {
  readonly eventId: string
  readonly sequence: number
  readonly cursor: string
  readonly type: string
  readonly occurredAt: number
  readonly payload: unknown
}

export interface TaskLeaseView {
  readonly id: string
  readonly ownerId: string
  readonly acquiredAt: number
  readonly heartbeatAt: number
  readonly expiresAt: number
  readonly ttlMs: number
}

export interface TaskDetailView {
  readonly task: GatewayTaskSnapshot
  readonly topic: {
    readonly id: string
    readonly title: string
    readonly status: TopicStatusView
    readonly workspaceKey: string
    readonly concurrencyPolicy: TopicConcurrencyPolicyView
  } | null
  readonly session: AgentSessionView | null
  readonly lease: TaskLeaseView | null
  readonly artifacts: readonly ArtifactListItem[]
  readonly events: readonly TaskTimelineEventView[]
}

export interface CancelTaskRequest {
  readonly reason?: string
}

export interface RetryTaskRequest {
  /** Required when the original raw prompt is no longer retained. */
  readonly request?: string
  readonly agentId?: string
  readonly agentSessionId?: string
  readonly sessionMode?: 'new' | 'reuse' | 'resume'
  readonly title?: string
}


export interface AgentModelOptionView {
  readonly providerId: string
  readonly modelId: string
  readonly name?: string
  readonly variants: readonly string[]
}

export interface AgentDiagnosticCheckView {
  readonly id: string
  readonly status: 'ok' | 'warn' | 'fail'
  readonly label: string
  readonly detail?: string
}

export interface AgentDiagnosticsView {
  readonly agent: AgentInstanceView
  readonly credentialAvailable: boolean
  readonly info?: Readonly<Record<string, unknown>>
  readonly models: readonly AgentModelOptionView[]
  readonly checks: readonly AgentDiagnosticCheckView[]
  readonly checkedAt: number
}


export type ScheduleStatusView = 'active' | 'paused' | 'completed'
export type ScheduleMissedRunPolicyView = 'skip' | 'run_once'
export type ScheduleRunStatusView = 'claimed' | 'dispatched' | 'failed' | 'skipped'

export interface ScheduleOnceTriggerView {
  readonly type: 'once'
  readonly at: number
}

export interface ScheduleIntervalTriggerView {
  readonly type: 'interval'
  readonly everyMs: number
  readonly startAt?: number
}

export interface ScheduleCronTriggerView {
  readonly type: 'cron'
  readonly expression: string
  readonly timezone: string
}

export type ScheduleTriggerView = ScheduleOnceTriggerView | ScheduleIntervalTriggerView | ScheduleCronTriggerView

export interface ScheduleView {
  readonly id: string
  readonly topicId: string
  readonly topicTitle?: string
  readonly title: string
  readonly request: string
  readonly status: ScheduleStatusView
  readonly trigger: ScheduleTriggerView
  readonly missedRunPolicy: ScheduleMissedRunPolicyView
  readonly agentId?: string
  readonly agentSessionId?: string
  readonly sessionMode: 'new' | 'reuse' | 'resume'
  readonly priority: 'interactive' | 'background' | 'batch'
  readonly risk: 'read-only' | 'workspace-write' | 'network'
  readonly nextRunAt: number | null
  readonly lastRunAt: number | null
  readonly lastTaskId: string | null
  readonly lastTaskStatus?: string
  readonly lastError: string | null
  readonly createdAt: number
  readonly updatedAt: number
  readonly completedAt: number | null
}

export interface ScheduleRunView {
  readonly id: string
  readonly scheduleId: string
  readonly scheduledFor: number
  readonly cause: 'scheduled' | 'manual'
  readonly status: ScheduleRunStatusView
  readonly taskId: string | null
  readonly taskStatus?: string
  readonly error: string | null
  readonly createdAt: number
  readonly updatedAt: number
}

export interface ScheduleDetailView {
  readonly schedule: ScheduleView
  readonly runs: readonly ScheduleRunView[]
}

export interface CreateScheduleRequest {
  readonly topicId: string
  readonly title: string
  readonly request: string
  readonly trigger: ScheduleTriggerView
  readonly missedRunPolicy?: ScheduleMissedRunPolicyView
  readonly agentId?: string
  readonly agentSessionId?: string
  readonly sessionMode?: 'new' | 'reuse' | 'resume'
  readonly priority?: 'interactive' | 'background' | 'batch'
  readonly risk?: 'read-only' | 'workspace-write' | 'network'
}

/** Patch fields; `null` clears optional target fields. */
export interface UpdateScheduleRequest {
  readonly title?: string
  readonly request?: string
  readonly trigger?: ScheduleTriggerView
  readonly missedRunPolicy?: ScheduleMissedRunPolicyView
  readonly agentId?: string | null
  readonly agentSessionId?: string | null
  readonly sessionMode?: 'new' | 'reuse' | 'resume'
  readonly priority?: 'interactive' | 'background' | 'batch'
  readonly risk?: 'read-only' | 'workspace-write' | 'network'
}


export interface ModelCredentialMetadataView {
  readonly id: string
  readonly provider: string
  readonly label?: string
  readonly backend: 'file'
  readonly createdAt: number
  readonly updatedAt: number
}

export interface ModelProxyCapabilityView {
  readonly id: string
  readonly sandboxName: string
  readonly provider: string
  readonly credentialId: string
  readonly upstreamBaseUrl: string
  readonly allowedPathPrefixes: readonly string[]
  readonly allowedModels?: readonly string[]
  /** Non-secret headers injected into upstream provider requests. */
  readonly upstreamHeaders?: Readonly<Record<string, string>>
  readonly maxRequests?: number
  readonly maxRequestBytes?: number
  readonly maxTotalTokens?: number
  readonly maxEstimatedCostUsd?: number
  readonly createdAt: number
  readonly expiresAt: number
  /** Number of requests reserved against this capability. */
  readonly requestCount: number
  readonly lastUsedAt?: number
  readonly promptTokens: number
  readonly completionTokens: number
  readonly totalTokens: number
  readonly lastUsageAt?: number
  /** Estimated provider cost in USD; zero when no price table match is available. */
  readonly estimatedCostUsd: number
  readonly lastCostUsd?: number
}

export interface IssueModelProxyCapabilityRequest {
  readonly sandboxName: string
  readonly provider: string
  readonly credentialId: string
  readonly upstreamBaseUrl: string
  readonly ttlMs?: number
  readonly allowedPathPrefixes?: readonly string[]
  readonly allowedModels?: readonly string[]
  readonly upstreamHeaders?: Readonly<Record<string, string>>
  readonly maxRequests?: number
  readonly maxRequestBytes?: number
  readonly maxTotalTokens?: number
  readonly maxEstimatedCostUsd?: number
}

/** Rebind an existing capability to a different host credential while preserving id, usage and token. */
export interface RebindModelProxyCapabilityRequest {
  readonly provider: string
  readonly credentialId: string
  readonly upstreamBaseUrl: string
  readonly allowedModels?: readonly string[]
  readonly upstreamHeaders?: Readonly<Record<string, string>>
  readonly maxRequests?: number
  readonly maxRequestBytes?: number
  readonly maxTotalTokens?: number
  readonly maxEstimatedCostUsd?: number
}

export interface IssueModelProxyCapabilityResult {
  readonly capability: ModelProxyCapabilityView
  /** Returned once to the local caller; only its SHA-256 hash is persisted. */
  readonly token: string
}

export type RotateModelProxyCapabilityResult = IssueModelProxyCapabilityResult

export interface ModelProxyStatusView {
  readonly enabled: boolean
  readonly state: 'disabled' | 'starting' | 'running' | 'error'
  /** Private Unix socket or loopback endpoint used by the host-side proxy. */
  readonly endpoint?: string
  readonly activeCapabilities: number
  readonly capabilitiesPath?: string
  readonly auditPath?: string
  readonly priceTablePath?: string
  readonly priceTableEntries?: number
  readonly priceTableError?: string
  readonly lastError?: string
  readonly updatedAt: number
}

export interface StoreIntegrityIssueView {
  readonly check: string
  readonly count: number
  readonly detail: string
}

export interface StoreIntegrityReportView {
  readonly ok: boolean
  readonly checkedAt: number
  readonly issues: readonly StoreIntegrityIssueView[]
}


export interface StoreTransactionStatsView {
  readonly total: number
  readonly committed: number
  readonly rolledBack: number
  readonly slow: number
  readonly maxDurationMs: number
  readonly lastSlowAt?: number
}


export interface StoreBackupResultView {
  readonly path: string
  readonly bytes: number
  readonly createdAt: number
}


export interface EventInspectorItemView {
  readonly eventId: string
  readonly cursor: string
  readonly sequence: number
  readonly aggregateType: string
  readonly aggregateId: string
  readonly type: string
  readonly occurredAt: number
  readonly payload: unknown
}

export interface EventInspectorPageView {
  readonly events: readonly EventInspectorItemView[]
  readonly nextCursor: string | null
  readonly hasMore: boolean
}
