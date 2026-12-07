/** Explicit Secretary↔Secretary Team federation contracts. */

import type { CommunicationMessageView } from './management.js'

export type TeamFederationKindView = 'coordination.request' | 'coordination.response' | 'coordination.notice'

export interface TeamFederationLinkView {
  readonly id: string
  readonly schema: 1
  readonly sourceGroupId: string
  readonly targetGroupId: string
  readonly allowedKinds: readonly TeamFederationKindView[]
  readonly enabled: boolean
  readonly createdBy: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface CreateTeamFederationLinkRequest {
  readonly sourceGroupId: string
  readonly targetGroupId: string
  readonly allowedKinds?: readonly TeamFederationKindView[]
}

export interface UpdateTeamFederationLinkRequest {
  readonly allowedKinds?: readonly TeamFederationKindView[]
  readonly enabled?: boolean
}

export interface SendFederatedCoordinationRequest {
  readonly requestId: string
  readonly senderAgentId: string
  readonly senderSessionId?: string
  readonly sourceGroupId: string
  readonly targetGroupId: string
  readonly kind: TeamFederationKindView
  readonly text: string
  readonly priority?: 'normal' | 'high' | 'urgent'
  readonly topicId?: string
  readonly replyToMessageId?: string
}

export interface TeamFederationPeerView {
  readonly linkId: string
  readonly sourceGroupId: string
  readonly teamId: string
  readonly name: string
  readonly direction: 'outbound' | 'inbound'
  readonly allowedKinds: readonly TeamFederationKindView[]
  readonly secretaryAgentId?: string
}

export interface SendFederatedCoordinationResult {
  readonly message: CommunicationMessageView
}
