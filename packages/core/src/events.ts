/** Durable control-plane event model with monotonic cursor semantics. */

import type { TaskPriority, TaskStatus } from './domain.js'
import type { AgentEvent, AnyApprovalView } from '@she/protocol'

export type DomainAggregateType = 'topic' | 'task' | 'artifact' | 'schedule' | 'communication' | 'agent_group' | 'worker_grant' | 'worker_data' | 'team_tool' | 'team_federation' | 'conversation_route' | 'team_lead_grant' | 'agent_work' | 'approval' | 'approval_grant' | 'task_execution_grant' | 'sandbox'

export interface DomainEvent<TType extends string = string, TPayload = unknown> {
  readonly eventId: string
  readonly aggregateType: DomainAggregateType
  readonly aggregateId: string
  readonly type: TType
  readonly occurredAt: number
  readonly idempotencyKey?: string
  readonly payload: TPayload
}

export interface StoredEvent<TEvent extends DomainEvent = DomainEvent> {
  readonly cursor: string
  readonly sequence: number
  readonly event: TEvent
}

/**
 * Host-owned task identity copied onto task events so gateway/connector
 * consumers never need to re-query a task to render a meaningful header.
 * All fields are additive and optional for replay compatibility.
 */
export interface TaskEventIdentity {
  readonly title?: string
  readonly seq?: number
  readonly parentTaskId?: string
  readonly rootTaskId?: string
  /** Agent that owns/executes this task. */
  readonly agentId?: string
  /** Agent that produced the event; for a child task this is the Worker. */
  readonly sourceAgentId?: string
  readonly sourceAgentRole?: 'coordinator' | 'worker'
  readonly resultPath?: string
  /** Immutable task origin so routing never falls back to mutable Topic/Route state. */
  readonly originConnectorId?: string
  readonly originPrincipalId?: string
  readonly originConversationKey?: string
}

export interface TaskEnqueuedPayload extends TaskEventIdentity {
  readonly taskId: string
  readonly topicId?: string
  /** Additive hard project/file scope. */
  readonly workspaceId?: string
  /** Optional Team collaboration scope for delegated tasks. */
  readonly teamGroupId?: string
  readonly seq: number
  readonly priority: TaskPriority
  readonly queuePosition: number
  readonly agentSessionId?: string
}

export interface TaskStatusChangedPayload extends TaskEventIdentity {
  readonly taskId: string
  readonly topicId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly from: TaskStatus
  readonly to: TaskStatus
  readonly reason?: string
  readonly agentSessionId?: string
  /** Bounded host-provided summary for completed/failed terminal events. */
  readonly summary?: string
}

export interface TopicCreatedPayload {
  readonly topicId: string
}

export interface ArtifactCreatedPayload extends TaskEventIdentity {
  readonly artifactId: string
  readonly taskId: string
  /** Optional Topic label snapshot; artifacts remain scoped by Task/Workspace. */
  readonly topicId?: string
  /** Additive hard scopes copied from the task when available. */
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly kind: 'report' | 'output' | 'diff'
  readonly fileName: string
  readonly bytes: number
  readonly sha256?: string
  readonly mediaType?: string
  readonly caption?: string
  /** True when the artifact belongs to the task's final output. */
  readonly final?: boolean
  /** Default delivery policy; `on-demand` artifacts are not auto-pushed as chat messages. */
  readonly delivery?: 'auto' | 'on-demand' | 'inline'
}

export interface TopicUpdatedPayload {
  readonly topicId: string
  readonly status: string
  readonly changedFields: readonly string[]
}

export interface ConversationBindingChangedPayload {
  readonly bindingId: string
  readonly topicId: string
  readonly conversationKey: string
  readonly channel: string
  readonly active: boolean
}

export interface ConversationRouteChangedPayload {
  readonly connectorId?: string
  readonly conversationKey: string
  readonly topicId?: string
  readonly previousAgentId?: string
  readonly activeAgentId: string
  readonly activeAgentSessionId?: string
  readonly selectedByKind: 'user' | 'system' | 'policy'
  readonly selectedById?: string
}

export interface AgentSessionChangedPayload {
  readonly sessionId: string
  readonly topicId?: string
  readonly agentId: string
  readonly state: string
}

