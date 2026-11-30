/** Event inspector API domain. */

import type { EventInspectorPageView } from '@she/protocol'
import { getResult } from './http.js'

export type { EventInspectorItemView, EventInspectorPageView } from '@she/protocol'

export async function loadEventInspector(query: {
  readonly aggregateType?: string
  readonly aggregateId?: string
  readonly cursor?: string
  readonly limit?: number
} = {}, signal?: AbortSignal): Promise<EventInspectorPageView> {
  const params = new URLSearchParams()
  if (query.aggregateType !== undefined && query.aggregateType !== '') params.set('aggregateType', query.aggregateType)
  if (query.aggregateId !== undefined && query.aggregateId !== '') params.set('aggregateId', query.aggregateId)
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', query.cursor)
  if (query.limit !== undefined) params.set('limit', String(query.limit))
  const suffix = params.size === 0 ? '' : `?${params.toString()}`
  return await getResult<EventInspectorPageView>(`/v1/admin/events${suffix}`, signal)
}
