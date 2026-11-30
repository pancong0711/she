/** Read-only topic/session management views for PWA, CLI and AI clients. */

import type { GatewayTaskSnapshot } from './gateway.js'

export interface TopicSummaryView {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly status: 'active' | 'paused' | 'archived'
  readonly workspaceKey: string
  readonly defaultAgentId?: string
  readonly concurrencyPolicy: 'serial' | 'per-agent' | 'per-session' | 'parallel'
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
  readonly state: 'starting' | 'ready' | 'busy' | 'idle' | 'failed' | 'closed'
  readonly lastTaskId?: string
  readonly lastActivityAt?: number
  readonly createdAt: number
  readonly updatedAt: number
}

export interface TopicDetailView extends TopicSummaryView {
  readonly bindings: readonly ConversationBindingView[]
  readonly sessions: readonly AgentSessionView[]
  readonly tasks: readonly GatewayTaskSnapshot[]
}
