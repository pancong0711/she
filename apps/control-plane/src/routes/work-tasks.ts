/** WorkTask result-list HTTP routes. */

import type { WorkTaskResultItemView, WorkTaskStatusView } from '@she/protocol'
import { sheError } from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface WorkTaskRouteHandlers {
  listWorkTaskResults(query: {
    readonly topicId: string
    readonly query?: string
    readonly statuses?: readonly WorkTaskStatusView[]
    readonly includeChildTasks?: boolean
  }): Promise<readonly WorkTaskResultItemView[]>
}

const WORK_TASK_STATUSES = new Set<WorkTaskStatusView>([
  'approved',
  'queued',
  'running',
  'needs_attention',
  'succeeded',
  'failed',
  'cancelled',
])

function parseBoolean(value: string | null): boolean {
  return value === '1' || value === 'true'
}

export async function handleWorkTaskRoutes(context: RouteContext, handlers: WorkTaskRouteHandlers | undefined): Promise<boolean> {
  const { request, response, url } = context
  if (request.method !== 'GET' || url.pathname !== '/v1/work-tasks') return false
  if (handlers === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'work task result management is not configured')))
    return true
  }
  const topicId = url.searchParams.get('topicId')?.trim() || ''
  if (topicId === '') {
    jsonWrite(response, 400, resultErr(sheError('invalid_request', 'topicId is required')))
    return true
  }
  const statuses = url.searchParams.getAll('status')
    .flatMap(value => value.split(','))
    .map(value => value.trim())
    .filter(value => value !== '')
  const invalid = statuses.find(status => !WORK_TASK_STATUSES.has(status as WorkTaskStatusView))
  if (invalid !== undefined) {
    jsonWrite(response, 400, resultErr(sheError('invalid_request', `invalid work task status: ${invalid}`)))
    return true
  }
  const query = url.searchParams.get('query')?.trim() || undefined
  try {
    jsonWrite(response, 200, resultOk(await handlers.listWorkTaskResults({
      topicId,
      ...(query === undefined ? {} : { query }),
      ...(statuses.length === 0 ? {} : { statuses: statuses as readonly WorkTaskStatusView[] }),
      includeChildTasks: parseBoolean(url.searchParams.get('includeChildTasks')),
    })))
  } catch (error) {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
  }
  return true
}
