/** Schedule management HTTP routes. */

import type {
  CreateScheduleRequest,
  ScheduleDetailView,
  ScheduleRunView,
  ScheduleView,
  UpdateScheduleRequest,
} from '@she/protocol'
import { sheError } from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import { isCreateScheduleRequest, isUpdateScheduleRequest, parseBoundedInt } from '../http/validation.js'
import type { RouteContext } from './types.js'

export interface ScheduleRouteHandlers {
  listSchedules(query: {
    readonly topicId?: string
    readonly workspaceId?: string
    readonly teamGroupId?: string
    readonly status?: string
    readonly limit?: number
    readonly offset?: number
  }): Promise<readonly ScheduleView[]>
  getSchedule(scheduleId: string): Promise<ScheduleDetailView | undefined>
  createSchedule(input: CreateScheduleRequest): Promise<ScheduleDetailView>
  updateSchedule(scheduleId: string, input: UpdateScheduleRequest): Promise<ScheduleDetailView>
  pauseSchedule(scheduleId: string): Promise<ScheduleDetailView>
  resumeSchedule(scheduleId: string): Promise<ScheduleDetailView>
  runScheduleNow(scheduleId: string): Promise<ScheduleDetailView>
  listScheduleRuns(scheduleId: string): Promise<readonly ScheduleRunView[]>
}

export async function handleScheduleRoutes(context: RouteContext, handlers: ScheduleRouteHandlers | undefined): Promise<boolean> {
  const { request, response, url, readJson } = context
  const notConfigured = (): void => {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'schedule management is not configured')))
  }

  if (url.pathname === '/v1/schedules' && (request.method === 'GET' || request.method === 'POST')) {
    if (handlers === undefined) {
      notConfigured()
      return true
    }
    if (request.method === 'GET') {
      const topicId = url.searchParams.get('topicId')?.trim() || undefined
      const workspaceId = url.searchParams.get('workspaceId')?.trim() || undefined
      const teamGroupId = url.searchParams.get('teamGroupId')?.trim() || undefined
      const status = url.searchParams.get('status') ?? undefined
      const limit = parseBoundedInt(url.searchParams.get('limit'), 'limit', 100, 1, 500)
      const offset = parseBoundedInt(url.searchParams.get('offset'), 'offset', 0, 0, 100_000)
      jsonWrite(response, 200, resultOk(await handlers.listSchedules({
        ...(topicId === undefined ? {} : { topicId }),
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(teamGroupId === undefined ? {} : { teamGroupId }),
        ...(status === undefined ? {} : { status }),
        limit,
        offset,
      })))
      return true
    }
    const body = await readJson()
    if (!isCreateScheduleRequest(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid create schedule request')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.createSchedule(body)))
    } catch (error) {
      const mapped = domainErrorToHttp(error)
      jsonWrite(response, mapped.status, resultErr(mapped.error))
    }
    return true
  }

  const actionMatch = /^\/v1\/schedules\/([^/]+)\/(pause|resume|run-now)$/.exec(url.pathname)
  if (request.method === 'POST' && actionMatch !== null) {
    if (handlers === undefined) {
      notConfigured()
      return true
    }
    try {
      const scheduleId = decodeURIComponent(actionMatch[1] ?? '')
      const action = actionMatch[2]
      const value = action === 'pause'
        ? await handlers.pauseSchedule(scheduleId)
        : action === 'resume'
          ? await handlers.resumeSchedule(scheduleId)
          : await handlers.runScheduleNow(scheduleId)
      jsonWrite(response, 200, resultOk(value))
    } catch (error) {
      const mapped = domainErrorToHttp(error)
      jsonWrite(response, mapped.status, resultErr(mapped.error))
    }
    return true
  }

  const runsMatch = /^\/v1\/schedules\/([^/]+)\/runs$/.exec(url.pathname)
  if (request.method === 'GET' && runsMatch !== null) {
    if (handlers === undefined) {
      notConfigured()
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.listScheduleRuns(decodeURIComponent(runsMatch[1] ?? ''))))
    } catch (error) {
      const mapped = domainErrorToHttp(error)
      jsonWrite(response, mapped.status, resultErr(mapped.error))
    }
    return true
  }

  const detailMatch = /^\/v1\/schedules\/([^/]+)$/.exec(url.pathname)
  if ((request.method === 'GET' || request.method === 'PATCH') && detailMatch !== null) {
    if (handlers === undefined) {
      notConfigured()
      return true
    }
    const scheduleId = decodeURIComponent(detailMatch[1] ?? '')
    if (request.method === 'GET') {
      const schedule = await handlers.getSchedule(scheduleId)
      if (schedule === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'schedule not found')))
      else jsonWrite(response, 200, resultOk(schedule))
      return true
    }
    const body = await readJson()
    if (!isUpdateScheduleRequest(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid update schedule request')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.updateSchedule(scheduleId, body)))
    } catch (error) {
      const mapped = domainErrorToHttp(error)
      jsonWrite(response, mapped.status, resultErr(mapped.error))
    }
    return true
  }

  return false
}
