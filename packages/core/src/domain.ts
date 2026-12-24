/** Core SHE domain entities. These types are platform and transport agnostic. */

import type { AttachmentRef } from '@she/protocol'

export type TopicId = string
export type WorkspaceId = string
export type TaskId = string
export type AttemptId = string
export type ArtifactId = string
export type ScheduleId = string
export type ScheduleRunId = string
export type CommunicationId = string

export type TopicStatus = 'active' | 'paused' | 'archived'

/** Hard project/file scope. Topic is only an optional label on top of this. */
export type WorkspaceStatus = 'active' | 'archived'
export type WorkspaceRoot =
  | { readonly kind: 'host-workspace'; readonly grantId: string }
  | { readonly kind: 'shared-folder'; readonly resourceId: string }

export interface Workspace {
  readonly id: WorkspaceId
  readonly name: string
  readonly ownerPrincipalId: string
  /** Omitted for a virtual workspace whose files live only in per-agent shared folders. */
  readonly root?: WorkspaceRoot
  readonly defaultAgentId?: string
  readonly status: WorkspaceStatus
  readonly createdAt: number
  readonly updatedAt: number
}

export type ScheduleStatus = 'active' | 'paused' | 'completed'
export type ScheduleTriggerKind = 'once' | 'interval' | 'cron'
export type ScheduleMissedRunPolicy = 'skip' | 'run_once'
export type ScheduleRunStatus = 'claimed' | 'dispatched' | 'failed' | 'skipped'
export type ScheduleRunCause = 'scheduled' | 'manual'

export type TaskStatus =
  | 'queued'
  | 'ready'
  | 'dispatching'
  | 'submitted'
  | 'running'
  | 'waiting_reply'
  | 'waiting_approval'
  | 'waiting_resource'
  | 'waiting_job'
  | 'succeeded'
  | 'failed'
  | 'interrupted'
  | 'needs_attention'
  | 'cancelled'

/** Task statuses that represent an active wait rather than an executing turn. */
export type TaskWaitingStatus = 'waiting_reply' | 'waiting_approval' | 'waiting_resource' | 'waiting_job'

export type TaskWaitKind = 'reply' | 'approval' | 'resource' | 'job'
export type TaskWaitStatus = 'active' | 'resolved' | 'expired' | 'cancelled'

/**
 * Durable waiting registration. Waiting tasks keep their AgentSession reserved
 * but do not consume an Agent execution slot.
 */
export interface TaskWait {
  readonly id: string
  readonly taskId: TaskId
  readonly agentId: string
  readonly agentSessionId: string | null
  readonly kind: TaskWaitKind
  /** Approval id, correlation/message id, lock id or job id. */
  readonly refId: string
  readonly threadId?: string
  readonly reason?: string
  /** True while the owning AgentSession must not accept another prompt. */
  readonly sessionOccupied: boolean
  readonly status: TaskWaitStatus
  /** Prompt fragment used when a wait resolves into a resumed execution turn. */
  readonly resumeText?: string
  readonly createdAt: number
  readonly deadlineAt?: number
  readonly resolvedAt?: number
  readonly updatedAt: number
}

export type TaskPriority = 'interactive' | 'background' | 'batch'
export type TaskRisk = 'read-only' | 'workspace-write' | 'network'

export interface DomainError {
  readonly code: string
  readonly message: string
  readonly retryable: boolean
  readonly details?: Readonly<Record<string, unknown>>
}

/**
 * Optional grouping label. Topic no longer carries execution, queue, permission,
 * or file-visibility fields; Workspace/TeamGroup/Session/TaskTree are the hard
 * scopes.
 */
export interface Topic {
  readonly id: TopicId
  readonly title: string
  readonly status: TopicStatus
  /** Optional label metadata. */
  readonly description?: string
  readonly defaultAgentId?: string
  readonly tags?: readonly string[]
  readonly createdAt: number
  readonly updatedAt: number
  readonly lastActiveAt: number
}