export interface AgentSessionCommandAuditPayload {
  readonly action: 'list' | 'create' | 'use' | 'resume' | 'compact'
  readonly sessionId?: string
  readonly sourceSessionId?: string
  readonly newSessionId?: string
  readonly summaryTaskId?: string
  readonly archivePath?: string
  readonly topicId?: string
  readonly agentId?: string
  readonly connectorId?: string
  readonly principalId: string
  readonly accessKind: 'owner' | 'user'
  readonly conversationKey: string
}

export interface AgentSessionHistoryClearedPayload {
  readonly sessionId: string
  readonly topicId?: string
  readonly clearedAt: number
}

export interface TopicHistoryClearedPayload {
  readonly topicId: string
  readonly clearedAt: number
  readonly sessionIds: readonly string[]
}

export interface TaskAgentEventPayload extends TaskEventIdentity {
  readonly taskId: string
  readonly topicId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly agentSessionId?: string
  readonly event: AgentEvent
}

export interface TaskUserMessagePayload extends TaskEventIdentity {
  readonly taskId: string
  readonly topicId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly agentSessionId?: string
  readonly agentId?: string
  readonly text: string
}

export interface TaskAutoContinuationPayload extends TaskEventIdentity {
  readonly taskId: string
  readonly topicId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly agentSessionId?: string
  readonly agentId?: string
  /** 1-based continuation attempt; 0 when a pending wait blocked continuation. */
  readonly attempt: number
  /** `continued` means another prompt was sent; `exhausted` means the task is being surfaced as needs_attention. */
  readonly outcome: 'continued' | 'exhausted'
  /** Coarse execution runtime (`sandbox` or `host`) for incident breakdowns. */
  readonly runtime?: string
  readonly adapterId?: string
  readonly sandboxName?: string
  readonly agentPreset?: string
  readonly routeId?: string
  readonly providerId?: string
  readonly modelId?: string
}

export interface TaskInteractionRepliedPayload {
  readonly taskId: string
  readonly topicId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly agentSessionId?: string
  readonly interactionId: string
}

export interface TaskWorkerSelectedPayload {
  readonly taskId: string
  readonly topicId?: string
  readonly workspaceId?: string
  readonly teamGroupId?: string
  readonly requestedTarget:
    | { readonly kind: 'agent'; readonly agentId: string }
    | {
        readonly kind: 'worker_group'
        readonly groupId: string
        readonly selection: 'one'
        readonly grantId?: string
        readonly publicWorkerOptIn?: boolean
      }
  readonly selectedAgentId: string
  readonly selectedGroupId?: string
  readonly workerGrantId?: string
  readonly selectionReason: string
  readonly requiredCapabilities?: readonly string[]
  readonly selectedAt: number
}

export interface ScheduleCreatedPayload {
  readonly scheduleId: string
  readonly topicId?: string
  readonly triggerKind: string
  readonly nextRunAt: number | null
}

export interface ScheduleUpdatedPayload {
  readonly scheduleId: string
  readonly topicId?: string
  readonly status: string
  readonly changedFields: readonly string[]
}

export interface ScheduleRunEventPayload {
  readonly scheduleId: string
  readonly runId: string
  readonly scheduledFor: number
  readonly cause: string
  readonly status: string
  readonly taskId?: string
  readonly error?: string
}

export interface CommunicationAgentEventPayload {
  readonly communicationId: string
  readonly agentId: string
  readonly sessionId?: string
  readonly event: AgentEvent
}

export interface CommunicationEnqueuedPayload {
  readonly communicationId: string
  readonly kind: string
  readonly deliveryClass: string
  readonly recipientAgentId?: string
  readonly senderAgentId?: string
  readonly sourceGroupId?: string
  readonly senderGroupId?: string
  readonly recipientGroupId?: string
  readonly taskId?: string
  readonly topicId?: string
  readonly threadId?: string
  readonly parentMessageId?: string
  readonly wake?: boolean
  readonly replyExpected?: boolean
  readonly batchable?: boolean
}

export interface CommunicationBatchDeliveredPayload {
  readonly communicationIds: readonly string[]
  readonly recipientAgentId?: string
  readonly sessionId?: string
  readonly messageCount: number
  readonly batchKind: 'mailbox' | 'control' | 'passive'
}

