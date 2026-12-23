/** WorkTask result-list HTTP routes. */

import type { ExecuteWorkTaskRequest, ExecuteWorkTaskResponse, WorkTaskResultItemView, WorkTaskStatusView, WorkTaskView } from '@she/protocol'
import { sheError } from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface WorkTaskRouteHandlers {
  listWorkTaskResults(query: {
    readonly topicId?: string
    readonly workspaceId?: string
    readonly teamGroupId?: string
    readonly query?: string
    readonly statuses?: readonly WorkTaskStatusView[]
    readonly includeChildTasks?: boolean
  }): Promise<readonly WorkTaskResultItemView[]>
  updateResult(taskId: string, input: {
    readonly status?: WorkTaskStatusView
    readonly resultSummary?: string
    readonly artifactCount?: number
  }): Promise<WorkTaskView>
  execute(taskId: string, input: ExecuteWorkTaskRequest): Promise<ExecuteWorkTaskResponse>
}

function isExecuteInput(value: unknown): value is ExecuteWorkTaskRequest {
  if (typeof value !== 'object' || value === null) return false
  const input = value as Partial<ExecuteWorkTaskRequest>
  return (input.request === undefined || typeof input.request === 'string')
    && (input.agentId === undefined || typeof input.agentId === 'string')
    && (input.sessionMode === undefined || input.sessionMode === 'new' || input.sessionMode === 'reuse' || input.sessionMode === 'resume')
    && (input.idempotencyKey === undefined || typeof input.idempotencyKey === 'string')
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
  const executeMatch = /^\/v1\/work-tasks\/([^/]+)\/execute$/.exec(url.pathname)
  if (request.method === 'POST' && executeMatch !== null) {
    if (handlers === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'work task execution is not configured')))
      return true
    }
    const body = await context.readJson()
    if (!isExecuteInput(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid WorkTask execution request')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.execute(decodeURIComponent(executeMatch[1] ?? ''), body)))
    } catch (error) {
      const mapped = domainErrorToHttp(error)
      jsonWrite(response, mapped.status, resultErr(mapped.error))
    }
    return true
  }

  const taskMatch = /^\/v1\/work-tasks\/([^/]+)$/.exec(url.pathname)
  if (request.method === 'PATCH' && taskMatch !== null) {
    if (handlers === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'work task result management is not configured')))
      return true
    }
    const body = await context.readJson()
    if (typeof body !== 'object' || body === null) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid work task result request')))
      return true
    }
    const input = body as { readonly status?: unknown; readonly resultSummary?: unknown; readonly artifactCount?: unknown }
    if ((input.status !== undefined && !WORK_TASK_STATUSES.has(input.status as WorkTaskStatusView))
      || (input.resultSummary !== undefined && typeof input.resultSummary !== 'string')
      || (input.artifactCount !== undefined && typeof input.artifactCount !== 'number')) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid work task result request')))
      return true
    }
    try {
      const taskId = decodeURIComponent(taskMatch[1] ?? '')
      jsonWrite(response, 200, resultOk(await handlers.updateResult(taskId, input as {
        readonly status?: WorkTaskStatusView
        readonly resultSummary?: string
        readonly artifactCount?: number
      })))
    } catch (error) {
      const mapped = domainErrorToHttp(error)
      jsonWrite(response, mapped.status, resultErr(mapped.error))
    }
    return true
  }

  if (request.method !== 'GET' || url.pathname !== '/v1/work-tasks') return false
  if (handlers === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'work task result management is not configured')))
    return true
  }
  const topicId = url.searchParams.get('topicId')?.trim() || undefined
  const workspaceId = url.searchParams.get('workspaceId')?.trim() || undefined
  const teamGroupId = url.searchParams.get('teamGroupId')?.trim() || undefined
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
      ...(topicId === undefined ? {} : { topicId }),
      ...(workspaceId === undefined ? {} : { workspaceId }),
      ...(teamGroupId === undefined ? {} : { teamGroupId }),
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
