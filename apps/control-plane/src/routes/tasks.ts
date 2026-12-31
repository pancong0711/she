/** Task lifecycle and submission HTTP routes. */

import type { CancelTaskRequest, ClarifyTaskRequest, GatewayTaskSnapshot, RetryTaskRequest, SubmitTaskRequest, SubmitTaskResponse, TaskDetailView, TaskWaitResultView } from '@she/protocol'
import { sheError } from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import {
  isCancelTaskRequest,
  isClarifyTaskRequest,
  isRetryTaskRequest,
  isSubmitTaskRequest,
  parseBoundedInt,
} from '../http/validation.js'
import type { ControlPlaneAuthContext, RouteContext } from './types.js'

export interface TaskRouteHandlers {
  listTasks(query: { readonly topicId?: string; readonly workspaceId?: string; readonly teamGroupId?: string; readonly agentSessionId?: string; readonly status?: string; readonly limit?: number; readonly offset?: number }): Promise<readonly GatewayTaskSnapshot[]>
  getTask(taskId: string): Promise<TaskDetailView | undefined>
  cancelTask(taskId: string, input: CancelTaskRequest): Promise<TaskDetailView>
  retryTask(taskId: string, input: RetryTaskRequest): Promise<SubmitTaskResponse>
  clarifyTask(taskId: string, input: ClarifyTaskRequest): Promise<TaskDetailView>
  submitTask(input: SubmitTaskRequest): Promise<SubmitTaskResponse>
  /** Optional bounded wait for a task terminal result; wired by the host. */
  waitTask?(
    taskId: string,
    options: { readonly timeoutMs: number; readonly signal?: AbortSignal },
  ): Promise<TaskWaitResultView>
}

export interface TaskRouteOptions {
  readonly auth?: ControlPlaneAuthContext
  /** Required for connector-scoped task result waits; owner requests bypass it. */
  readonly authorizeTask?: (task: GatewayTaskSnapshot) => Promise<boolean> | boolean
}

export async function handleTaskRoutes(
  context: RouteContext,
  handlers: TaskRouteHandlers | undefined,
  options: TaskRouteOptions = {},
): Promise<boolean> {
  const { request, response, url, readJson } = context
  const notConfigured = (): void => {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'task management is not configured')))
  }

  if (url.pathname === '/v1/tasks' && (request.method === 'GET' || request.method === 'POST')) {
    if (handlers === undefined) {
      notConfigured()
      return true
    }
    if (request.method === 'GET') {
      const topicId = url.searchParams.get('topicId') ?? undefined
      const workspaceId = url.searchParams.get('workspaceId') ?? undefined
      const teamGroupId = url.searchParams.get('teamGroupId') ?? undefined
      const agentSessionId = url.searchParams.get('agentSessionId') ?? url.searchParams.get('sessionId') ?? undefined
      const status = url.searchParams.get('status') ?? undefined
      const limit = parseBoundedInt(url.searchParams.get('limit'), 'limit', 200, 1, 500)
      const offset = parseBoundedInt(url.searchParams.get('offset'), 'offset', 0, 0, 100_000)
      jsonWrite(response, 200, resultOk(await handlers.listTasks({
        ...(topicId === undefined ? {} : { topicId }),
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(teamGroupId === undefined ? {} : { teamGroupId }),
        ...(agentSessionId === undefined ? {} : { agentSessionId }),
        ...(status === undefined ? {} : { status }),
        limit,
        offset,
      })))
      return true
    }
    const body = await readJson()
    if (!isSubmitTaskRequest(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid task submit request')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.submitTask(body)))
    } catch (error) {
      const mapped = domainErrorToHttp(error)
      jsonWrite(response, mapped.status, resultErr(mapped.error))
    }
    return true
  }

  const actionMatch = /^\/v1\/tasks\/([^/]+)\/(cancel|retry|clarify)$/.exec(url.pathname)
  if (request.method === 'POST' && actionMatch !== null) {
    if (handlers === undefined) {
      notConfigured()
      return true
    }
    try {
      const taskId = decodeURIComponent(actionMatch[1] ?? '')
      const body = await readJson()
      if (actionMatch[2] === 'cancel') {
        if (!isCancelTaskRequest(body)) {
          jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid cancel task request')))
          return true
        }
        jsonWrite(response, 200, resultOk(await handlers.cancelTask(taskId, body)))
      } else if (actionMatch[2] === 'retry') {
        if (!isRetryTaskRequest(body)) {
          jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid retry task request')))
          return true
        }
        jsonWrite(response, 200, resultOk(await handlers.retryTask(taskId, body)))
      } else {
        if (!isClarifyTaskRequest(body)) {
          jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid clarify task request')))
          return true
        }
        jsonWrite(response, 200, resultOk(await handlers.clarifyTask(taskId, body)))
      }
    } catch (error) {
      const mapped = domainErrorToHttp(error)
      jsonWrite(response, mapped.status, resultErr(mapped.error))
    }
    return true
  }

  const waitMatch = /^\/v1\/tasks\/([^/]+)\/wait$/.exec(url.pathname)
  if (request.method === 'GET' && waitMatch !== null) {
    if (handlers === undefined || handlers.waitTask === undefined) {
      notConfigured()
      return true
    }
    const taskId = decodeURIComponent(waitMatch[1] ?? '')
    try {
      const timeoutMs = parseBoundedInt(url.searchParams.get('timeoutMs'), 'timeoutMs', 30_000, 1, 120_000)
      // Connector tokens must pass task ownership authorization before the
      // server holds a request open. Owner/local callers bypass this check.
      if (options.auth !== undefined && options.auth.kind !== 'owner') {
        const detail = await handlers.getTask(taskId)
        if (detail === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', 'task not found')))
          return true
        }
        const allowed = options.authorizeTask === undefined
          ? false
          : await options.authorizeTask(detail.task)
        if (!allowed) {
          jsonWrite(response, 403, resultErr(sheError('forbidden', 'connector is not authorized to read this task result')))
          return true
        }
      }
      const controller = new AbortController()
      const onClose = (): void => {
        if (!response.writableEnded) controller.abort()
      }
      response.once('close', onClose)
      try {
        const result = await handlers.waitTask(taskId, { timeoutMs, signal: controller.signal })
        response.off('close', onClose)
        if (controller.signal.aborted || response.destroyed) return true
        jsonWrite(response, 200, resultOk(result))
      } catch (error) {
        response.off('close', onClose)
        if (controller.signal.aborted) return true
        throw error
      }
    } catch (error) {
      const mapped = domainErrorToHttp(error)
      if (!response.destroyed) jsonWrite(response, mapped.status, resultErr(mapped.error))
    }
    return true
  }

  const detailMatch = /^\/v1\/tasks\/([^/]+)$/.exec(url.pathname)
  if (request.method === 'GET' && detailMatch !== null) {
    if (handlers === undefined) {
      notConfigured()
      return true
    }
    const task = await handlers.getTask(decodeURIComponent(detailMatch[1] ?? ''))
    if (task === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'task not found')))
    else jsonWrite(response, 200, resultOk(task))
    return true
  }

  return false
}
