/** Read/write topic-centric management contracts for PWA, CLI and AI clients. */

import type { ApprovalView } from './approval.js'
import type { AttachmentRef } from './common.js'
import type { ArtifactListItem, GatewayTaskSnapshot } from './gateway.js'
import type { ModelProxyApiProtocol, ModelProxyAuthMode, SandboxSpec, SandboxView } from './sandbox.js'

export type TopicStatusView = 'active' | 'paused' | 'archived'
export type AgentSessionStateView = 'starting' | 'ready' | 'busy' | 'idle' | 'failed' | 'closed'

/** Active host-side turn metadata exposed by `/v1/runtime/activity` and `/status`. */
export interface RuntimeTurnView {
  readonly turnId: string
  readonly agentId: string
  readonly sessionId?: string
  readonly taskId?: string
  readonly source: 'task' | 'mailbox' | 'other'
  readonly startedAt: number
  readonly lastEventAt: number
  readonly holdingAgentSlot?: boolean
  readonly forcedRelease?: boolean
}

/** Active durable wait metadata (reply/approval/resource/job). */
export interface RuntimeWaitView {
  readonly waitId: string
  readonly taskId: string
  readonly agentId: string
  readonly agentSessionId?: string
  readonly kind: 'reply' | 'approval' | 'resource' | 'job'
  readonly status: 'active' | 'resolved' | 'expired' | 'cancelled'
  readonly deadlineAt?: number
  readonly sessionOccupied: boolean
  readonly reason?: string
}

/** Cumulative host-side runtime recovery/cancellation counters. */
export interface RuntimeMetricsView {
  readonly schema: 1
  readonly generatedAt: number
  /** Current per-AgentSession locks held by active turns. */
  readonly activeSessionLocks: number
  /** Current Agent execution slots held by active turns. */
  readonly activeAgentSlots: number
  readonly cancellationRequests: number
  /** Tasks newly transitioned to cancelled (cascades counted per task). */
  readonly cancellationPersisted: number
  /** Cancel requests that found nothing left to cancel. */
  readonly cancellationIdempotent: number
  readonly cancellationFailed: number
  /** Ratio 0..1 for lifecycle cancel calls that returned without error; null before any call. */
  readonly cancellationSuccessRate: number | null
  /** Cancel grace periods that expired and required host-side fencing. */
  readonly cancellationGraceExpired: number
  readonly forcedTurnReleases: number
  readonly waitTimeouts: number
  readonly orphanLeaseRecoveries: number
  readonly expiredLeaseRecoveries: number
  /** In-flight turns fenced because the runtime sidecar/child changed. */
  readonly runtimeRestarts: number
  /** Sessions that later completed a turn after a runtime restart. */
  readonly runtimeRestartRecoveries: number
  readonly recoveringSessions: number
}

export interface RuntimeActivityView {
  readonly schema: 1
  readonly generatedAt: number
  readonly activeTurns: readonly RuntimeTurnView[]
  readonly activeWaits: readonly RuntimeWaitView[]
  readonly mailboxActiveSessionIds: readonly string[]
  readonly metrics?: RuntimeMetricsView
}