export interface CommunicationGovernancePayload {
  readonly communicationId?: string
  readonly threadId?: string
  readonly taskId?: string
  readonly reason: string
  readonly limit?: number
  readonly observed?: number
  readonly senderAgentId?: string
  readonly recipientAgentId?: string
}

export interface AgentGroupChangedPayload {
  readonly groupId: string
  readonly kind: string
  readonly changedFields: readonly string[]
  readonly actorId?: string
  readonly enabled?: boolean
  readonly reason?: string
  /** Present when changedFields includes coordinatorAgentId. */
  readonly coordinatorAgentId?: string
  readonly previousCoordinatorAgentId?: string
  readonly coordinatorEpoch?: number
}

export interface AgentGroupMemberChangedPayload {
  readonly groupId: string
  readonly agentId: string
  readonly actorId?: string
}

/** Audit payload for Team shared-folder mount reconciliation. */
export interface AgentGroupSharedFolderSyncPayload {
  readonly action: 'added' | 'removed'
  readonly agentId: string
  /** Members whose mounts could not be reconciled immediately (e.g. busy). */
  readonly pending?: readonly {
    readonly agentId: string
    readonly status: string
    readonly reason?: string
  }[]
  readonly error?: string
}

/** Audit payload for a bulk sandbox restart/recreate batch. */
export interface SandboxBatchLifecycleEventPayload {
  readonly batchId: string
  readonly mode: 'restart' | 'recreate' | 'stop' | 'apply'
  readonly scopeKind: 'all' | 'team' | 'agents'
  readonly teamGroupId?: string
  readonly agentIds?: readonly string[]
  readonly targetCount: number
  readonly busyPolicy: 'skip' | 'wait' | 'force'
  readonly refreshSharedMounts: boolean
  readonly startAfterRecreate: boolean
  readonly startAfterApply?: boolean
  readonly startedAt: number
  readonly finishedAt?: number
  readonly okCount?: number
  readonly skippedCount?: number
  readonly failedCount?: number
}

/** Per-sandbox audit payload for a bulk lifecycle item. */
export interface SandboxBatchLifecycleItemEventPayload {
  readonly batchId: string
  readonly mode: 'restart' | 'recreate' | 'stop' | 'apply'
  readonly sandboxName: string
  readonly agentId?: string
  readonly status: 'ok' | 'skipped' | 'failed'
  readonly action?: 'restart' | 'recreate' | 'stop' | 'apply'
  readonly reason?: string
  readonly busy?: boolean
  readonly forced?: boolean
  readonly sharedMountsRefreshed?: boolean
  readonly startedAfterRecreate?: boolean
  readonly appliedChanges?: readonly string[]
  readonly sessionsInvalidated?: boolean
  readonly rollbackPerformed?: boolean
}

export interface TaskWaitEventPayload {
  readonly waitId: string
  readonly taskId: string
  readonly agentId: string
  readonly agentSessionId?: string
  readonly kind: 'reply' | 'approval' | 'resource' | 'job'
  readonly refId: string
  readonly threadId?: string
  readonly status: 'active' | 'resolved' | 'expired' | 'cancelled'
  readonly sessionOccupied: boolean
  readonly deadlineAt?: number
  readonly durationMs?: number
  readonly reason?: string
}

export interface AgentWorkChangedPayload {
  readonly agentId: string
  readonly taskId: string
  readonly topicId?: string
  readonly state: 'started' | 'finished'
  readonly running: number
  readonly limit: number
}

export interface AgentTurnForceReleasedPayload {
  readonly taskId: string
  readonly agentSessionId: string
  readonly reason: string
  readonly graceMs: number
}

export interface TeamLeadGrantChangedPayload {
  readonly grantId: string
  readonly scopeKind: 'conversation' | 'team' | 'task'
  readonly teamGroupId?: string
  readonly rootTaskId?: string
  readonly conversationKey?: string
  readonly leaderAgentId: string
  readonly revoked: boolean
  readonly occurredAt: number
}

export interface TeamFederationChangedPayload {
  readonly linkId: string
  readonly sourceGroupId: string
  readonly targetGroupId: string
  readonly enabled: boolean
  readonly allowedKinds: readonly string[]
  readonly actorId?: string
}

export interface WorkerGrantChangedPayload {
  readonly grantId: string
  readonly groupId: string
  readonly principalId: string
  readonly tenantId: string
  readonly enabled: boolean
}

