/** Read/write HTTP routes for conversation -> secretary agent routing. */

import { sheError } from '@she/protocol'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { SecretaryRoutesConfig } from '../secretary-routing.js'
import type { RouteContext } from './types.js'

export interface SecretaryRouteHandlers {
  getRoutes(): SecretaryRoutesConfig | Promise<SecretaryRoutesConfig>
  updateRoutes(input: unknown): Promise<SecretaryRoutesConfig>
}

export async function handleSecretaryRouteRoutes(
  context: RouteContext,
  handlers: SecretaryRouteHandlers | undefined,
): Promise<boolean> {
  const { request, response, url, readJson } = context
  if (url.pathname !== '/v1/secretary-routes') return false
  if (handlers === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'secretary routes are not configured')))
    return true
  }
  if (request.method === 'GET') {
    jsonWrite(response, 200, resultOk(await handlers.getRoutes()))
    return true
  }
  if (request.method === 'PUT') {
    try {
      const next = await handlers.updateRoutes(await readJson())
      jsonWrite(response, 200, resultOk(next))
    } catch (error) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', error instanceof Error ? error.message : String(error))))
    }
    return true
  }
  jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
  return true
}
