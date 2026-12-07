/** Contracts for SHE Team MCP tools exposed to agent runtimes. */

import type { CommunicationMessageDetailView, CommunicationMessageView } from './management.js'

export type TeamToolName =
  | 'team_context'
  | 'team_list_members'
  | 'team_send_message'
  | 'team_reply_message'
  | 'team_list_messages'
  | 'team_get_message'

export type TeamToolRole = 'secretary' | 'worker'

export interface TeamToolActorContext {
  /** Stable id for this host-mediated MCP tool invocation. */
  readonly requestId: string
  readonly agentId: string
  readonly sessionId: string
  readonly promptId?: string
}

export interface TeamToolTeamContextView {
  readonly teamId: string
  readonly name: string
  readonly role: TeamToolRole
  readonly secretaryAgentId?: string
  readonly topicId?: string
  readonly memberCount: number
  readonly allowedActions: readonly string[]
}

export interface TeamToolContextView {
  readonly self: {
    readonly agentId: string
    readonly displayName: string
    readonly role: TeamToolRole
  }
  readonly teams: readonly TeamToolTeamContextView[]
}

export interface TeamToolMemberView {
  readonly agentId: string
  readonly displayName: string
  readonly role: TeamToolRole
  readonly enabled: boolean
  readonly online: boolean
  readonly hasActiveSession: boolean
}

export interface TeamToolListMembersInput {
  readonly teamId?: string
}

export interface TeamToolListMembersResult {
  readonly teamId: string
  readonly members: readonly TeamToolMemberView[]
}

export type TeamToolRecipient =
  | { readonly kind: 'agent'; readonly agentId: string }
  | { readonly kind: 'workers' }

export interface TeamToolSendMessageInput {
  readonly teamId: string
  readonly recipient: TeamToolRecipient
  readonly kind: 'coordination.request' | 'coordination.response' | 'coordination.notice'
  readonly text: string
  readonly replyToMessageId?: string
}

export interface TeamToolReplyMessageInput {
  readonly messageId: string
  readonly text: string
  readonly kind?: 'coordination.request' | 'coordination.response' | 'coordination.notice'
}

export interface TeamToolSkippedRecipientView {
  readonly agentId: string
  readonly reason: string
}

export interface TeamToolSendMessageResult {
  readonly messages: readonly CommunicationMessageView[]
  readonly skipped: readonly TeamToolSkippedRecipientView[]
}

export interface TeamToolListMessagesInput {
  readonly teamId: string
  readonly direction?: 'inbox' | 'outbox' | 'all'
  readonly state?: string
  readonly threadId?: string
  readonly limit?: number
}

export interface TeamToolMessageView {
  readonly id: string
  readonly teamId: string
  readonly kind: string
  readonly state: string
  readonly priority: string
  readonly senderAgentId?: string
  readonly recipientAgentId?: string
  readonly threadId?: string
  readonly parentMessageId?: string
  readonly summary: string
  readonly attempt: number
  readonly lastError?: string
  readonly createdAt: number
}

export interface TeamToolListMessagesResult {
  readonly teamId: string
  readonly messages: readonly TeamToolMessageView[]
}

export interface TeamToolMessageDetailView extends CommunicationMessageDetailView {
  readonly teamId: string
}
