/** Communication Log read and delivery lifecycle API. */

import { sheError } from '@she/protocol'
import type { CommunicationMessageView } from '@she/protocol'
import type { CommunicationMessage } from '@she/core'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface CommunicationListQueryView {
  readonly recipientAgentId?: string
  readonly recipientGroupId?: string
  readonly taskId?: string
  readonly topicId?: string
  readonly state?: string
  readonly limit: number
}

export interface CommunicationRouteHandlers {
  list(query: CommunicationListQueryView): Promise<readonly CommunicationMessageView[]> | readonly CommunicationMessageView[]
  claim(input: { readonly recipientAgentId: string; readonly limit: number }): Promise<readonly CommunicationMessage[]>
  deliver(id: string): Promise<CommunicationMessage>
  ack(id: string): Promise<CommunicationMessage>
  fail(id: string, input: { readonly error: string; readonly retryable?: boolean }): Promise<CommunicationMessage>
}

function communicationView(message: CommunicationMessage): CommunicationMessageView {
  return {
    id: message.id,
    kind: message.kind,
    deliveryClass: message.deliveryClass,
    state: message.state,
    priority: message.priority,
    createdAt: message.createdAt,
    ...(message.correlation.taskId === undefined ? {} : { taskId: message.correlation.taskId }),
    ...(message.correlation.topicId === undefined ? {} : { topicId: message.correlation.topicId }),
    ...(message.sender.agentId === undefined ? {} : { senderAgentId: message.sender.agentId }),
    ...(message.recipient.agentId === undefined ? {} : { recipientAgentId: message.recipient.agentId }),
    ...(message.recipient.groupId === undefined ? {} : { recipientGroupId: message.recipient.groupId }),
    ...(message.payload.type === 'text'
      ? { summary: message.payload.text.slice(0, 500) }
      : message.payload.type === 'task-report'
        ? { summary: message.payload.summary.slice(0, 500) }
        : { summary: JSON.stringify(message.payload.json).slice(0, 500) }),
  }
}

function boundedLimit(raw: string | null, fallback: number): number | undefined {
  if (raw === null) return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1 || value > 500) return undefined
  return value
}

export async function handleCommunicationRoutes(
  context: RouteContext,
  handlers: CommunicationRouteHandlers | undefined,
): Promise<boolean> {
  const { request, response, url, readJson } = context
  if (!url.pathname.startsWith('/v1/communications')) return false
  if (handlers === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'communication log is not configured')))
    return true
  }

  if (url.pathname === '/v1/communications' && request.method === 'GET') {
    const limit = boundedLimit(url.searchParams.get('limit'), 100)
    if (limit === undefined) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'limit must be between 1 and 500')))
      return true
    }
    const recipientAgentId = url.searchParams.get('recipientAgentId')?.trim() || undefined
    const recipientGroupId = url.searchParams.get('recipientGroupId')?.trim() || undefined
    const taskId = url.searchParams.get('taskId')?.trim() || undefined
    const topicId = url.searchParams.get('topicId')?.trim() || undefined
    const state = url.searchParams.get('state')?.trim() || undefined
    jsonWrite(response, 200, resultOk(await handlers.list({
      limit,
      ...(recipientAgentId === undefined ? {} : { recipientAgentId }),
      ...(recipientGroupId === undefined ? {} : { recipientGroupId }),
      ...(taskId === undefined ? {} : { taskId }),
      ...(topicId === undefined ? {} : { topicId }),
      ...(state === undefined ? {} : { state }),
    })))
    return true
  }

  if (url.pathname === '/v1/communications/claim' && request.method === 'POST') {
    const body = await readJson() as unknown
    if (typeof body !== 'object' || body === null || Array.isArray(body)
      || typeof (body as { recipientAgentId?: unknown }).recipientAgentId !== 'string'
      || ((body as { recipientAgentId: string }).recipientAgentId.trim() === '')) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'recipientAgentId is required')))
      return true
    }
    const rawLimit = (body as { limit?: unknown }).limit
    const limit = typeof rawLimit === 'number' && Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 500 ? rawLimit : 20
    const claimed = await handlers.claim({ recipientAgentId: (body as { recipientAgentId: string }).recipientAgentId.trim(), limit })
    jsonWrite(response, 200, resultOk(claimed.map(communicationView)))
    return true
  }

  const actionMatch = /^\/v1\/communications\/([^/]+)\/(deliver|ack|fail)$/.exec(url.pathname)
  if (actionMatch !== null && request.method === 'POST') {
    const id = decodeURIComponent(actionMatch[1] ?? '')
    try {
      if (actionMatch[2] === 'fail') {
        const body = await readJson() as unknown
        const error = typeof (body as { error?: unknown })?.error === 'string' ? (body as { error: string }).error.trim() : ''
        if (error === '') {
          jsonWrite(response, 400, resultErr(sheError('invalid_request', 'error is required')))
          return true
        }
        const retryable = (body as { retryable?: unknown }).retryable
        if (retryable !== undefined && typeof retryable !== 'boolean') {
          jsonWrite(response, 400, resultErr(sheError('invalid_request', 'retryable must be a boolean')))
          return true
        }
        jsonWrite(response, 200, resultOk(communicationView(await handlers.fail(id, { error, ...(retryable === undefined ? {} : { retryable }) }))))
      } else if (actionMatch[2] === 'deliver') {
        jsonWrite(response, 200, resultOk(communicationView(await handlers.deliver(id))))
      } else {
        jsonWrite(response, 200, resultOk(communicationView(await handlers.ack(id))))
      }
    } catch (error) {
      jsonWrite(response, 409, resultErr(sheError('conflict', error instanceof Error ? error.message : String(error))))
    }
    return true
  }

  jsonWrite(response, 404, resultErr(sheError('not_found', 'communication endpoint not found')))
  return true
}
