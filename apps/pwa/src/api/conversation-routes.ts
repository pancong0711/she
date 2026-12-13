/** SHE-owned conversation entry route management API. */

import type {
  ConversationRouteView,
  CreateConversationRouteRequest,
  UpdateConversationRouteRequest,
} from '@she/protocol'
import { getResult, mutateResult } from './http.js'

export async function loadConversationRoutes(
  connectorId?: string,
  signal?: AbortSignal,
): Promise<readonly ConversationRouteView[]> {
  const suffix = connectorId === undefined || connectorId.trim() === ''
    ? ''
    : `?connectorId=${encodeURIComponent(connectorId.trim())}`
  return await getResult<readonly ConversationRouteView[]>(`/v1/conversation-routes${suffix}`, signal)
}

export async function getConversationRoute(routeId: string, signal?: AbortSignal): Promise<ConversationRouteView> {
  return await getResult<ConversationRouteView>(`/v1/conversation-routes/${encodeURIComponent(routeId)}`, signal)
}

export async function upsertConversationRoute(input: CreateConversationRouteRequest): Promise<ConversationRouteView> {
  return await mutateResult<ConversationRouteView>('POST', '/v1/conversation-routes', input)
}

export async function updateConversationRoute(
  routeId: string,
  input: UpdateConversationRouteRequest,
): Promise<ConversationRouteView> {
  return await mutateResult<ConversationRouteView>('PATCH', `/v1/conversation-routes/${encodeURIComponent(routeId)}`, input)
}

export async function deleteConversationRoute(routeId: string): Promise<{ readonly removed: boolean }> {
  return await mutateResult<{ readonly removed: boolean }>('DELETE', `/v1/conversation-routes/${encodeURIComponent(routeId)}`)
}
