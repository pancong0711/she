/** Worker task-data lifecycle lease read/manual-cleanup API. */

import { sheError } from '@she/protocol'
import type { WorkerDataLeaseView } from '@she/protocol'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface WorkerDataRouteHandlers {
  listLeases(): Promise<readonly WorkerDataLeaseView[]> | readonly WorkerDataLeaseView[]
  reapLease(id: string): Promise<WorkerDataLeaseView>
  status?(): Promise<unknown> | unknown
}

export async function handleWorkerDataRoutes(
  context: RouteContext,
  handlers: WorkerDataRouteHandlers | undefined,
): Promise<boolean> {
  const { request, response, url } = context
  if (!url.pathname.startsWith('/v1/worker-data-leases')) return false
  if (handlers === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'worker data lifecycle management is not configured')))
    return true
  }
  if (request.method === 'GET' && url.pathname === '/v1/worker-data-leases') {
    jsonWrite(response, 200, resultOk(await handlers.listLeases()))
    return true
  }
  if (request.method === 'GET' && url.pathname === '/v1/worker-data-leases/status' && handlers.status !== undefined) {
    jsonWrite(response, 200, resultOk(await handlers.status()))
    return true
  }
  const reapMatch = /^\/v1\/worker-data-leases\/([^/]+)\/reap$/.exec(url.pathname)
  if (request.method === 'POST' && reapMatch !== null) {
    try {
      jsonWrite(response, 200, resultOk(await handlers.reapLease(decodeURIComponent(reapMatch[1] ?? ''))))
    } catch (error) {
      jsonWrite(response, 409, resultErr(sheError('conflict', error instanceof Error ? error.message : String(error))))
    }
    return true
  }
  return false
}