/** External conversation/thread mapped to a Topic. */
export interface ConversationBinding {
  readonly id: string
  readonly topicId: TopicId
  readonly conversationKey: string
  readonly channel: string
  /** Stable connector instance ID; absent for legacy channel-only bindings. */
  readonly connectorId?: string
  readonly externalChatId?: string
  readonly externalThreadId?: string
  readonly displayName?: string
  readonly active: boolean
  readonly createdAt: number
  readonly lastSeenAt: number
}

/** SHE-owned active Agent route for one external conversation. */
export interface ConversationRoute {
  /** Stable connector instance ID; absent for local/legacy conversations. */
  readonly connectorId?: string
  readonly conversationKey: string
  /** Optional Topic label for compatibility; Topic is not a routing/permission boundary. */
  readonly topicId?: TopicId
  /** Additive project/file scope. Absent on legacy rows until backfill. */
  readonly workspaceId?: WorkspaceId
  readonly activeAgentId: string
  readonly activeAgentSessionId?: string
  readonly selectedBy: {
    readonly kind: 'user' | 'system' | 'policy'
    readonly id?: string
  }
  readonly updatedAt: number
}

/** Explicit SHE-owned route from an external conversation to an entry Agent. */
export interface ConversationEntryRoute {
  readonly id: string
  readonly schema: 1
  readonly connectorId: string
  /** Platform-scoped user identity resolved by the connector, never a secret. */
  readonly platformUserId: string
  /** Gateway conversation.id / conversation key. */
  readonly conversationId: string
  readonly entryAgentId: string
  readonly mode: 'direct' | 'team-coordinator'
  /** Optional Topic association once the route has been used for a task. */
  readonly topicId?: TopicId
  readonly createdAt: number
  readonly updatedAt: number
}