export interface TeamToolInvokedPayload {
  readonly requestId: string
  readonly toolName: string
  readonly actorAgentId: string
  readonly teamId?: string
  readonly ok: boolean
  readonly messageIds?: readonly string[]
  readonly taskIds?: readonly string[]
  readonly errorCode?: string
  readonly error?: string
}

export interface WorkerDataLeaseEventPayload {
  readonly leaseId: string
  readonly taskId: string
  readonly agentId: string
  readonly sandboxName?: string
  readonly expiresAt?: number
  readonly attempts?: number
  readonly terminal?: boolean
  readonly error?: string
}

export type CommunicationEvent =
  | DomainEvent<'communication.enqueued', CommunicationEnqueuedPayload>
  | DomainEvent<'communication.deferred', CommunicationEnqueuedPayload>
  | DomainEvent<'communication.activated', CommunicationEnqueuedPayload>
  | DomainEvent<'communication.expired', CommunicationEnqueuedPayload>
  | DomainEvent<'communication.claimed', CommunicationEnqueuedPayload>
  | DomainEvent<'communication.delivered', CommunicationEnqueuedPayload>
  | DomainEvent<'communication.acked', CommunicationEnqueuedPayload>
  | DomainEvent<'communication.failed', CommunicationEnqueuedPayload>
  | DomainEvent<'communication.requeued', CommunicationEnqueuedPayload>
  | DomainEvent<'communication.passive_stored', CommunicationEnqueuedPayload>
  | DomainEvent<'communication.batch_delivered', CommunicationBatchDeliveredPayload>
  | DomainEvent<'communication.duplicate_suppressed', CommunicationGovernancePayload>
  | DomainEvent<'communication.thread_budget_exceeded', CommunicationGovernancePayload>
  | DomainEvent<'communication.thread_loop_detected', CommunicationGovernancePayload>
  | DomainEvent<'communication.agent_event', CommunicationAgentEventPayload>

export interface ApprovalEventPayload {
  readonly approvalId: string
  readonly kind: 'task_execution' | 'permission'
  readonly taskId?: string
  readonly topicId?: string
  readonly teamGroupId?: string
  readonly approval: AnyApprovalView
}

export type TaskEvent =
  | DomainEvent<'task.enqueued', TaskEnqueuedPayload>
  | DomainEvent<'task.status_changed', TaskStatusChangedPayload>
  | DomainEvent<'task.agent_event', TaskAgentEventPayload>
  | DomainEvent<'task.user_message', TaskUserMessagePayload>
  | DomainEvent<'task.auto_continuation', TaskAutoContinuationPayload>
  | DomainEvent<'task.interaction_replied', TaskInteractionRepliedPayload>
  | DomainEvent<'task.worker_selected', TaskWorkerSelectedPayload>
  | DomainEvent<'task.waiting', TaskWaitEventPayload>
  | DomainEvent<'task.wait_resolved', TaskWaitEventPayload>
  | DomainEvent<'task.wait_expired', TaskWaitEventPayload>

export type TopicEvent =
  | DomainEvent<'topic.created', TopicCreatedPayload>
  | DomainEvent<'topic.updated', TopicUpdatedPayload>
  | DomainEvent<'conversation_binding.changed', ConversationBindingChangedPayload>
  | DomainEvent<'conversation_route.changed', ConversationRouteChangedPayload>
  | DomainEvent<'agent_session.changed', AgentSessionChangedPayload>
  | DomainEvent<'agent_session.command', AgentSessionCommandAuditPayload>
  | DomainEvent<'agent_session.history_cleared', AgentSessionHistoryClearedPayload>
  | DomainEvent<'topic.history_cleared', TopicHistoryClearedPayload>
export type ArtifactEvent = DomainEvent<'artifact.created', ArtifactCreatedPayload>
export type ApprovalEvent =
  | DomainEvent<'approval.requested', ApprovalEventPayload>
  | DomainEvent<'approval.evaluated', ApprovalEventPayload>
  | DomainEvent<'approval.resolved', ApprovalEventPayload>
  | DomainEvent<'approval.cancelled', ApprovalEventPayload>
  | DomainEvent<'approval.expired', ApprovalEventPayload>
  | DomainEvent<'approval.reply_failed', ApprovalEventPayload>
