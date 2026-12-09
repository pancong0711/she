/** Conversation-level Agent routing API. */

import type { ConversationRouteView, PutConversationRouteRequest } from '@she/protocol'
import { sheError } from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import { isPutConversationRouteRequest } from '../http/validation.js'
import type { RouteContext } from './types.js'

export interface ConversationRouteHandlers {
  getConversationRoute(connectorId: string | undefined, conversationKey: string): Promise<ConversationRouteView | undefined>
  putConversationRoute(
    connectorId: string | undefined,
    conversationKey: string,
    input: PutConversationRouteRequest,
  ): Promise<ConversationRouteView>
}

export async function handleConversationRoutes(context: RouteContext, handlers: ConversationRouteHandlers | undefined): Promise<boolean> {
  const { request, response, url, readJson } = context
  const routeMatch = /^\/v1\/conversations\/([^/]+)\/route$/.exec(url.pathname)
  if (routeMatch === null || (request.method !== 'GET' && request.method !== 'PUT')) return false
  if (handlers === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'conversation routing is not configured')))
    return true
  }
  const conversationKey = decodeURIComponent(routeMatch[1] ?? '')
  const connectorId = url.searchParams.get('connectorId')?.trim() || undefined
  try {
    if (request.method === 'GET') {
      const route = await handlers.getConversationRoute(connectorId, conversationKey)
      if (route === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'conversation route not found')))
      else jsonWrite(response, 200, resultOk(route))
      return true
    }
    const body = await readJson()
    if (!isPutConversationRouteRequest(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid conversation route request')))
      return true
    }
    jsonWrite(response, 200, resultOk(await handlers.putConversationRoute(connectorId, conversationKey, body)))
  } catch (error) {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
  }
  return true
}
