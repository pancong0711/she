/** Control-plane route for the read-only shared-folder topology projection. */

import type { SharedTopologyView } from '@she/protocol'
import { sheError } from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface SharedTopologyRouteHandlers {
  get(): Promise<SharedTopologyView>
}

export async function handleSharedTopologyRoutes(
  context: RouteContext,
  handlers: SharedTopologyRouteHandlers | undefined,
): Promise<boolean> {
  const { request, response, url } = context
  if (url.pathname !== '/v1/shared-topology') return false
  if (request.method !== 'GET') {
    jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
    return true
  }
  if (handlers === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'shared topology is not configured')))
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
