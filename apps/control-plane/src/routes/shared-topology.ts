/** Control-plane routes for the shared-folder topology projection and cross-Team shares. */

import type {
  CrossTeamCoordinatorShareRequest,
  CrossTeamCoordinatorShareView,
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
}

export async function handleSharedTopologyRoutes(
  context: RouteContext,
  handlers: SharedTopologyRouteHandlers | undefined,
): Promise<boolean> {
  const { request, response, url, readJson } = context
  const isGet = url.pathname === '/v1/shared-topology'
  const isShare = url.pathname === '/v1/shared-topology/cross-team-share'
  const isRevoke = url.pathname === '/v1/shared-topology/cross-team-revoke'
  if (!isGet && !isShare && !isRevoke) return false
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
  const handler = isShare ? handlers.crossTeamShare : handlers.crossTeamRevoke
  if (handler === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'cross-Team sharing is not configured')))
    return true
  }
  try {
    const body = await readJson()
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'cross-Team share body is required')))
      return true
    }
    const result = await handler(body as unknown as CrossTeamCoordinatorShareRequest)
    jsonWrite(response, 200, resultOk(result))
  } catch (error) {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
  }
  return true
}
