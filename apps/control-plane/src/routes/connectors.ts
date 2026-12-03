/** Read/write API for the SHE connector registry. */

import { sheError } from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { ConnectorRegistryView } from '@she/protocol'
import type { RouteContext } from './types.js'

export interface ConnectorRouteHandlers {
  getRegistry(): ConnectorRegistryView | Promise<ConnectorRegistryView>
  updateRegistry(input: unknown): Promise<ConnectorRegistryView>
}

export async function handleConnectorRoutes(
  context: RouteContext,
  handlers: ConnectorRouteHandlers | undefined,
): Promise<boolean> {
  const { request, response, url, readJson } = context
  if (url.pathname !== '/v1/connectors') return false
  if (handlers === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'connector registry is not configured')))
    return true
  }
  if (request.method === 'GET') {
    jsonWrite(response, 200, resultOk(await handlers.getRegistry()))
    return true
  }
  if (request.method === 'PUT') {
    try {
      jsonWrite(response, 200, resultOk(await handlers.updateRegistry(await readJson())))
    } catch (error) {
      const mapped = domainErrorToHttp(error)
      jsonWrite(response, mapped.status, resultErr(mapped.error))
    }
    return true
  }
  jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
  return true
}
