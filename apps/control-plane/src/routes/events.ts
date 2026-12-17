/** Raw persisted event inspection route for diagnostics. */

import type { EventStore } from '@she/core'
import type { EventInspectorPageView } from '@she/protocol'
import { sheError } from '@she/protocol'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import { parseBoundedInt } from '../http/validation.js'
import type { RouteContext } from './types.js'

export async function handleEventInspectorRoutes(context: RouteContext, eventStore: EventStore): Promise<boolean> {
  const { request, response, url } = context
  if (request.method !== 'GET' || url.pathname !== '/v1/admin/events') return false
  const aggregateType = url.searchParams.get('aggregateType')?.trim() || undefined
  const aggregateId = url.searchParams.get('aggregateId')?.trim() || undefined
  const cursor = url.searchParams.get('cursor')?.trim() || null
  const limit = parseBoundedInt(url.searchParams.get('limit'), 'limit', 100, 1, 500)
  if ((aggregateType === undefined) !== (aggregateId === undefined)) {
    jsonWrite(response, 400, resultErr(sheError('invalid_request', 'aggregateType and aggregateId must be provided together')))
    return true
  }
  if (aggregateType !== undefined && aggregateId !== undefined) {
    const page = eventStore.listByAggregatePage !== undefined
      ? await eventStore.listByAggregatePage(aggregateType, aggregateId, cursor, limit)
      : await eventStore.listByAggregate(aggregateType, aggregateId, limit).then(stored => ({
          events: stored,
          nextCursor: stored.at(-1)?.cursor ?? cursor,
          hasMore: false,
        }))
    const events = page.events.map(item => ({
      eventId: item.event.eventId,
      cursor: item.cursor,
      sequence: item.sequence,
      aggregateType: item.event.aggregateType,
      aggregateId: item.event.aggregateId,
      type: item.event.type,
      occurredAt: item.event.occurredAt,
      payload: item.event.payload,
    }))
    const result: EventInspectorPageView = { events, nextCursor: page.nextCursor, hasMore: page.hasMore }
    jsonWrite(response, 200, resultOk(result))
    return true
  }
  const page = await eventStore.readAfter(cursor, limit)
  jsonWrite(response, 200, resultOk({
    events: page.events.map(item => ({
      eventId: item.event.eventId,
      cursor: item.cursor,
      sequence: item.sequence,
      aggregateType: item.event.aggregateType,
      aggregateId: item.event.aggregateId,
      type: item.event.type,
      occurredAt: item.event.occurredAt,
      payload: item.event.payload,
    })),
    nextCursor: page.nextCursor,
    hasMore: page.hasMore,
  } satisfies EventInspectorPageView))
  return true
}