export type AgentGroupEvent =
  | DomainEvent<'agent_group.changed', AgentGroupChangedPayload>
  | DomainEvent<'agent_group.member_added', AgentGroupMemberChangedPayload>
  | DomainEvent<'agent_group.member_removed', AgentGroupMemberChangedPayload>
  | DomainEvent<'agent_group.shared_folders_pending_rebind', AgentGroupSharedFolderSyncPayload>
  | DomainEvent<'agent_group.shared_folders_sync_failed', AgentGroupSharedFolderSyncPayload>
export interface CrossTeamShareAuditPayload {
  readonly sourceAgentId: string
  readonly targetAgentId: string
  readonly sourceTeamId?: string
  readonly targetTeamId?: string
  readonly resourceId: string
  readonly mode: 'ro'
  readonly actor: string
}

export interface SharedTopologyApplyAuditPayload {
  readonly operationCount: number
  readonly applied: number
  readonly failed: number
  readonly operationKinds: readonly string[]
  readonly actor: string
}

export interface SandboxSettingsAuditPayload {
  readonly sandboxName: string
  readonly changes?: readonly string[]
  readonly recreated?: readonly string[]
  readonly sessionsInvalidated?: boolean
  readonly rollbackPerformed?: boolean
  readonly refreshedSharedMounts?: boolean
  readonly proxyChanged?: boolean
  readonly proxyCapabilityReissued?: boolean
  readonly proxySidecarRecreated?: boolean
  readonly busy?: boolean
  readonly forced?: boolean
  readonly reason?: string
  readonly error?: string
}

export interface SandboxNetworkMigrationAuditPayload {
  readonly sandboxName: string
  readonly modeBefore: string
  readonly modeAfter: string
  readonly changes?: readonly string[]
  readonly recreated?: readonly string[]
  readonly routeCountBefore?: number
  readonly routeCountAfter?: number
  readonly capabilityReissued?: boolean
  readonly sidecarRecreated?: boolean
  readonly agentConfigStatus?: string
  readonly sessionsInvalidated?: boolean
  readonly rollbackPerformed?: boolean
  readonly warnings?: readonly string[]
  readonly busy?: boolean
  readonly forced?: boolean
  readonly reason?: string
  readonly error?: string
}

export type SandboxLifecycleEvent =
  | DomainEvent<'sandbox.batch_lifecycle.started', SandboxBatchLifecycleEventPayload>
  | DomainEvent<'sandbox.batch_lifecycle.item', SandboxBatchLifecycleItemEventPayload>
  | DomainEvent<'sandbox.batch_lifecycle.finished', SandboxBatchLifecycleEventPayload>
  | DomainEvent<'sandbox.settings_applied', SandboxSettingsAuditPayload>
  | DomainEvent<'sandbox.settings_skipped', SandboxSettingsAuditPayload>
  | DomainEvent<'sandbox.settings_apply_failed', SandboxSettingsAuditPayload>
  | DomainEvent<'sandbox.rollback', SandboxSettingsAuditPayload>
  | DomainEvent<'sandbox.network_migrated', SandboxNetworkMigrationAuditPayload>
  | DomainEvent<'sandbox.network_migration_skipped', SandboxNetworkMigrationAuditPayload>
  | DomainEvent<'sandbox.network_migration_failed', SandboxNetworkMigrationAuditPayload>
  | DomainEvent<'shared_topology.cross_team_shared', CrossTeamShareAuditPayload>
  | DomainEvent<'shared_topology.cross_team_revoked', CrossTeamShareAuditPayload>
  | DomainEvent<'shared_topology.applied', SharedTopologyApplyAuditPayload>
export type TeamFederationEvent =
  | DomainEvent<'team_federation.changed', TeamFederationChangedPayload>
  | DomainEvent<'team_federation.revoked', TeamFederationChangedPayload>
export type TeamLeadGrantEvent =
  | DomainEvent<'team_lead_grant.changed', TeamLeadGrantChangedPayload>
  | DomainEvent<'team_lead_grant.revoked', TeamLeadGrantChangedPayload>
export type AgentWorkEvent =
  | DomainEvent<'agent.work.started', AgentWorkChangedPayload>
  | DomainEvent<'agent.work.finished', AgentWorkChangedPayload>
  | DomainEvent<'agent.turn.force_released', AgentTurnForceReleasedPayload>