/** Owner-managed access grant from an external principal to an entry Agent. */
export interface UserAgentGrant {
  readonly id: string
  readonly schema: 1
  readonly principalId: string
  readonly agentId: string
  readonly connectorId?: string
  readonly allowedModes: readonly ('direct' | 'team-coordinator')[]
  readonly exclusive?: boolean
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

/** Persisted, routable host or sandbox agent instance. */
export interface AgentRegistration {
  readonly id: string
  readonly displayName: string
  readonly kind: string
  readonly adapterId: string
  readonly runtime: 'host' | 'sandbox'
  readonly endpoint?: string
  readonly sandboxName?: string
  readonly workspaceKey?: string
  /** Path/reference only; never the credential value. */
  readonly credentialRef?: string
  readonly capabilities: readonly string[]
  readonly health: 'unknown' | 'healthy' | 'degraded' | 'unhealthy'
  readonly enabled: boolean
  readonly version?: string
  readonly detail?: string
  readonly metadata?: Readonly<Record<string, string>>
  readonly createdAt: number
  readonly updatedAt: number
  readonly lastCheckedAt?: number
  readonly lastSeenAt?: number
}

export type AgentGroupId = string
export type AgentGroupKind = 'secretary' | 'worker' | 'team'
export type AgentGroupVisibility = 'private' | 'tenant' | 'public'
export type AgentGroupScope =
  | { readonly kind: 'owner' }
  | { readonly kind: 'tenant'; readonly tenantId: string }
  | { readonly kind: 'shared' }

export interface WorkerGroupSchedulingPolicy {
  readonly strategy: 'least-queue'
  readonly maxConcurrentTasks?: number
}

export type WorkerDataMode = 'ephemeral' | 'ttl' | 'persistent'
export type WorkerDataScope = 'scratch' | 'cache' | 'outbox' | 'inbox' | 'home'

export interface WorkerDataPolicy {
  readonly mode: WorkerDataMode
  readonly retentionMs: number
  readonly scrubScopes: readonly WorkerDataScope[]
  readonly restartAfterScrub: boolean
  readonly allowFollowUpWithinTtl: boolean
}

export type WorkerDataLeaseState = 'sealed' | 'cleanup_pending' | 'cleaned' | 'failed'

export interface WorkerDataLease {
  readonly id: string
  readonly schema: 1
  readonly taskId: TaskId
  readonly groupId?: AgentGroupId
  readonly workerGrantId?: string
  readonly agentId: string
  readonly sandboxName?: string
  readonly state: WorkerDataLeaseState
  readonly policy: WorkerDataPolicy
  readonly createdAt: number
  readonly sealedAt: number
  readonly expiresAt: number
  readonly cleanedAt?: number
  readonly attempts: number
  readonly lastError?: string
}

/** Logical Agent grouping. It is routing/visibility metadata, not an executor. */
export type TeamLeadPermission =
  | 'team.delegate_task'
  | 'team.cancel_child_task'
  | 'team.message_workers'
  | 'team.send_federated_message'

export type TeamLeadGrantScope =
  | { readonly kind: 'conversation'; readonly conversationKey: string }
  | { readonly kind: 'team'; readonly teamGroupId: AgentGroupId }
  | { readonly kind: 'task'; readonly rootTaskId: TaskId }

/** Scoped, revocable coordination authority granted by a human owner. */
export interface TeamLeadGrant {
  readonly id: string
  readonly schema: 1
  readonly scope: TeamLeadGrantScope
  readonly leaderAgentId: string
  readonly permissions: readonly TeamLeadPermission[]
  readonly maxDelegationDepth: number
  readonly maxFanout: number
  readonly expiresAt?: number
  readonly createdBy: string
  readonly createdAt: number
  readonly revokedAt?: number
}

export interface AgentGroup {
  readonly id: AgentGroupId
  readonly schema: 1
  readonly name: string
  readonly description?: string
  readonly kind: AgentGroupKind
  readonly scope: AgentGroupScope
  readonly visibility: AgentGroupVisibility
  readonly capabilities: readonly string[]
  readonly enabled: boolean
  /** Optional Topic context for TeamGroup coordination and session preference resolution. */
  readonly topicId?: TopicId
  /** TeamGroup only: the unique current Coordinator authorized by the Owner. */
  readonly coordinatorAgentId?: string
  /** Monotonic epoch incremented on every Coordinator switch/clear for session rotation. */
  readonly coordinatorEpoch?: number
  readonly schedulingPolicy?: WorkerGroupSchedulingPolicy
  readonly dataPolicy?: WorkerDataPolicy
  /** Set when a group is archived; archived groups are disabled and cannot accept new work. */
  readonly archivedAt?: number
  readonly archivedBy?: string
  readonly archiveReason?: string
  readonly createdBy: string
  readonly createdAt: number
  readonly updatedAt: number
}

/** Explicit, auditable Secretary↔Secretary Team federation link. */
export interface TeamFederationLink {
  readonly id: string
  readonly schema: 1
  readonly sourceGroupId: AgentGroupId
  readonly targetGroupId: AgentGroupId
  readonly allowedKinds: readonly ('coordination.request' | 'coordination.response' | 'coordination.notice')[]
  readonly enabled: boolean
  readonly createdBy: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface AgentGroupMember {
  readonly groupId: AgentGroupId
  readonly agentId: string
  readonly enabled: boolean
  readonly weight?: number
  readonly addedBy: string
  readonly addedAt: number
}

/** Explicit permission for a principal/tenant to use a shared worker pool. */
export interface WorkerGrant {
  readonly id: string
  readonly schema: 1
  readonly groupId: AgentGroupId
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

/**
 * Preferred AgentSession for a Topic + Agent pair.
 *
 * This is routing metadata only. Historical Tasks keep their immutable
 * `agentSessionId`; changing the preference never rewrites them.
 */
export interface TopicAgentSessionPreference {
  readonly topicId: TopicId
  readonly agentId: string
  readonly sessionId: string
  readonly updatedAt: number
}

/**
 * Preferred AgentSession keyed by the hard Agent+Workspace scope.
 * TopicAgentSessionPreference remains a legacy compatibility fallback.
 */
export interface AgentSessionPreference {
  readonly agentId: string
  readonly workspaceId: WorkspaceId
  readonly sessionId: string
  readonly updatedAt: number
}

/** A durable agent session scoped to one Topic. */
export interface AgentSession {
  readonly id: string
  /** Optional Topic label; additive workspaceId is the target hard scope. */
  readonly topicId?: TopicId
  readonly workspaceId?: WorkspaceId
  readonly agentId: string
  readonly adapterId: string
  readonly sandboxName?: string
  readonly workspaceKey: string
  /** Adapter-native session id (for example an OpenCode session id). */
  readonly externalSessionId?: string
  readonly state: AgentInstanceState
  readonly lastTaskId?: TaskId
  readonly lastActivityAt?: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly metadata?: Readonly<Record<string, string>>
}

export type CommunicationKind =
  | 'task.assignment'
  | 'task.clarification'
  | 'task.report'
  | 'coordination.request'
  | 'coordination.response'
  | 'coordination.notice'
  | 'user.escalation'
  | 'system.notice'

export type CommunicationDeliveryClass = 'task' | 'inbox' | 'system' | 'control'
export type CommunicationDeliveryState = 'deferred' | 'queued' | 'claimed' | 'delivered' | 'acked' | 'failed' | 'expired' | 'dead-letter'
export type CommunicationPriority = 'normal' | 'high' | 'urgent'
export type CommunicationActorRole = 'user' | 'secretary' | 'worker' | 'system'
export type TaskReportKind = 'accepted' | 'progress' | 'input-required' | 'blocked' | 'completed' | 'failed' | 'cancelled'

export type CommunicationPayload =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'structured'; readonly json: Readonly<Record<string, unknown>> }
  | { readonly type: 'task-report'; readonly reportKind: TaskReportKind; readonly summary: string; readonly artifactIds?: readonly string[] }

export interface CommunicationMessage {
  readonly id: CommunicationId
  readonly schema: 1
  readonly kind: CommunicationKind
  readonly deliveryClass: CommunicationDeliveryClass

