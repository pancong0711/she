/** Control-plane routes for batch sandbox lifecycle operations. */

import type { SandboxBatchLifecycleRequest, SandboxBatchLifecycleResult } from '@she/protocol'
import { sheError } from '@she/protocol'
import { ControlPlaneHttpError, domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface SandboxRouteHandlers {
  batchLifecycle(input: SandboxBatchLifecycleRequest): Promise<SandboxBatchLifecycleResult>
}

export async function handleSandboxRoutes(
  context: RouteContext,
  handlers: SandboxRouteHandlers | undefined,
): Promise<boolean> {
  const { request, response, url, readJson } = context
  if (url.pathname !== '/v1/sandboxes/batch-lifecycle') return false
  if (request.method !== 'POST') {
    jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
    return true
  }
  if (handlers === undefined || handlers.batchLifecycle === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'sandbox batch lifecycle is not configured')))
    return true
  }
  let body: unknown
  try {
    body = await readJson()
  } catch (error) {
    const mapped = error instanceof ControlPlaneHttpError
      ? { status: error.status, error: error.error }
      : domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
    return true
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    jsonWrite(response, 400, resultErr(sheError('invalid_request', 'batch lifecycle request body is required')))
    return true
  }
  try {
    const result = await handlers.batchLifecycle(body as unknown as SandboxBatchLifecycleRequest)
    jsonWrite(response, 200, resultOk(result))
  } catch (error) {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
  }
  return true
}
