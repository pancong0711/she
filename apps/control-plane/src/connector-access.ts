/** Connector access helpers shared by routing, gateway commands and tests. */

import type { ConversationKind, ConnectorGroupConversationModeView } from '@she/protocol'
import type { GatewayAccessContext } from './gateway-principal-resolver.js'

/**
 * Group chats on a `groupConversationMode: 'shared'` user connector route by
 * the platform conversation id so every member shares one AgentSession. DMs
 * and all default (`per-user`) connectors keep the principal-scoped key.
 */
export function isGroupSharedConversation(input: {
  readonly conversationKind?: ConversationKind
  readonly groupConversationMode?: ConnectorGroupConversationModeView
}): boolean {
  return input.groupConversationMode === 'shared' && input.conversationKind === 'group'
}

/**
 * User connectors must not share Topic/AgentSession state with another human
 * user that happens to sit in the same platform chat. Owner connectors keep the
 * legacy conversation key so existing owner topics remain stable.
 *
 * Explicit group-shared mode opts a user connector's group chats into a shared
 * conversation key (connectorId + conversationId). DMs stay per-user, and
 * sender identity is still carried by the message actor/TaskOrigin.
 */
export function connectorConversationKey(input: {
  readonly connectorId: string
  readonly conversationId: string
  readonly conversationKind?: ConversationKind
  readonly groupConversationMode?: ConnectorGroupConversationModeView
  readonly access: GatewayAccessContext
}): string {
  if (input.access.kind !== 'user') return input.conversationId
  if (isGroupSharedConversation({
    ...(input.conversationKind === undefined ? {} : { conversationKind: input.conversationKind }),
    ...(input.groupConversationMode === undefined ? {} : { groupConversationMode: input.groupConversationMode }),
  })) {
    return input.conversationId
  }
  return [
    'connector',
    encodeURIComponent(input.connectorId),
    'user',
    encodeURIComponent(input.access.principalId),
    'conversation',
    encodeURIComponent(input.conversationId),
  ].join(':')
}