  readonly ownerId?: string
  readonly tenantId?: string

  readonly sender: {
    readonly agentId?: string
    readonly sessionId?: string
    readonly role: CommunicationActorRole
    readonly principalId?: string
    /** TeamGroup context for same-team or federated messages. */
    readonly groupId?: AgentGroupId
  }
  readonly recipient: {
    readonly agentId?: string
    readonly sessionId?: string
    readonly role: CommunicationActorRole
    /** TeamGroup source/target audit reference; delivery still uses agentId/sessionId. */
    readonly groupId?: string
  }

  readonly correlation: {
    readonly topicId?: TopicId
    readonly taskId?: TaskId
    readonly threadId?: string
    readonly parentMessageId?: string
  }

  readonly idempotencyKey: string
  readonly priority: CommunicationPriority
  readonly payload: CommunicationPayload
  readonly attachmentRefs?: readonly AttachmentRef[]

  /**
   * Whether this message should wake the recipient into an LLM turn.
   * Omitted for legacy rows; use `communicationWake()` to derive by kind.
   */
  readonly wake?: boolean
  /** Whether the recipient is expected to send a correlated reply. */
  readonly replyExpected?: boolean
  /** False for control events that must bypass ordinary mailbox batching. */
  readonly batchable?: boolean

  readonly createdAt: number
  readonly expiresAt?: number

