/** Read/write topic-centric management contracts for PWA, CLI and AI clients. */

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
  readonly metadata?: Readonly<Record<string, string>>
}

export interface TopicDetailView extends TopicSummaryView {
  readonly bindings: readonly ConversationBindingView[]
  readonly sessions: readonly AgentSessionView[]
  readonly tasks: readonly GatewayTaskSnapshot[]
}

/** Create an independent project topic. Omit conversationKey for PWA/CLI-only topics. */
export interface CreateTopicRequest {
  readonly title: string
  readonly workspaceKey: string
  readonly description?: string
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
  readonly enabled: boolean
  readonly version?: string
  readonly detail?: string
  readonly capabilities: readonly string[]
  readonly lastCheckedAt?: number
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
}

export interface UpdateAgentRegistrationRequest {
  readonly enabled?: boolean
  /** `null` clears the user display-name override. */
  readonly displayName?: string | null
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