export interface TopicSummaryView {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly status: TopicStatusView
  readonly defaultAgentId?: string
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

/** SHE-owned routing decision for one external conversation. */
export interface ConversationRouteView {
  readonly connectorId?: string
  readonly conversationKey: string
  readonly topicId?: string
  readonly workspaceId?: string
  readonly activeAgentId: string
  readonly activeAgentSessionId?: string
  readonly selectedBy: {
    readonly kind: 'user' | 'system' | 'policy'
    readonly id?: string
  }
  readonly updatedAt: number
}

/** Explicit user/system route change for one external conversation. */
export interface PutConversationRouteRequest {
  /**
   * Omit to preserve the existing Topic label; send `null` to explicitly clear
   * it. Topic is only an optional label and never changes Workspace scope.
   */
  readonly topicId?: string | null
  readonly workspaceId?: string
  readonly agentId: string
  /** When omitted or null, the route points at the Agent without a session. */
  readonly agentSessionId?: string | null
  readonly selectedBy?: {
    readonly kind: 'user' | 'system' | 'policy'
    readonly id?: string
  }
}

export interface AgentSessionView {
  readonly id: string
  readonly topicId?: string
  /** Hard project/file scope; absent on legacy rows before backfill. */
  readonly workspaceId?: string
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
  /** Fixed Agent composition preset selected when this session was created. */
  readonly agentPreset?: string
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
  readonly topicId?: string
  readonly taskId?: string
  readonly role: 'user' | 'assistant' | 'tool' | 'system' | 'interaction' | 'approval'
  readonly text: string
  readonly at: number
  readonly status?: 'running' | 'completed' | 'failed' | 'interrupted'
  readonly interaction?: SessionInteractionView
  /** Structured approval card; present when role is `approval`. */
  readonly approval?: ApprovalView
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

/** One Topic -> Workspace/Tag migration dry-run row. */
export interface TopicMigrationDryRunTopicView {
  readonly topicId: string
  readonly title: string
  readonly status: TopicStatusView
  readonly system: boolean
  readonly derivedWorkspaceId: string
  readonly derivedWorkspaceName: string
  readonly derivedWorkspaceRootKind: 'virtual' | 'host-workspace' | 'shared-folder'
  readonly counts: {
    readonly bindings: number
    readonly routes: number
    readonly sessions: number
    readonly tasks: number
    readonly schedules: number
    readonly proposals: number
    readonly workTasks: number
    readonly executionGrants: number
    readonly teamGroups: number
  }
  readonly warnings: readonly string[]
}

export interface TopicMigrationDiagnosticMetricView {
  readonly name: string
  readonly count: number
  readonly description?: string
}

/** Read-only dry-run report for the Topic -> Workspace/Tag migration. */
export interface TopicMigrationDryRunReportView {
  readonly schema: 1
  readonly generatedAt: number
  readonly phase: 'expand-preflight'
  readonly summary: {
    readonly topics: number
    readonly userVisibleTopics: number
    readonly systemUnfiledTopics: number
    readonly derivedWorkspaces: number
    readonly conversationBindings: number
    readonly conversationRoutes: number
    readonly sessions: number
    readonly tasks: number
    readonly schedules: number
    readonly proposals: number
    readonly workTasks: number
    readonly executionGrants: number
    readonly teamGroups: number
    readonly teamGroupsWithTopic: number
    readonly teamGroupsWithoutTopic: number
    readonly missingWorkspaceId: number
    readonly legacyTopicReferences: number
  }
  readonly diagnostics: readonly TopicMigrationDiagnosticMetricView[]
  readonly topics: readonly TopicMigrationDryRunTopicView[]
}

/** Hard project/file scope introduced by Topic demotion Phase 2. */
export type WorkspaceRootKindView = 'host-workspace' | 'shared-folder'
export type WorkspaceStatusView = 'active' | 'archived'
export type WorkspaceRootView =
  | { readonly kind: 'host-workspace'; readonly grantId: string }
  | { readonly kind: 'shared-folder'; readonly resourceId: string }

export interface WorkspaceView {
  readonly id: string
  readonly name: string
  readonly ownerPrincipalId: string
  /** Omitted for a virtual Workspace; files live in per-agent shared folders. */
  readonly root?: WorkspaceRootView
  /** Resolved container mount path for a shared-folder root (e.g. /shared/<id>). */
  readonly mountPath?: string
  readonly defaultAgentId?: string
  readonly status: WorkspaceStatusView
  readonly createdAt: number
  readonly updatedAt: number
}

export interface CreateWorkspaceRequest {
  readonly name: string
  readonly ownerPrincipalId?: string
  readonly root?: WorkspaceRootView
  readonly defaultAgentId?: string
}

export interface UpdateWorkspaceRequest {
  readonly name?: string
  readonly root?: WorkspaceRootView | null
  readonly defaultAgentId?: string | null
  readonly status?: WorkspaceStatusView
}

/** One unexplained or missing workspaceId during Expand/backfill shadow comparison. */
export interface WorkspaceMigrationShadowDiffView {
  readonly entity: 'agent_session' | 'task' | 'schedule' | 'task_proposal' | 'work_task' | 'task_execution_grant' | 'conversation_route'
  readonly recordId: string
  readonly topicId: string
  readonly expectedWorkspaceId: string
  readonly actualWorkspaceId?: string
  readonly reason: 'missing' | 'mismatch'
}

/** Read-only shadow comparison for legacy Topic -> Workspace dual-write/backfill. */
export interface WorkspaceMigrationShadowReportView {
  readonly schema: 1
  readonly generatedAt: number
  readonly summary: {
    readonly topics: number
    readonly workspaces: number
    readonly missingDerivedWorkspaces: number
    readonly checkedRecords: number
    readonly missingWorkspaceIds: number
    readonly mismatchedWorkspaceIds: number
    readonly unexplainedDiffs: number
  }
  readonly diffs: readonly WorkspaceMigrationShadowDiffView[]
}

/** Create an independent project topic (optional grouping label). */
export interface CreateTopicRequest {
  readonly title: string
  readonly description?: string
  readonly defaultAgentId?: string
  readonly tags?: readonly string[]
}

/** Patch project metadata. `null` clears optional values. */
export interface UpdateTopicRequest {
  readonly title?: string
  readonly description?: string | null
  readonly defaultAgentId?: string | null
  readonly tags?: readonly string[] | null
  readonly status?: TopicStatusView
}

export interface CreateConversationBindingRequest {
  readonly conversationKey: string
  readonly connectorId?: string
  readonly channel?: string
  readonly externalChatId?: string
  readonly externalThreadId?: string
  readonly displayName?: string
}

export interface CreateAgentSessionRequest {
  readonly agentId: string
  readonly workspaceId?: string
  readonly adapterId?: string
  readonly sandboxName?: string
  readonly workspaceKey?: string
  readonly externalSessionId?: string
  readonly state?: AgentSessionStateView
  /** Fixed Agent composition preset for this session (e.g. dsh standard/minimal). */
  readonly agentPreset?: string
  readonly metadata?: Readonly<Record<string, string>>
}

export type AgentRuntimeHealthView = 'unknown' | 'healthy' | 'degraded' | 'unhealthy'

/** One routable agent instance. `kind` is the adapter type; `id` is the stable instance. */
/** Non-secret runtime trust classification surfaced by the control plane and PWA. */
export type AgentRuntimeClass = 'managed' | 'custom' | 'remote'
export type AgentAuthMode =
  | 'host-model-proxy'
  | 'host-token-broker'
  | 'sandbox-native-account'
  | 'remote-managed'
  | 'none'
export type AgentCredentialBoundary =
  | 'host-only'
  | 'short-lived-token-in-sandbox'
  | 'long-lived-secret-in-sandbox'
  | 'none'

export interface AgentRuntimeClassification {
  readonly runtimeClass: AgentRuntimeClass
  readonly authMode: AgentAuthMode
  readonly credentialBoundary: AgentCredentialBoundary
  readonly requiresUserLogin: boolean
  readonly detail?: string
}

/**
 * Effective Team/task capabilities derived from the runtime recipe, live
 * health/handshake data and deployment policy. This is deliberately separate
 * from the low-level adapter capability strings above: an adapter may support
 * prompts but still have no host-mediated Team MCP.
 */
export type AgentTeamToolCapabilityView = 'none' | 'readonly' | 'full'
export type AgentTeamToolsPolicyView = 'none' | 'worker' | 'coordinator'
export type AgentCapabilitySourceView = 'recipe' | 'probe' | 'policy' | 'fallback'

export interface AgentCapabilityProfileView {
  readonly canExecute: boolean
  readonly canBeEntry: boolean
  readonly canCoordinate: boolean
  readonly teamTools: AgentTeamToolCapabilityView
  /** Explicit deployment policy; `worker` can reply to its coordinator only. */
  readonly teamToolsPolicy?: AgentTeamToolsPolicyView
  readonly source: AgentCapabilitySourceView
  readonly checkedAt?: number
  /** Human-readable explanation for the effective values. */
  readonly reason?: string
}

/**
 * Effective coordination gate shared by control-plane and PWA. A deployment
 * policy of `coordinator` is only intent; runtimes without host-mediated Team
 * MCP can still have `teamTools=none` and `canCoordinate=false`.
 *
 * Both facts are required: a runtime that only exposes a partial tool surface
 * must never be treated as eligible merely because one flag happens to be true.
 */
export function hasEffectiveCoordinatorCapability(
  profile: Pick<AgentCapabilityProfileView, 'canCoordinate' | 'teamTools'> | undefined,
): boolean {
  return profile !== undefined && profile.canCoordinate && profile.teamTools === 'full'
}

export interface AgentInstanceView {
  readonly id: string
  readonly displayName: string
  /** Owner-managed short alias usable in place of the long Agent ID. */
  readonly alias?: string
  readonly kind: string
  readonly adapterId: string
  readonly runtime: 'host' | 'sandbox'
  readonly endpoint?: string
  readonly sandboxName?: string
  readonly workspaceKey?: string
  readonly health: AgentRuntimeHealthView
  /** Effective routing state. False can mean user-disabled or unhealthy. */
  readonly enabled: boolean
  /**
   * @deprecated Legacy registration metadata only. Never used for new role or
   * permission decisions; Team membership role is derived from the Team's
   * unique `coordinatorAgentId` and this Agent's effective capability profile.
   */
  readonly agentRole?: 'secretary' | 'worker' | 'custom'
  /** True only when the user explicitly disabled this Agent registration. */
  readonly disabledByUser?: boolean
  readonly version?: string
  readonly detail?: string
  readonly capabilities: readonly string[]
  readonly lastCheckedAt?: number
  /** Per-agent model selected in SHE; sandbox sessions use this for new sessions. */
  readonly model?: import('./agent.js').AgentModelRef
  /** Default Agent composition preset for new sessions (e.g. dsh `standard` / `minimal`). */
  readonly agentPreset?: string
  /** User-configured concurrent Agent turns; effective value is bounded by runtime safety. */
  readonly concurrencyLimit?: number
  /** Security/runtime classification. Optional for compatibility with older callers. */
  readonly classification?: AgentRuntimeClassification
  /** Structured effective capability profile for Team/entry routing. */
  readonly capabilityProfile?: AgentCapabilityProfileView
}

/** Submit a task to an explicit agent/session target. */
export type CommunicationActorRoleView = 'user' | 'secretary' | 'worker' | 'system'

export type CommunicationPayloadView =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'structured'; readonly json: Readonly<Record<string, unknown>> }
  | {
      readonly type: 'task-report'
      readonly reportKind: string
      readonly summary: string
      readonly artifactIds?: readonly string[]
    }

export interface DeferredCommunicationStatusView {
  readonly state: string
  readonly activatedTotal: number
  readonly expiredTotal: number
  readonly waitingCount: number
  readonly lastActivatedId?: string
  readonly lastExpiredId?: string
  readonly lastRunAt?: number
  readonly lastError?: string
}

/** Runtime counters for the mailbox delivery worker (batching, passive notices, dedupe). */
export interface CommunicationDeliveryStatusView {
  readonly state: string
  readonly maxBatchSize: number
  readonly batchWindowMs: number
  readonly batchesDelivered: number
  readonly mailboxTurns: number
  readonly messagesDelivered: number
  readonly passiveMessagesStored: number
  readonly duplicateReportsSuppressed: number
  readonly controlMessagesDelivered: number
  readonly lastBatchSize?: number
  readonly lastCommunicationId?: string
  readonly lastError?: string
}

export interface CommunicationTotalsView {
  readonly messages: number
  readonly bytes: number
  readonly taskReports: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly totalTokens: number
}

export interface CommunicationTaskMetricsView {
  readonly taskId: string
  readonly messages: number
  readonly reports: number
  readonly bytes: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly totalTokens: number
  readonly lastActivityAt: number
}

export interface CommunicationThreadMetricsView {
  readonly threadId: string
  readonly messages: number
  readonly bytes: number
  readonly agents: readonly string[]
  readonly lastMessageAt: number
}

export interface CommunicationAgentMetricsView {
  readonly agentId: string
  readonly sent: number
  readonly received: number
  readonly bytes: number
  readonly lastActivityAt: number
}

export interface CommunicationWaitMetricsView {
  readonly active: number
  readonly resolved: number
  readonly expired: number
  readonly cancelled: number
  readonly averageWaitMs: number
  readonly byKind: Readonly<Record<'reply' | 'approval' | 'resource' | 'job', {
    readonly active: number
    readonly resolved: number
    readonly expired: number
    readonly cancelled: number
    readonly averageWaitMs: number
  }>>
}

export interface CommunicationMetricsView {
  readonly generatedAt: number
  readonly scannedMessages: number
  readonly totals: CommunicationTotalsView
  readonly topTasks: readonly CommunicationTaskMetricsView[]
  readonly topThreads: readonly CommunicationThreadMetricsView[]
  readonly topAgents: readonly CommunicationAgentMetricsView[]
  readonly delivery?: CommunicationDeliveryStatusView
  /** Durable task waiting/control-path metrics. */
  readonly waits?: CommunicationWaitMetricsView
  /** Optional global model-proxy totals; cannot be attributed to a single task yet. */
  readonly modelProxy?: {
    readonly capabilities: number
    readonly requests: number
    readonly totalTokens: number
    readonly estimatedCostUsd: number
  }
}

export interface CommunicationMessageView {
  readonly id: string
  readonly kind: string
  readonly deliveryClass: string
  readonly state: string
  readonly priority: string
  readonly createdAt: number
  readonly taskId?: string
  readonly topicId?: string
  readonly senderAgentId?: string
  readonly senderGroupId?: string
  readonly recipientAgentId?: string
  readonly recipientGroupId?: string
  readonly threadId?: string
  readonly parentMessageId?: string
  readonly summary?: string
  readonly attachmentRefs?: readonly AttachmentRef[]
  readonly attempt: number
  readonly lastError?: string
  readonly expiresAt?: number
  readonly deliveredAt?: number
  readonly ackedAt?: number
  /** Wake/reply/batching semantics persisted on the communication. */
  readonly wake?: boolean
  readonly replyExpected?: boolean
  readonly batchable?: boolean
}

/** Offset-paginated Communication Log read model for full history browsing. */
export interface CommunicationPageView {
  readonly messages: readonly CommunicationMessageView[]
  readonly hasMore: boolean
  /** Offset for the next (older) page, or null when no more rows remain. */
  readonly nextOffset: number | null
}

/** Full Communication Log item for inbox / coordination message inspection. */
export interface CommunicationMessageDetailView extends CommunicationMessageView {
  readonly schema: 1
  readonly idempotencyKey: string
  readonly senderRole: CommunicationActorRoleView
  readonly recipientRole: CommunicationActorRoleView
  readonly senderSessionId?: string
  readonly recipientSessionId?: string
  readonly senderPrincipalId?: string
  readonly ownerId?: string
  readonly tenantId?: string
  readonly claimedAt?: number
  readonly correlation: {
    readonly threadId?: string
    readonly taskId?: string
    readonly topicId?: string
    readonly parentMessageId?: string
  }
  readonly payload: CommunicationPayloadView
}

export type ConnectorAccessRoleView = 'owner' | 'user'
export type ConnectorAccessModeView = 'owner-only' | 'allowlist' | 'open' | 'legacy-grant'
/**
 * Conversation routing mode for user connectors (`accessRole: 'user'`).
 * `per-user` (default) isolates each sender's route inside a platform chat;
 * `shared` makes group conversations fall back to the platform conversation id
 * so every member shares one ConversationRoute/AgentSession (sender identity is
 * still recorded on messages, tasks and audits).
 */
export type ConnectorGroupConversationModeView = 'per-user' | 'shared'

export interface ConnectorInstanceView {
  readonly id: string
  readonly channel: string
  readonly label: string
  /** AgentGroup owned by this connector's user. One connector per group initially. */
  readonly groupId?: string
  /** Initial Agent used when a conversation has no active ConversationRoute yet. */
  readonly defaultAgentId?: string
  /**
   * Preferred hard Workspace for conversations without an active route.
   * When omitted, SHE resolves an existing route Workspace or creates/reuses a
   * deterministic per-connector virtual default Workspace.
   */
  readonly defaultWorkspaceId?: string
  /**
   * Default dsh ACP composition preset for new sessions created through this
   * Connector. Session-level explicit presets and existing sessions win.
   */
  readonly agentPreset?: string
  /**
   * Legacy alias for `defaultAgentId`. It is still read for old registries but
   * new configuration should use `defaultAgentId`.
   */
  readonly agentId?: string
  /**
   * Platform user id that is recognized as the owner on this connector.
   * Bot credentials prove connector control, not the inbound sender's role.
   */
  readonly ownerPlatformUserId?: string
  /**
   * Simplified connector profile. Owner connectors are owner-only and route to
   * a coordinator Agent; user connectors route allowlisted/open users to a
   * direct leaf Agent.
   */
  readonly accessRole?: ConnectorAccessRoleView
  /** Access policy for user connectors. `legacy-grant` is read-only compatibility. */
  readonly accessMode?: ConnectorAccessModeView
  /** Platform user IDs allowed when accessMode is `allowlist`. */
  readonly allowedPlatformUserIds?: readonly string[]
  /** Legacy shared-bot switch used only by accessMode `legacy-grant`. */
  readonly allowUserAccess?: boolean
  /**
   * Group-chat routing mode for user connectors. Omitted/per-user keeps the
   * legacy per-principal conversation key; shared makes group chats use the
   * platform conversation id (one shared AgentSession for all members).
   */
  readonly groupConversationMode?: ConnectorGroupConversationModeView
  /** Optional external actor allowed to manage this connector's group. */
  readonly ownerActorId?: string
  /** Optional loopback connector status URL; secrets never belong here. */
  readonly statusEndpoint?: string
  readonly processMode?: 'companion-managed' | 'external'
  /** Connector-owned 0600 env file path; companion passes only the path, never reads values. */
  readonly envFile?: string
  /**
   * Optional explicit companion launcher executable for managed connectors
   * (for example an installed `dws` binary path). Falls back to PATH and
   * well-known install locations when omitted.
   */
  readonly command?: string
  /** Companion-managed restart behavior. Defaults to never. */
  readonly restartPolicy?: 'never' | 'on-failure'
  /** Delay before an on-failure restart, bounded by companion. */
  readonly restartDelayMs?: number
  readonly capabilities: readonly string[]
  readonly enabled: boolean
  readonly version?: string
  readonly updatedAt: number
}

export interface ConnectorRegistryView {
  readonly schema: 1
  readonly connectors: readonly ConnectorInstanceView[]
}

export type ConversationEntryRouteModeView = 'direct' | 'team-coordinator'

/** SHE-owned mapping from an external conversation to its entry Agent. */
export interface ConversationEntryRouteView {
  readonly id: string
  readonly schema: 1
  readonly connectorId: string
  readonly platformUserId: string
  readonly conversationId: string
  readonly entryAgentId: string
  readonly mode: ConversationEntryRouteModeView
  readonly topicId?: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface CreateConversationEntryRouteRequest {
  readonly connectorId: string
  readonly platformUserId: string
  readonly conversationId: string
  readonly entryAgentId: string
  readonly mode?: ConversationEntryRouteModeView
  readonly topicId?: string
}

export interface UpdateConversationEntryRouteRequest {
  readonly entryAgentId?: string
  readonly mode?: ConversationEntryRouteModeView
  readonly topicId?: string | null
}

export type UserAgentAccessModeView = 'direct' | 'team-coordinator'

/** Owner-managed grant allowing one external principal to use one entry Agent. */
export interface UserAgentGrantView {
  readonly id: string
  readonly schema: 1
  readonly principalId: string
  readonly agentId: string
  /** Optional connector restriction; absent means any connector. */
  readonly connectorId?: string
  readonly allowedModes: readonly UserAgentAccessModeView[]
  /** User binding occupies this Agent for direct chat; owner must not reuse it. */
  readonly exclusive?: boolean
  /** Optional TeamGroup scope for future team-scoped user access. */
  readonly teamGroupId?: string
  readonly maxConcurrentTasks?: number
  readonly expiresAt?: number
  readonly enabled: boolean
  readonly createdBy: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly revokedAt?: number
  readonly revokedBy?: string
  readonly revokeReason?: string
}

export interface CreateUserAgentGrantRequest {
  readonly principalId: string
  readonly agentId: string
  readonly connectorId?: string
  readonly allowedModes?: readonly UserAgentAccessModeView[]
  readonly exclusive?: boolean
  readonly teamGroupId?: string
  readonly maxConcurrentTasks?: number
  readonly expiresAt?: number
}

export interface UpdateUserAgentGrantRequest {
  readonly connectorId?: string | null
  readonly allowedModes?: readonly UserAgentAccessModeView[]
  readonly exclusive?: boolean
  readonly teamGroupId?: string | null
  readonly maxConcurrentTasks?: number | null
  readonly expiresAt?: number | null
  readonly enabled?: boolean
}

export interface RevokeUserAgentGrantRequest {
  readonly reason?: string
}

export type TeamLeadPermissionView =
  | 'team.delegate_task'
  | 'team.cancel_child_task'
  | 'team.message_workers'
  | 'team.send_federated_message'

export type TeamLeadGrantScopeView =
  | { readonly kind: 'conversation'; readonly conversationKey: string }
  | { readonly kind: 'team'; readonly teamGroupId: string }
  | { readonly kind: 'task'; readonly rootTaskId: string }

export interface TeamLeadGrantView {
  readonly id: string
  readonly schema: 1
  readonly scope: TeamLeadGrantScopeView
  readonly leaderAgentId: string
  readonly permissions: readonly TeamLeadPermissionView[]
  readonly maxDelegationDepth: number
  readonly maxFanout: number
  readonly expiresAt?: number
  readonly createdBy: string
  readonly createdAt: number
  readonly revokedAt?: number
}

export interface CreateTeamLeadGrantRequest {
  readonly scope: TeamLeadGrantScopeView
  readonly leaderAgentId: string
  readonly permissions?: readonly TeamLeadPermissionView[]
  readonly maxDelegationDepth?: number
  readonly maxFanout?: number
  readonly expiresAt?: number
}

export interface RevokeTeamLeadGrantRequest {
  readonly reason?: string
}

export type AgentGroupKindView = 'secretary' | 'worker' | 'team'
export type AgentGroupVisibilityView = 'private' | 'tenant' | 'public'

export type AgentGroupScopeView =
  | { readonly kind: 'owner' }
  | { readonly kind: 'tenant'; readonly tenantId: string }
  | { readonly kind: 'shared' }

/** A logical grouping of Agents. Groups never own sessions or execute work themselves. */
export interface AgentGroupView {
  readonly id: string
  readonly schema: 1
  readonly name: string
  readonly description?: string
  readonly kind: AgentGroupKindView
  readonly scope: AgentGroupScopeView
  readonly visibility: AgentGroupVisibilityView
  readonly capabilities: readonly string[]
  readonly enabled: boolean
  /** Optional Topic context for TeamGroup coordination. */
  readonly topicId?: string
  /** TeamGroup only: the single current Coordinator. Identity lives here, not in TeamLeadGrant. */
  readonly coordinatorAgentId?: string
  /** Monotonic epoch incremented on every Coordinator switch/clear. */
  readonly coordinatorEpoch?: number
  /** Present for worker groups; ignored for secretary groups. */
  readonly schedulingPolicy?: WorkerGroupSchedulingPolicyView
  /** Data retention policy for worker groups. */
  readonly dataPolicy?: WorkerDataPolicyView
  /** Set when a group is archived; archived groups are disabled and cannot accept new work. */
  readonly archivedAt?: number
  readonly archivedBy?: string
  readonly archiveReason?: string
  readonly createdBy: string
  readonly createdAt: number
  readonly updatedAt: number
}

/**
 * Compatibility helper for old Agent views that predate capability profiles.
 * New runtime views always carry `capabilityProfile`; the legacy `agentRole`
 * branch exists only so existing on-disk registrations keep working during
 * migration.
 */
export function isAgentCoordinatorCapable(
  agent: Pick<AgentInstanceView, 'capabilityProfile' | 'agentRole'>,
): boolean {
  if (agent.capabilityProfile !== undefined) return hasEffectiveCoordinatorCapability(agent.capabilityProfile)
  // Fail closed for pre-profile registrations: only an explicit legacy
  // secretary marker is honored. A missing role or profile never grants
  // coordinator capability implicitly.
  return agent.agentRole === 'secretary'
}

/**
 * Compatibility helper for User Connector / Direct Worker binding checks.
 * With a capability profile this is purely capability-derived; without one it
 * falls back to legacy registration metadata.
 */
export function isAgentWorkerOnly(
  agent: Pick<AgentInstanceView, 'capabilityProfile' | 'agentRole'>,
): boolean {
  if (agent.capabilityProfile !== undefined) return !hasEffectiveCoordinatorCapability(agent.capabilityProfile)
  return agent.agentRole === undefined || agent.agentRole === 'worker'
}

/** Entry-capability gate shared by Connector and Conversation Entry Route checks. */
export function isAgentEntryCapable(
  agent: Pick<AgentInstanceView, 'capabilityProfile' | 'agentRole'>,
): boolean {
  if (agent.capabilityProfile !== undefined) return agent.capabilityProfile.canBeEntry
  // Legacy unprofiled registrations used secretary/undefined as entry-capable.
  return agent.agentRole === undefined || agent.agentRole === 'secretary'
}

/** Set or switch the unique Coordinator of one TeamGroup. */
export interface SetAgentGroupCoordinatorRequest {
  readonly agentId: string
}

/** Result of setting/clearing a TeamGroup's unique Coordinator. */
export interface TeamCoordinatorView {
  readonly teamGroupId: string
  readonly coordinatorAgentId?: string
}

/** Immutable management audit item for one AgentGroup. */
export interface AgentGroupAuditEventView {
  readonly eventId: string
  readonly type: string
  readonly occurredAt: number
  readonly actorId?: string
  readonly changedFields?: readonly string[]
  readonly agentId?: string
  readonly enabled?: boolean
  readonly reason?: string
  /** Present for Team MCP tool audit events. */
  readonly toolName?: string
  readonly ok?: boolean
  readonly messageIds?: readonly string[]
  readonly taskIds?: readonly string[]
  readonly errorCode?: string
  readonly error?: string
  /** Per-Agent results for automatic shared-folder rebind reconciliation. */
  readonly pending?: readonly AgentGroupSharedFolderPendingView[]
}

/** Keyset-paginated AgentGroup audit history, newest first. */
export interface AgentGroupAuditPageView {
  readonly events: readonly AgentGroupAuditEventView[]
  /** Cursor for the next (older) page, or null when no more events remain. */
  readonly nextCursor: string | null
  readonly hasMore: boolean
}

export interface AgentGroupSharedFolderPendingView {
  readonly agentId: string
  readonly status: string
  readonly reason?: string
}

export interface ArchiveAgentGroupRequest {
  readonly reason?: string
}

export type WorkerDataModeView = 'ephemeral' | 'ttl' | 'persistent'
export type WorkerDataScopeView = 'scratch' | 'cache' | 'outbox' | 'inbox' | 'home'

export interface WorkerDataPolicyView {
  readonly mode: WorkerDataModeView
  /** Grace period after task sealing before cleanup. */
  readonly retentionMs: number
  readonly scrubScopes: readonly WorkerDataScopeView[]
  /** Restart the Worker container after scrub to clear tmpfs and process memory. */
  readonly restartAfterScrub: boolean
  readonly allowFollowUpWithinTtl: boolean
}

export interface WorkerGroupSchedulingPolicyView {
  /** Deterministic first version: choose the member with the shortest queue. */
  readonly strategy: 'least-queue'
  readonly maxConcurrentTasks?: number
}

export interface AgentGroupMemberView {
  readonly groupId: string
  readonly agentId: string
  readonly enabled: boolean
  /** Weight reserved for future weighted scheduling; defaults to 1. */
  readonly weight?: number
  readonly addedBy: string
  readonly addedAt: number
}

/** One Team/Worker group together with its membership rows (single aggregate read). */
export interface AgentGroupWithMembersView {
  readonly group: AgentGroupView
  readonly members: readonly AgentGroupMemberView[]
}

export interface CreateAgentGroupRequest {
  readonly name: string
  readonly description?: string
  readonly kind: AgentGroupKindView
  readonly scope: AgentGroupScopeView
  readonly visibility?: AgentGroupVisibilityView
  readonly capabilities?: readonly string[]
  /** TeamGroup only: default Topic for coordination and session resolution. */
  readonly topicId?: string
  readonly schedulingPolicy?: WorkerGroupSchedulingPolicyView
  readonly dataPolicy?: WorkerDataPolicyView
}

export interface UpdateAgentGroupRequest {
  readonly name?: string
  readonly description?: string | null
  readonly visibility?: AgentGroupVisibilityView
  readonly capabilities?: readonly string[]
  /** TeamGroup only. `null` clears the association. */
  readonly topicId?: string | null
  readonly enabled?: boolean
  readonly schedulingPolicy?: WorkerGroupSchedulingPolicyView | null
  readonly dataPolicy?: WorkerDataPolicyView | null
}

export interface AddAgentGroupMemberRequest {
  readonly agentId: string
  readonly weight?: number
  /**
   * Explicitly make this Agent the Team's active Coordinator after adding it.
   * Only valid for TeamGroups and coordinator-capable Agents. Omit/false to
   * leave Coordinator assignment unchanged.
   */
  readonly makeCoordinator?: boolean
}

/** Create one team-managed sandbox Agent and add it to a TeamGroup atomically. */
export interface CreateTeamAgentRequest {
  /** Fully resolved sandbox spec, including the curated runtime recipe and teamToolsPolicy. */
  readonly sandbox: SandboxSpec
  /** Set the new Agent as the Team's active Coordinator after it becomes healthy. */
  readonly makeCoordinator?: boolean
  /** Optional display name override stored on the Agent registration. */
  readonly displayName?: string
}

/** Result of provisioning one team-managed sandbox Agent. */
export interface TeamAgentCreateResultView {
  readonly groupId: string
  readonly sandbox: SandboxView
  readonly agent: AgentInstanceView
  readonly member: AgentGroupMemberView
  readonly coordinatorAgentId?: string
}

export interface WorkerGrantView {
  readonly id: string
  readonly schema: 1
  readonly groupId: string
  readonly principalId: string
  readonly tenantId: string
  readonly allowedCapabilities: readonly string[]
  readonly maxConcurrentTasks: number
  readonly maxQueuedTasks: number
  readonly priority: 'normal' | 'high'
  readonly expiresAt?: number
  readonly enabled: boolean
  readonly createdBy: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface CreateWorkerGrantRequest {
  readonly groupId: string
  readonly principalId: string
  readonly tenantId: string
  readonly allowedCapabilities?: readonly string[]
  readonly maxConcurrentTasks: number
  readonly maxQueuedTasks: number
  readonly priority?: 'normal' | 'high'
  readonly expiresAt?: number
}

export interface UpdateWorkerGrantRequest {
  readonly allowedCapabilities?: readonly string[]
  readonly maxConcurrentTasks?: number
  readonly maxQueuedTasks?: number
  readonly priority?: 'normal' | 'high'
  readonly expiresAt?: number | null
  readonly enabled?: boolean
}

export type TaskWorkerTargetView =
  | { readonly kind: 'agent'; readonly agentId: string }
  | {
      readonly kind: 'worker_group'
      readonly groupId: string
      readonly selection: 'one'
      /** Explicit grant reference required for shared public worker pools. */
      readonly grantId?: string
      /** User must explicitly opt in before a public pool can execute. */
      readonly publicWorkerOptIn?: boolean
    }

export interface TaskRoutingView {
  readonly requestedTarget: TaskWorkerTargetView
  readonly selectedAgentId: string
  readonly selectedGroupId?: string
  readonly workerGrantId?: string
  readonly selectionReason: string
  readonly selectedAt: number
}

/** Read-only aggregation of all grants relevant to one TeamGroup. */
export interface TeamAuthorizationSummaryView {
  readonly schema: 1
  readonly teamGroupId: string
  readonly topicId?: string
  readonly approvalGrants: readonly import('./approval-grant.js').ApprovalGrantView[]
  readonly taskExecutionGrants: readonly import('./task-execution-grant.js').TaskExecutionGrantView[]
  readonly workerGrants: readonly WorkerGrantView[]
  readonly relatedWorkerGroups: readonly {
    readonly groupId: string
    readonly name: string
    readonly capabilities: readonly string[]
  }[]
  readonly generatedAt: number
}

export interface WorkerDataLeaseView {
  readonly id: string
  readonly schema: 1
  readonly taskId: string
  readonly groupId?: string
  readonly workerGrantId?: string
  readonly agentId: string
  readonly sandboxName?: string
  readonly state: 'sealed' | 'cleanup_pending' | 'cleaned' | 'failed'
  readonly policy: WorkerDataPolicyView
  readonly createdAt: number
  readonly sealedAt: number
  readonly expiresAt: number
  readonly cleanedAt?: number
  readonly attempts: number
  readonly lastError?: string
}

export interface SandboxDataScrubRequest {
  readonly scopes: readonly WorkerDataScopeView[]
  /** Restart a running sandbox after scrub; stopped sandboxes stay stopped. */
  readonly restart?: boolean
  /** Required when scrubbing the worker home directory. */
  readonly confirmHomeClear?: boolean
}

export interface SandboxDataScrubResult {
  readonly sandboxName: string
  readonly scopes: readonly WorkerDataScopeView[]
  readonly restarted: boolean
  readonly cleanedAt: number
}

export type CoordinationKindView = 'coordination.request' | 'coordination.response' | 'coordination.notice' | 'user.escalation'

export type CoordinationTargetView =
  | { readonly kind: 'agent'; readonly agentId: string; readonly sessionId?: string }
  | { readonly kind: 'group'; readonly groupId: string }

export interface SendCoordinationRequest {
  readonly requestId: string
  readonly senderAgentId: string
  readonly senderSessionId?: string
  readonly groupId: string
  readonly target: CoordinationTargetView
  readonly kind: CoordinationKindView
  readonly text: string
  readonly priority?: 'normal' | 'high' | 'urgent'
  readonly topicId?: string
  readonly taskId?: string
  /** Reply target. The sender must be the original recipient. */
  readonly replyToMessageId?: string
  /** Explicit thread id. Replies inherit the parent thread by default. */
  readonly threadId?: string
  /** Whether delivery should wake the recipient into an LLM turn. Defaults by kind. */
  readonly wake?: boolean
  /** Whether the recipient is expected to reply. Defaults to true for coordination.request. */
  readonly replyExpected?: boolean
  /** Control events with false bypass mailbox batching. */
  readonly batchable?: boolean
}

export interface CoordinationSkippedRecipientView {
  readonly agentId: string
  readonly reason: string
}

export interface SendCoordinationResult {
  readonly messages: readonly CommunicationMessageView[]
  readonly skipped: readonly CoordinationSkippedRecipientView[]
}

export interface SubmitTaskRequest {
  readonly request: string
  /** Optional Topic label; Topic is only a tag. */
  readonly topicId?: string
  /**
   * @deprecated Legacy source-conversation metadata. It no longer resolves or
   * creates a Topic; callers must supply workspaceId/topicId/teamGroupId or a
   * parent task for the hard execution scope.
   */
  readonly conversationKey?: string
  /** Hard project/file scope. */
  readonly workspaceId?: string
  /**
   * Explicit Workspace write intent. Omitted/`workspace-root` keeps the normal
   * Workspace write lock; `personal-shared-folder` means only the Agent's own
   * shared folder is written and the task does not hold the Workspace lock.
   */
  readonly workspaceWriteIntent?: 'workspace-root' | 'personal-shared-folder'
  readonly workspaceKey?: string
  readonly title?: string
  /** Server-uploaded inbound attachments to materialize for the target Agent. */
  readonly attachments?: readonly AttachmentRef[]
  readonly agentId?: string
  readonly agentSessionId?: string
  readonly sessionMode?: 'new' | 'reuse' | 'resume'
  readonly priority?: 'interactive' | 'background' | 'batch'
  readonly risk?: 'read-only' | 'workspace-write' | 'network'
  /**
   * Composition preset for a newly created session (e.g. dsh
   * `standard`/`minimal`). Existing/reused sessions keep their creation-time
   * preset and ignore this field.
   */
  readonly agentPreset?: string
  readonly sandboxName?: string
  readonly idempotencyKey?: string
  /** Set by the scheduler so the generated task remains traceable to its schedule. */
  readonly scheduleId?: string
  /** Internal task-tree link used when a secretary submits a worker task. */
  readonly parentTaskId?: string
  /** Approved WorkTask commitment executed by this agent task. */
  readonly workTaskId?: string
  /** Explicit Agent or WorkerGroup target. Mutually exclusive with legacy agentId. */
  readonly target?: TaskWorkerTargetView
  /** Optional capabilities required from a WorkerGroup member. */
  readonly requiredCapabilities?: readonly string[]
}

export interface SelectAgentSessionModelRequest {
  readonly model: import('./agent.js').AgentModelRef
}

export interface SetAgentModelRequest {
  /** `null` clears the per-agent model override. */
  readonly model: import('./agent.js').AgentModelRef | null
}

export interface AgentModelCatalogView {
  readonly agentId: string
  readonly current?: import('./agent.js').AgentModelRef
  readonly models: readonly AgentModelOptionView[]
  readonly supportsLiveSwitch: boolean
  readonly checkedAt: number
}

export interface GroupAgentModelUpdateRequest {
  readonly items: readonly {
    readonly agentId: string
    readonly model: import('./agent.js').AgentModelRef | null
  }[]
}

export interface AgentModelUpdateResultView {
  readonly agentId: string
  readonly ok: boolean
  readonly model?: import('./agent.js').AgentModelRef | null
  readonly error?: import('./common.js').SheError
}

export interface GroupAgentModelUpdateResultView {
  readonly groupId: string
  readonly results: readonly AgentModelUpdateResultView[]
  readonly updatedAt: number
}

export interface UpdateAgentRegistrationRequest {
  readonly enabled?: boolean
  /** `null` clears the user display-name override. */
  readonly displayName?: string | null
  /** `null` clears the per-agent model override. */
  readonly model?: import('./agent.js').AgentModelRef | null
  /** `null` restores the default CPU-derived concurrency. */
  readonly concurrencyLimit?: number | null
  /** `null` clears the per-agent default so the runtime chooses its own default. */
  readonly agentPreset?: string | null
}

export interface AgentWorkItemView {
  readonly taskId: string
  readonly topicId?: string
  readonly status: string
  readonly agentId: string
  readonly agentSessionId?: string
  readonly title: string
  readonly queuePosition?: number
  readonly createdAt: number
  readonly startedAt?: number
  readonly finishedAt?: number
}

/** One durable waiting registration visible in Agent work inspection. */
export interface TaskWaitView {
  readonly id: string
  readonly taskId: string
  readonly agentId: string
  readonly agentSessionId?: string
  readonly kind: 'reply' | 'approval' | 'resource' | 'job'
  readonly refId: string
  readonly threadId?: string
  readonly reason?: string
  readonly sessionOccupied: boolean
  readonly status: 'active' | 'resolved' | 'expired' | 'cancelled'
  readonly createdAt: number
  readonly deadlineAt?: number
  readonly resolvedAt?: number
}

export interface AgentWorkView {
  readonly agentId: string
  readonly configuredConcurrency: number
  readonly effectiveConcurrency: number
  readonly running: readonly AgentWorkItemView[]
  readonly queued: readonly AgentWorkItemView[]
  /** Tasks in waiting_* states; they keep the Session but release the Agent slot. */
  readonly waiting?: readonly AgentWorkItemView[]
  readonly activeWaits?: readonly TaskWaitView[]
  readonly maxQueuedTasks?: number
  readonly queueFull?: boolean
  readonly recent: readonly AgentWorkItemView[]
  readonly updatedAt: number
}

export interface SubmitTaskResponse {
  readonly task: GatewayTaskSnapshot
  readonly topicId?: string
  readonly agentSessionId?: string
  readonly sessionMode: 'new' | 'reuse' | 'resume'
  readonly deduplicated: boolean
  readonly routing?: TaskRoutingView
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

/** One logical tool call merged by toolCallId (bounded host telemetry). */
export interface TaskToolCallActivityView {
  readonly toolCallId?: string
  readonly toolName: string
  readonly status: 'started' | 'completed' | 'failed'
  readonly startedAt: number
  readonly endedAt?: number
  readonly durationMs?: number
  /** Raw tool-call event count folded into this logical call. */
  readonly eventCount: number
}

export interface TaskToolActivityToolView {
  readonly toolName: string
  readonly count: number
  readonly failed: number
  readonly totalDurationMs?: number
}

/** Non-secret host-side tool activity summary for Task details and team tools. */
export interface TaskToolActivitySummary {
  readonly schema: 1
  readonly total: number
  readonly completed: number
  readonly failed: number
  readonly running: number
  readonly totalDurationMs?: number
  readonly byTool: readonly TaskToolActivityToolView[]
  /** Present only when explicitly requested; bounded and never includes raw args/results. */
  readonly calls?: readonly TaskToolCallActivityView[]
}

export interface TaskDetailView {
  readonly task: GatewayTaskSnapshot
  readonly topic: {
    readonly id: string
    readonly title: string
    readonly status: TopicStatusView
  } | null
  readonly session: AgentSessionView | null
  readonly lease: TaskLeaseView | null
  readonly artifacts: readonly ArtifactListItem[]
  readonly events: readonly TaskTimelineEventView[]
  /** Host-aggregated tool activity (bounded, no raw tool args/results). */
  readonly toolActivity?: TaskToolActivitySummary
}

/**
 * Bounded result of waiting for one Task to reach a terminal status.
 *
 * Channel adapters that render plain text (for example a headless bridge)
 * submit a gateway message and then call `GET /v1/tasks/:id/wait` to obtain the
 * latest assistant reply without consuming the event stream.
 */
export interface TaskWaitResultView {
  readonly task: GatewayTaskSnapshot
  /** True when the task reached a terminal status (including `needs_attention`). */
  readonly terminal: boolean
  /** True when this wait window elapsed before the task became terminal. */
  readonly timedOut: boolean
  /** Assistant-visible text of the task's final turn, when persisted. */
  readonly replyText?: string
  /** True when `replyText` was truncated to the host bound. */
  readonly replyTruncated?: boolean
}

export interface CancelTaskRequest {
  readonly reason?: string
  /**
   * When true (default), cancelling a Coordinator/root task also cancels
   * non-terminal descendant tasks in the same task tree.
   */
  readonly cancelChildren?: boolean
}

export interface ClarifyTaskRequest {
  readonly text: string
  /** Optional idempotency key for a clarification retry. */
  readonly requestId?: string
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
  /** Credential/provider route selected in SHE. Optional for legacy adapters. */
  readonly routeId?: string
  readonly providerId: string
  readonly modelId: string
  readonly name?: string
  readonly variants: readonly string[]
  /** Supported reasoning/effort levels for this model. */
  readonly efforts?: readonly string[]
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
  /** Optional Topic label snapshot; filtering/display only. */
  readonly topicId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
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
  /** Optional Topic label. Omit to create an unfiled schedule. */
  readonly topicId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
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
  /** `null` clears the optional Topic label. */
  readonly topicId?: string | null
  /** `null` clears the optional Workspace scope. */
  readonly workspaceId?: string | null
  /** `null` clears the optional TeamGroup scope. */
  readonly teamGroupId?: string | null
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


export interface ModelCatalogEntryView {
  readonly id: string
  readonly name?: string
  readonly efforts?: readonly string[]
}

export interface ModelRouteMetadataView {
  readonly baseUrl?: string
  readonly upstreamHeaders?: Readonly<Record<string, string>>
  readonly apiProtocols?: readonly ModelProxyApiProtocol[]
  readonly authMode?: ModelProxyAuthMode
  readonly models?: readonly ModelCatalogEntryView[]
  readonly allowedModels?: readonly string[]
}

export interface ModelCredentialMetadataView {
  readonly id: string
  readonly provider: string
  readonly label?: string
  readonly backend: 'file'
  readonly modelRoute?: ModelRouteMetadataView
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
  /** API protocols this capability's upstream route is known to speak. */
  readonly apiProtocols?: readonly ModelProxyApiProtocol[]
  /** Host credential header mode; defaults to bearer when omitted. */
  readonly authMode?: ModelProxyAuthMode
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
  readonly apiProtocols?: readonly ModelProxyApiProtocol[]
  readonly authMode?: ModelProxyAuthMode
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
  /** Optional explicit path prefix allowlist for the rebound upstream. */
  readonly allowedPathPrefixes?: readonly string[]
  readonly allowedModels?: readonly string[]
  readonly apiProtocols?: readonly ModelProxyApiProtocol[]
  readonly authMode?: ModelProxyAuthMode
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
