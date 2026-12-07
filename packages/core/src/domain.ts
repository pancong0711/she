/** Core SHE domain entities. These types are platform and transport agnostic. */

import type { AttachmentRef } from '@she/protocol'

export type TopicId = string
export type TaskId = string
export type AttemptId = string
export type ArtifactId = string
export type ScheduleId = string
export type ScheduleRunId = string

export type TopicStatus = 'active' | 'paused' | 'archived'
export type TopicConcurrencyPolicy = 'serial' | 'per-agent' | 'per-session' | 'parallel'

export type ScheduleStatus = 'active' | 'paused' | 'completed'
export type ScheduleTriggerKind = 'once' | 'interval' | 'cron'
export type ScheduleMissedRunPolicy = 'skip' | 'run_once'
export type ScheduleRunStatus = 'claimed' | 'dispatched' | 'failed' | 'skipped'
export type ScheduleRunCause = 'scheduled' | 'manual'

export type TaskStatus =
  | 'queued'
  | 'dispatching'
  | 'submitted'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'interrupted'
  | 'needs_attention'
  | 'cancelled'

export type TaskPriority = 'interactive' | 'background' | 'batch'
export type TaskRisk = 'read-only' | 'workspace-write' | 'network'

export interface DomainError {
  readonly code: string
  readonly message: string
  readonly retryable: boolean
  readonly details?: Readonly<Record<string, unknown>>
}

export interface Topic {
  readonly id: TopicId
  /** Opaque conversation identity supplied by a gateway adapter. */
  readonly conversationKey: string
  /** User-visible per-conversation label; null while archived. */
  readonly displayNo: string | null
  readonly title: string
  readonly workspaceKey: string
  readonly status: TopicStatus
  readonly activeTaskId: TaskId | null
  /** Optional project metadata; legacy topics may omit these fields. */
  readonly description?: string
  /** Flat Team that owns this topic's collaboration graph. */
  readonly teamId?: string
  /** Current active/lead agent for this topic. */
  readonly defaultAgentId?: string
  readonly concurrencyPolicy?: TopicConcurrencyPolicy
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
  readonly externalChatId?: string
  readonly externalThreadId?: string
  readonly displayName?: string
  readonly active: boolean
  readonly createdAt: number
  readonly lastSeenAt: number
}


/** Flat-team Model reference; resolved against the runtime agent registry. */
export interface TeamModelRef {
  readonly providerId: string
  readonly modelId: string
  readonly variant?: string
  readonly effort?: string
}

export interface TeamMemberCapabilities {
  readonly canExecute: boolean
  readonly canDelegate: boolean
  readonly canReadTeamResults: boolean
  readonly canCancelOwnChildren: boolean
}

export interface TeamMemberModelPolicy {
  readonly defaultModel?: TeamModelRef
  readonly allowedModels?: readonly TeamModelRef[]
  readonly maxCreditsPerTask?: number
}

/** Flat Team: all agents are peers; capability grants decide who may delegate. */
export interface Team {
  readonly id: string
  readonly name: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface TeamMember {
  readonly teamId: string
  readonly agentId: string
  readonly capabilities: TeamMemberCapabilities
  readonly allowedDelegateTargets: readonly string[]
  readonly modelPolicy?: TeamMemberModelPolicy
  readonly createdAt: number
  readonly updatedAt: number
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
  /** Non-secret security/runtime classification persisted with the registration. */
  readonly classification?: import('@she/protocol').AgentRuntimeClassification
  readonly createdAt: number
  readonly updatedAt: number
  readonly lastCheckedAt?: number
  readonly lastSeenAt?: number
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

/** A durable agent session scoped to one Topic. */
export interface AgentSession {
  readonly id: string
  readonly topicId: TopicId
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

export interface Task {
  readonly id: TaskId
  readonly topicId: TopicId
  /** Monotonic sequence inside the topic; display form is `<topic>.<seq>`. */
  readonly seq: number
  readonly status: TaskStatus
  readonly priority: TaskPriority
  readonly risk: TaskRisk
  readonly requestHash: string
  readonly requestExcerpt: string
  readonly idempotencyKey: string | null
  readonly attachments: readonly AttachmentRef[]
  readonly agentSessionId: string | null
  readonly sandboxName: string | null
  /** Explicit execution target; optional for legacy tasks. */
  readonly agentId?: string
  readonly scheduleId?: string
  readonly parentTaskId?: TaskId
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
  readonly topicId: TopicId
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
