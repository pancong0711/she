/** Read-only Communication Log API for PWA/audit surfaces. */

import { sheError } from '@she/protocol'
import type { CommunicationMessageView } from '@she/protocol'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface CommunicationListQueryView {
  readonly recipientAgentId?: string
  readonly taskId?: string
  readonly topicId?: string
  readonly state?: string
  readonly limit: number
}

export interface CommunicationRouteHandlers {
  list(query: CommunicationListQueryView): Promise<readonly CommunicationMessageView[]> | readonly CommunicationMessageView[]
}

export async function handleCommunicationRoutes(
  context: RouteContext,
  handlers: CommunicationRouteHandlers | undefined,
): Promise<boolean> {
  const { request, response, url } = context
  if (url.pathname !== '/v1/communications') return false
  if (handlers === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'communication log is not configured')))
    return true
  }
  if (request.method !== 'GET') {
    jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
    return true
  }
  const limitRaw = url.searchParams.get('limit')
  const limit = limitRaw === null ? 100 : Number(limitRaw)
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    jsonWrite(response, 400, resultErr(sheError('invalid_request', 'limit must be between 1 and 500')))
    return true
  }
  const recipientAgentId = url.searchParams.get('recipientAgentId')?.trim() || undefined
  const taskId = url.searchParams.get('taskId')?.trim() || undefined
  const topicId = url.searchParams.get('topicId')?.trim() || undefined
  const state = url.searchParams.get('state')?.trim() || undefined
  jsonWrite(response, 200, resultOk(await handlers.list({ limit, ...(recipientAgentId === undefined ? {} : { recipientAgentId }), ...(taskId === undefined ? {} : { taskId }), ...(topicId === undefined ? {} : { topicId }), ...(state === undefined ? {} : { state }) })))
  return true
}
