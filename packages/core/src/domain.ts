/** Core SHE domain entities. These types are platform and transport agnostic. */

import type { AttachmentRef } from '@she/protocol'

export type TopicId = string
export type TaskId = string
export type AttemptId = string
export type ArtifactId = string

export type TopicStatus = 'active' | 'paused' | 'archived'
export type TopicConcurrencyPolicy = 'serial' | 'per-agent' | 'per-session' | 'parallel'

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
  readonly role: 'standalone' | 'main' | 'worker' | 'observer' | 'utility'
  readonly agentId: string
  readonly state: SandboxInstanceState
  readonly createdAt: number
  readonly updatedAt: number
}