  readonly state: CommunicationDeliveryState
  readonly attempt: number
  readonly lastError?: string
  readonly claimedAt?: number
  readonly deliveredAt?: number
  readonly ackedAt?: number
}

/**
 * Default wake semantics for durable communication.
 *
 * Notices are passive by default so ack/notice traffic does not create a
 * separate LLM turn. Requests, responses, task reports and system notices
 * remain wake-capable.
 */
export function communicationWake(message: Pick<CommunicationMessage, 'kind' | 'wake'>): boolean {
  if (message.wake !== undefined) return message.wake
  return message.kind !== 'coordination.notice'
}

/** Default reply expectation; only coordination requests require a reply. */
export function communicationReplyExpected(message: Pick<CommunicationMessage, 'kind' | 'replyExpected'>): boolean {
  if (message.replyExpected !== undefined) return message.replyExpected
  return message.kind === 'coordination.request'
}

/**
 * Control events bypass ordinary mailbox batching unless explicitly marked
 * batchable. System notices are control-plane generated and deliver alone.
 */
export function communicationBatchable(message: Pick<CommunicationMessage, 'kind' | 'priority' | 'batchable'>): boolean {
  if (message.batchable !== undefined) return message.batchable
  if (message.priority === 'urgent') return false
  return message.kind !== 'system.notice'
}

export type CommunicationUnreadState = 'queued' | 'claimed' | 'delivered'

/** A message is unread while it has not been acknowledged. */
export function communicationUnread(message: Pick<CommunicationMessage, 'state'>): message is CommunicationMessage & { readonly state: CommunicationUnreadState } {
  return message.state === 'queued' || message.state === 'claimed' || message.state === 'delivered'
}

export type TaskWorkspaceWriteIntent = 'workspace-root' | 'personal-shared-folder'

export interface Task {
  readonly id: TaskId
  /** Optional human-readable task title, primarily for delegated task display. */
  readonly title?: string
  /** Optional Agent-visible shared-folder result path for delegated tasks. */
  readonly resultPath?: string
  /** Optional Topic label snapshot; never used for authorization or queue correctness. */
  readonly topicId?: TopicId
  /** Hard project/file scope. Absent on legacy rows until backfill. */
  readonly workspaceId?: WorkspaceId
  /**
   * Explicit write scope for Workspace scheduling. Absent or `workspace-root`
   * keeps the default Workspace write-lock behavior; `personal-shared-folder`
   * means the task only writes its own Agent personal shared folder and must
   * not hold the Workspace root write lock.
   */
  readonly workspaceWriteIntent?: TaskWorkspaceWriteIntent
  /** Monotonic sequence inside the topic; display form is `<topic>.<seq>`. */
  readonly seq: number
  readonly status: TaskStatus
  readonly priority: TaskPriority
  readonly risk: TaskRisk
  readonly requestHash: string
  readonly requestExcerpt: string
  readonly idempotencyKey: string | null
  readonly attachments: readonly AttachmentRef[]
  /** Communication message that created this task, when recorded. */
  readonly originMessageId: CommunicationId | null
  /**
   * Immutable task origin captured when the task was created. Route or
   * Session rotation must never hide or reassign an already-created task.
   */
  readonly originConnectorId?: string
  readonly originPrincipalId?: string
  readonly originConversationKey?: string
  readonly originWorkspaceId?: WorkspaceId
  readonly originAgentSessionId?: string
  /** Agent that requested/owns the task; worker reports route back to it. */
  readonly createdByAgentId?: string
  /** SHE AgentSession owned by createdByAgentId at task creation time. */
  readonly createdByAgentSessionId?: string
  /** Latest communication message carrying an execution report for this task. */
  readonly lastReportMessageId: CommunicationId | null
  readonly agentSessionId: string | null
  readonly sandboxName: string | null
  /** Explicit execution target; optional for legacy tasks. */
  readonly agentId?: string
  /** Requested WorkerGroup, retained for routing audit. */
  readonly targetGroupId?: AgentGroupId
  /** TeamGroup that owns a delegated task, retained for authorization and audit. */
  readonly teamGroupId?: AgentGroupId
  /** Delegation depth from the root task. MVP limits this to 1. */
  readonly delegationDepth?: number
  /** Explicit WorkerGrant used for public pool execution. */
  readonly workerGrantId?: string
  /** Approved WorkTask commitment this agent task executes. */
  readonly workTaskId?: string
  readonly scheduleId?: string
  readonly parentTaskId?: TaskId
  /** Root task of this task tree; root tasks point at themselves. */
  readonly rootTaskId?: TaskId
  /** Agent coordinating this task tree. */
  readonly coordinatorAgentId?: string
  readonly laneKey?: string
  readonly sessionMode?: 'new' | 'reuse' | 'resume'
  readonly reportArtifactId: ArtifactId | null
  readonly error: DomainError | null
  readonly createdAt: number
  readonly updatedAt: number
  readonly startedAt: number | null
  readonly finishedAt: number | null
}

export type AttemptStatus = 'running' | 'succeeded' | 'failed' | 'interrupted'

export interface TaskAttempt {
  readonly id: AttemptId
  readonly taskId: TaskId
  readonly attemptNo: number
  readonly status: AttemptStatus
  readonly agentSessionId: string
  readonly sandboxName: string | null
  readonly startedAt: number
  readonly finishedAt: number | null
  readonly error: DomainError | null
}

export type ArtifactKind = 'report' | 'output' | 'diff'

export interface Artifact {
  readonly id: ArtifactId
  readonly taskId: TaskId
  readonly kind: ArtifactKind
  readonly fileName: string
  readonly bytes: number
  readonly sha256: string
  /** Opaque storage identifier; never a caller-chosen host path. */
  readonly storageRef: string
  readonly createdAt: number
}

export type AgentInstanceState = 'starting' | 'ready' | 'busy' | 'idle' | 'failed' | 'closed'

export interface AgentInstance {
  readonly id: string
  readonly adapterId: string
  readonly sessionId: string | null
  readonly workspaceKey: string
  readonly state: AgentInstanceState
  readonly createdAt: number
  readonly updatedAt: number
}

export type SandboxInstanceState = 'pending' | 'running' | 'stopped' | 'failed' | 'destroyed'

export interface SandboxInstance {
  readonly name: string
  /** @deprecated Legacy metadata; do not use for routing or lifecycle decisions. */
  readonly role: 'standalone' | 'main' | 'worker' | 'observer' | 'utility'
  readonly agentId: string
  readonly state: SandboxInstanceState
  readonly createdAt: number
  readonly updatedAt: number
}


export interface ScheduleOnceTrigger {
  readonly type: 'once'
  /** Absolute epoch milliseconds. */
  readonly at: number
}

export interface ScheduleIntervalTrigger {
  readonly type: 'interval'
  readonly everyMs: number
  /** Optional first run; defaults to schedule creation time + everyMs. */
  readonly startAt?: number
}

export interface ScheduleCronTrigger {
  readonly type: 'cron'
  /** Standard five-field cron expression (minute hour day-of-month month day-of-week). */
  readonly expression: string
  /** IANA timezone name. Defaults to UTC. */
  readonly timezone: string
}

export type ScheduleTrigger = ScheduleOnceTrigger | ScheduleIntervalTrigger | ScheduleCronTrigger

/** A durable schedule that dispatches standard SHE tasks. */
export interface Schedule {
  readonly id: ScheduleId
  /** Optional Topic label snapshot; filtering/display only. */
  readonly topicId?: TopicId
  /** Hard project/file scope. Legacy rows are backfilled from topicId. */
  readonly workspaceId?: WorkspaceId
  /** Optional TeamGroup collaboration scope. */
  readonly teamGroupId?: AgentGroupId
  readonly title: string
  /** Full prompt retained because it must be replayed on every scheduled run. */
  readonly request: string
  readonly status: ScheduleStatus
  readonly trigger: ScheduleTrigger
  readonly missedRunPolicy: ScheduleMissedRunPolicy
  readonly agentId?: string
  readonly agentSessionId?: string
  readonly sessionMode: 'new' | 'reuse' | 'resume'
  readonly priority: TaskPriority
  readonly risk: TaskRisk
  readonly nextRunAt: number | null
  readonly lastRunAt: number | null
  readonly lastTaskId: string | null
  readonly lastError: string | null
  readonly createdAt: number
  readonly updatedAt: number
  readonly completedAt: number | null
}

/** One attempted or intentionally skipped occurrence of a schedule. */
export interface ScheduleRun {
  readonly id: ScheduleRunId
  readonly scheduleId: ScheduleId
  readonly scheduledFor: number
  readonly cause: ScheduleRunCause
  readonly status: ScheduleRunStatus
  readonly taskId: string | null
  readonly error: string | null
  readonly createdAt: number
  readonly updatedAt: number
}

/** Exclusive lease used by one scheduler leader process. */
export interface SchedulerLease {
  readonly id: string
  readonly ownerId: string
  readonly acquiredAt: number
  readonly heartbeatAt: number
  readonly expiresAt: number
  readonly ttlMs: number
}
