/** SHE-owned conversation entry route management API. */

import type {
  ConversationEntryRouteView,
  CreateConversationEntryRouteRequest,
  UpdateConversationEntryRouteRequest,
} from '@she/protocol'
import { getResult, mutateResult } from './http.js'

export async function loadConversationRoutes(
  connectorId?: string,
  signal?: AbortSignal,
): Promise<readonly ConversationEntryRouteView[]> {
  const suffix = connectorId === undefined || connectorId.trim() === ''
    ? ''
    : `?connectorId=${encodeURIComponent(connectorId.trim())}`
  return await getResult<readonly ConversationEntryRouteView[]>(`/v1/conversation-routes${suffix}`, signal)
}

export async function getConversationRoute(routeId: string, signal?: AbortSignal): Promise<ConversationEntryRouteView> {
  return await getResult<ConversationEntryRouteView>(`/v1/conversation-routes/${encodeURIComponent(routeId)}`, signal)
}

export async function upsertConversationRoute(input: CreateConversationEntryRouteRequest): Promise<ConversationEntryRouteView> {
  return await mutateResult<ConversationEntryRouteView>('POST', '/v1/conversation-routes', input)
}

export async function updateConversationRoute(
  routeId: string,
  input: UpdateConversationEntryRouteRequest,
): Promise<ConversationEntryRouteView> {
  return await mutateResult<ConversationEntryRouteView>('PATCH', `/v1/conversation-routes/${encodeURIComponent(routeId)}`, input)
}

export async function deleteConversationRoute(routeId: string): Promise<{ readonly removed: boolean }> {
  return await mutateResult<{ readonly removed: boolean }>('DELETE', `/v1/conversation-routes/${encodeURIComponent(routeId)}`)
}
