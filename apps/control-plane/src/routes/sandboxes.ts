/** Control-plane routes for sandbox settings and batch lifecycle operations. */

import type {
  SandboxApplySettingsRequest,
  SandboxApplySettingsResult,
  SandboxBatchLifecycleRequest,
  SandboxBatchLifecycleResult,
  SandboxNetworkMigrationRequest,
  SandboxNetworkMigrationResult,
} from '@she/protocol'
import { sheError } from '@she/protocol'
import { ControlPlaneHttpError, domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface SandboxRouteHandlers {
  batchLifecycle(input: SandboxBatchLifecycleRequest): Promise<SandboxBatchLifecycleResult>
  applySettings?(sandboxName: string, input: SandboxApplySettingsRequest): Promise<SandboxApplySettingsResult>
  migrateNetwork?(sandboxName: string, input: SandboxNetworkMigrationRequest): Promise<SandboxNetworkMigrationResult>
}

export async function handleSandboxRoutes(
  context: RouteContext,
  handlers: SandboxRouteHandlers | undefined,
): Promise<boolean> {
  const { request, response, url, readJson } = context
  const applyMatch = /^\/v1\/sandboxes\/([^/]+)\/apply-settings$/.exec(url.pathname)
  const migrateMatch = /^\/v1\/sandboxes\/([^/]+)\/network-migrate$/.exec(url.pathname)
  if (url.pathname !== '/v1/sandboxes/batch-lifecycle' && applyMatch === null && migrateMatch === null) return false
  if (request.method !== 'POST') {
    jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
    return true
  }
  if (handlers === undefined
    || (url.pathname === '/v1/sandboxes/batch-lifecycle' && handlers.batchLifecycle === undefined)
    || (applyMatch !== null && handlers.applySettings === undefined)
    || (migrateMatch !== null && handlers.migrateNetwork === undefined)) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'sandbox lifecycle is not configured')))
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
    jsonWrite(response, 400, resultErr(sheError('invalid_request', 'sandbox lifecycle request body is required')))
    return true
  }
  try {
    if (applyMatch !== null) {
      const sandboxName = decodeURIComponent(applyMatch[1] ?? '')
      const result = await handlers.applySettings!(sandboxName, body as unknown as SandboxApplySettingsRequest)
      jsonWrite(response, 200, resultOk(result))
    } else if (migrateMatch !== null) {
      const sandboxName = decodeURIComponent(migrateMatch[1] ?? '')
      const result = await handlers.migrateNetwork!(sandboxName, body as unknown as SandboxNetworkMigrationRequest)
      jsonWrite(response, 200, resultOk(result))
    } else {
      const result = await handlers.batchLifecycle(body as unknown as SandboxBatchLifecycleRequest)
      jsonWrite(response, 200, resultOk(result))
    }
  } catch (error) {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
  }
  return true
}
