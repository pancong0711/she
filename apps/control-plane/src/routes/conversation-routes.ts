/** Conversation entry route management HTTP routes. */

import { sheError } from '@she/protocol'
import type {
  ConversationRouteModeView,
  ConversationRouteView,
  CreateConversationRouteRequest,
  UpdateConversationRouteRequest,
} from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface ConversationRouteRouteHandlers {
  list(connectorId?: string): Promise<readonly ConversationRouteView[]> | readonly ConversationRouteView[]
  get(routeId: string): Promise<ConversationRouteView | undefined>
  upsert(input: CreateConversationRouteRequest): Promise<ConversationRouteView>
  update(routeId: string, input: UpdateConversationRouteRequest): Promise<ConversationRouteView>
  remove(routeId: string): Promise<boolean>
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function mode(value: unknown): ConversationRouteModeView | undefined {
  return value === 'direct' || value === 'team-coordinator' ? value : undefined
}

function createRequest(value: unknown): CreateConversationRouteRequest | undefined {
  const input = record(value)
  if (input === undefined) return undefined
  const connectorId = text(input.connectorId)
  const platformUserId = text(input.platformUserId)
  const conversationId = text(input.conversationId)
  const entryAgentId = text(input.entryAgentId)
  if (connectorId === undefined || platformUserId === undefined || conversationId === undefined || entryAgentId === undefined) return undefined
  if (input.mode !== undefined && mode(input.mode) === undefined) return undefined
  if (input.topicId !== undefined && text(input.topicId) === undefined) return undefined
  return {
    connectorId,
    platformUserId,
    conversationId,
    entryAgentId,
    ...(input.mode === undefined ? {} : { mode: mode(input.mode) as ConversationRouteModeView }),
    ...(input.topicId === undefined ? {} : { topicId: text(input.topicId) as string }),
  }
}

function updateRequest(value: unknown): UpdateConversationRouteRequest | undefined {
  const input = record(value)
  if (input === undefined) return undefined
  if (input.entryAgentId !== undefined && text(input.entryAgentId) === undefined) return undefined
  if (input.mode !== undefined && mode(input.mode) === undefined) return undefined
  if (input.topicId !== undefined && input.topicId !== null && text(input.topicId) === undefined) return undefined
  const result: UpdateConversationRouteRequest = {
    ...(input.entryAgentId === undefined ? {} : { entryAgentId: text(input.entryAgentId) as string }),
    ...(input.mode === undefined ? {} : { mode: mode(input.mode) as ConversationRouteModeView }),
    ...(input.topicId === undefined ? {} : { topicId: input.topicId === null ? null : text(input.topicId) as string }),
  }
  return Object.keys(result).length === 0 ? undefined : result
}

export async function handleConversationRouteRoutes(
  context: RouteContext,
  handlers: ConversationRouteRouteHandlers | undefined,
): Promise<boolean> {
  const { request, response, url, readJson } = context
  if (!url.pathname.startsWith('/v1/conversation-routes')) return false
  if (handlers === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'conversation route management is not configured')))
    return true
  }
  const writeError = (error: unknown) => {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
  }

  if (url.pathname === '/v1/conversation-routes') {
    if (request.method === 'GET') {
      try {
        jsonWrite(response, 200, resultOk(await handlers.list(url.searchParams.get('connectorId')?.trim() || undefined)))
      } catch (error) { writeError(error) }
      return true
    }
    if (request.method === 'POST') {
      const body = createRequest(await readJson())
      if (body === undefined) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid create conversation route request')))
        return true
      }
      try {
        jsonWrite(response, 200, resultOk(await handlers.upsert(body)))
      } catch (error) { writeError(error) }
      return true
    }
    jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
    return true
  }

  const match = /^\/v1\/conversation-routes\/([^/]+)$/.exec(url.pathname)
  if (match !== null) {
    const routeId = decodeURIComponent(match[1] ?? '')
    if (request.method === 'GET') {
      try {
        const route = await handlers.get(routeId)
        if (route === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'conversation route not found')))
        else jsonWrite(response, 200, resultOk(route))
      } catch (error) { writeError(error) }
      return true
    }
    if (request.method === 'PATCH') {
      const body = updateRequest(await readJson())
      if (body === undefined) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid update conversation route request')))
        return true
      }
      try {
        jsonWrite(response, 200, resultOk(await handlers.update(routeId, body)))
      } catch (error) { writeError(error) }
      return true
    }
    if (request.method === 'DELETE') {
      try {
        jsonWrite(response, 200, resultOk({ removed: await handlers.remove(routeId) }))
      } catch (error) { writeError(error) }
      return true
    }
    jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
    return true
  }
  return false
}
