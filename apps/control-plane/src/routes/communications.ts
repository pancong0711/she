/** Communication Log read and delivery lifecycle API. */

import { sheError } from '@she/protocol'
import type {
  CommunicationDeliveryStatusView,
  CommunicationMessageDetailView,
  CommunicationMessageView,
  CommunicationMetricsView,
  CommunicationPageView,
  DeferredCommunicationStatusView,
} from '@she/protocol'
import type { CommunicationMessage } from '@she/core'
import { communicationDetailView, communicationView } from '../communication-view.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface CommunicationListQueryView {
  readonly recipientAgentId?: string
  readonly recipientGroupId?: string
  readonly taskId?: string
  readonly topicId?: string
  readonly state?: string
  readonly limit: number
  readonly offset?: number
}

export interface CommunicationRouteHandlers {
  list(query: CommunicationListQueryView): Promise<readonly CommunicationMessageView[]> | readonly CommunicationMessageView[]
  get(id: string): Promise<CommunicationMessageDetailView | undefined>
  claim(input: { readonly recipientAgentId: string; readonly limit: number }): Promise<readonly CommunicationMessage[]>
  deliver(id: string): Promise<CommunicationMessage>
  ack(id: string): Promise<CommunicationMessage>
  fail(id: string, input: { readonly error: string; readonly retryable?: boolean }): Promise<CommunicationMessage>
  retry(id: string): Promise<CommunicationMessage>
  deferredStatus?(): Promise<DeferredCommunicationStatusView> | DeferredCommunicationStatusView
  deliveryStatus?(): Promise<CommunicationDeliveryStatusView> | CommunicationDeliveryStatusView
  metrics?(query: { readonly limit: number }): Promise<CommunicationMetricsView> | CommunicationMetricsView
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

  const communicationFilters = (): Omit<CommunicationListQueryView, 'limit' | 'offset'> => {
    const recipientAgentId = url.searchParams.get('recipientAgentId')?.trim() || undefined
    const recipientGroupId = url.searchParams.get('recipientGroupId')?.trim() || undefined
    const taskId = url.searchParams.get('taskId')?.trim() || undefined
    const topicId = url.searchParams.get('topicId')?.trim() || undefined
    const state = url.searchParams.get('state')?.trim() || undefined
    return {
      ...(recipientAgentId === undefined ? {} : { recipientAgentId }),
      ...(recipientGroupId === undefined ? {} : { recipientGroupId }),
      ...(taskId === undefined ? {} : { taskId }),
      ...(topicId === undefined ? {} : { topicId }),
      ...(state === undefined ? {} : { state }),
    }
  }

  const listOffset = (): number | undefined => {
    const raw = url.searchParams.get('offset')
    if (raw === null) return 0
    const trimmed = raw.trim()
    if (trimmed === '') return undefined
    const parsed = Number(trimmed)
    return Number.isInteger(parsed) && parsed >= 0 && parsed <= 100_000 ? parsed : undefined
  }

  if (url.pathname === '/v1/communications/page') {
    if (request.method !== 'GET') {
      jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
      return true
    }
    const limit = boundedLimit(url.searchParams.get('limit'), 100)
    if (limit === undefined) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'limit must be between 1 and 500')))
      return true
    }
    const offset = listOffset()
    if (offset === undefined) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'offset must be between 0 and 100000')))
      return true
    }
    // Request one extra row to distinguish a full page from the final page
    // without a separate COUNT query.
    const rows = await handlers.list({ ...communicationFilters(), limit: limit + 1, offset })
    const hasMore = rows.length > limit
    const messages = hasMore ? rows.slice(0, limit) : rows
    jsonWrite(response, 200, resultOk({
      messages,
      hasMore,
      nextOffset: hasMore ? offset + limit : null,
    } satisfies CommunicationPageView))
    return true
  }

  if (url.pathname === '/v1/communications' && request.method === 'GET') {
    const limit = boundedLimit(url.searchParams.get('limit'), 100)
    if (limit === undefined) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'limit must be between 1 and 500')))
      return true
    }
    const offset = listOffset()
    if (offset === undefined) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'offset must be between 0 and 100000')))
      return true
    }
    jsonWrite(response, 200, resultOk(await handlers.list({
      ...communicationFilters(),
      limit,
      offset,
    })))
    return true
  }

  if (url.pathname === '/v1/communications/deferred/status' && request.method === 'GET') {
    if (handlers.deferredStatus === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'deferred communication status is not configured')))
      return true
    }
    jsonWrite(response, 200, resultOk(await handlers.deferredStatus()))
    return true
  }

  if (url.pathname === '/v1/communications/delivery/status' && request.method === 'GET') {
    if (handlers.deliveryStatus === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'mailbox delivery status is not configured')))
      return true
    }
    jsonWrite(response, 200, resultOk(await handlers.deliveryStatus()))
    return true
  }

  if (url.pathname === '/v1/communications/metrics' && request.method === 'GET') {
    if (handlers.metrics === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'communication metrics are not configured')))
      return true
    }
    const rawLimit = url.searchParams.get('limit')
    let limit = 10
    if (rawLimit !== null) {
      const parsed = Number(rawLimit)
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 50) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'limit must be between 1 and 50')))
        return true
      }
      limit = parsed
    }
    jsonWrite(response, 200, resultOk(await handlers.metrics({ limit })))
    return true
  }

  // Reserve `/claim` before the generic `/:id` detail route so GET cannot be
  // interpreted as a communication id and non-POST methods get an explicit 405.
  if (url.pathname === '/v1/communications/claim') {
    if (request.method !== 'POST') {
      jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
      return true
    }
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

  const detailMatch = /^\/v1\/communications\/([^/]+)$/.exec(url.pathname)
  if (detailMatch !== null && request.method === 'GET') {
    const id = decodeURIComponent(detailMatch[1] ?? '')
    try {
      const message = await handlers.get(id)
      if (message === undefined) {
        jsonWrite(response, 404, resultErr(sheError('not_found', `communication not found: ${id}`)))
      } else {
        jsonWrite(response, 200, resultOk(message))
      }
    } catch (error) {
      jsonWrite(response, 409, resultErr(sheError('conflict', error instanceof Error ? error.message : String(error))))
    }
    return true
  }

  const actionMatch = /^\/v1\/communications\/([^/]+)\/(deliver|ack|fail|requeue)$/.exec(url.pathname)
  if (actionMatch !== null && request.method === 'POST') {
    const id = decodeURIComponent(actionMatch[1] ?? '')
    try {
      if (actionMatch[2] === 'requeue') {
        jsonWrite(response, 200, resultOk(communicationView(await handlers.retry(id))))
      } else if (actionMatch[2] === 'fail') {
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
