/** Connector access helpers shared by routing, gateway commands and tests. */

import type { GatewayAccessContext } from './gateway-principal-resolver.js'

/**
 * User connectors must not share Topic/AgentSession state with another human
 * user that happens to sit in the same platform chat. Owner connectors keep the
 * legacy conversation key so existing owner topics remain stable.
 */
export function connectorConversationKey(input: {
  readonly connectorId: string
  readonly conversationId: string
  readonly access: GatewayAccessContext
}): string {
  if (input.access.kind !== 'user') return input.conversationId
  return [
    'connector',
    encodeURIComponent(input.connectorId),
    'user',
    encodeURIComponent(input.access.principalId),
    'conversation',
    encodeURIComponent(input.conversationId),
  ].join(':')
}
