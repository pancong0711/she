/** Control-plane routes for the shared-folder topology projection and cross-Team shares. */

import type {
  CrossTeamCoordinatorShareRequest,
  CrossTeamCoordinatorShareView,
  SharedTopologyApplyRequest,
  SharedTopologyApplyResult,
  SharedTopologyView,
} from '@she/protocol'
import { sheError } from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface SharedTopologyRouteHandlers {
  get(): Promise<SharedTopologyView>
  crossTeamShare?(input: CrossTeamCoordinatorShareRequest): Promise<CrossTeamCoordinatorShareView>
  crossTeamRevoke?(input: CrossTeamCoordinatorShareRequest): Promise<CrossTeamCoordinatorShareView>
  apply?(input: SharedTopologyApplyRequest): Promise<SharedTopologyApplyResult>
}

export async function handleSharedTopologyRoutes(
  context: RouteContext,
  handlers: SharedTopologyRouteHandlers | undefined,
): Promise<boolean> {
  const { request, response, url, readJson } = context
  const isGet = url.pathname === '/v1/shared-topology'
  const isShare = url.pathname === '/v1/shared-topology/cross-team-share'
  const isRevoke = url.pathname === '/v1/shared-topology/cross-team-revoke'
  const isApply = url.pathname === '/v1/shared-topology/apply'
  if (!isGet && !isShare && !isRevoke && !isApply) return false
  if (handlers === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'shared topology is not configured')))
    return true
  }
  if (isGet) {
    if (request.method !== 'GET') {
      jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.get()))
    } catch (error) {
      const mapped = domainErrorToHttp(error)
      jsonWrite(response, mapped.status, resultErr(mapped.error))
    }
    return true
  }
  if (request.method !== 'POST') {
    jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
    return true
  }
  if (isShare && handlers.crossTeamShare === undefined
    || isRevoke && handlers.crossTeamRevoke === undefined
    || isApply && handlers.apply === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'shared topology operation is not configured')))
    return true
  }
  try {
    const body = await readJson()
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'shared topology request body is required')))
      return true
    }
    if (isShare) {
      jsonWrite(response, 200, resultOk(await handlers.crossTeamShare!(body as unknown as CrossTeamCoordinatorShareRequest)))
    } else if (isRevoke) {
      jsonWrite(response, 200, resultOk(await handlers.crossTeamRevoke!(body as unknown as CrossTeamCoordinatorShareRequest)))
    } else {
      jsonWrite(response, 200, resultOk(await handlers.apply!(body as unknown as SharedTopologyApplyRequest)))
    }
  } catch (error) {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
  }
  return true
}