export type WorkerGrantEvent =
  | DomainEvent<'worker_grant.changed', WorkerGrantChangedPayload>
  | DomainEvent<'worker_grant.revoked', WorkerGrantChangedPayload>
export type TeamToolEvent =
  | DomainEvent<'team_tool.invoked', TeamToolInvokedPayload>
  | DomainEvent<'team_tool.failed', TeamToolInvokedPayload>
export type WorkerDataEvent =
  | DomainEvent<'worker_data.sealed', WorkerDataLeaseEventPayload>
  | DomainEvent<'worker_data.cleaned', WorkerDataLeaseEventPayload>
  | DomainEvent<'worker_data.cleanup_failed', WorkerDataLeaseEventPayload>
export type ScheduleEvent =
  | DomainEvent<'schedule.created', ScheduleCreatedPayload>
  | DomainEvent<'schedule.updated', ScheduleUpdatedPayload>
  | DomainEvent<'schedule.run', ScheduleRunEventPayload>
export type SheDomainEvent = TaskEvent | TopicEvent | ArtifactEvent | ApprovalEvent | ApprovalGrantAuditEvent | TaskExecutionGrantAuditEvent | ScheduleEvent | CommunicationEvent | AgentGroupEvent | WorkerGrantEvent | WorkerDataEvent | TeamToolEvent | TeamFederationEvent | TeamLeadGrantEvent | AgentWorkEvent | SandboxLifecycleEvent

export interface ApprovalGrantAuditPayload {
  readonly grantId: string
  readonly grant: unknown
}

export type ApprovalGrantAuditEvent = DomainEvent<
  'approval_grant.created' | 'approval_grant.revoked',
  ApprovalGrantAuditPayload
>

export interface TaskExecutionGrantAuditPayload {
  readonly grantId: string
  readonly grant: unknown
}

export type TaskExecutionGrantAuditEvent = DomainEvent<
  'task_execution_grant.created' | 'task_execution_grant.revoked',
  TaskExecutionGrantAuditPayload
>


export interface EventPage {
  readonly events: readonly StoredEvent<SheDomainEvent>[]
  readonly nextCursor: string | null
  readonly hasMore: boolean
}

export interface EventStoreBounds {
  readonly oldestSequence: number | null
  readonly newestSequence: number | null
  readonly oldestOccurredAt: number | null
  readonly count: number
}

export interface EventStore {
  append(events: readonly SheDomainEvent[]): Promise<readonly StoredEvent<SheDomainEvent>[]>
  readAfter(cursor: string | null, limit?: number): Promise<EventPage>
  /** Read events for one aggregate in sequence order. */
  listByAggregate(aggregateType: string, aggregateId: string, limit?: number): Promise<readonly StoredEvent<SheDomainEvent>[]>
  /** Read the newest N events for one aggregate, returned in sequence order. */
  listLatestByAggregate?(aggregateType: string, aggregateId: string, limit?: number): Promise<readonly StoredEvent<SheDomainEvent>[]>
  /** Keyset pagination for one aggregate, in sequence order. */
  listByAggregatePage?(aggregateType: string, aggregateId: string, cursor: string | null, limit?: number): Promise<EventPage>
  /**
   * Keyset pagination for one aggregate, newest first. `beforeCursor` is the
   * oldest cursor already seen; the returned page contains events strictly
   * older than it and `nextCursor` advances further into history.
   */
  listByAggregatePageDesc?(aggregateType: string, aggregateId: string, beforeCursor: string | null, limit?: number): Promise<EventPage>
  bounds(): Promise<EventStoreBounds>
  /** Remove events with sequence below the given sequence. Returns deleted count. */
  pruneBefore(sequence: number): Promise<number>
  /** Optional retention sweep by event timestamp. Returns deleted count. */
  pruneOlderThan?(occurredAt: number): Promise<number>
}

export function eventCursor(sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error(`invalid event sequence: ${sequence}`)
  return `evt:${sequence}`
}

export function parseEventCursor(cursor: string): number {
  const match = /^evt:([1-9][0-9]*)$/.exec(cursor)
  if (match === null) throw new Error(`invalid event cursor: ${cursor}`)
  const sequence = Number(match[1])
  if (!Number.isSafeInteger(sequence)) throw new Error(`invalid event cursor: ${cursor}`)
  return sequence
}
