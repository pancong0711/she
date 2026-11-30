/** Administrative diagnostics and lifecycle routes. */

import type { StoreBackupResultView, StoreIntegrityReportView, StoreTransactionStatsView } from '@she/protocol'
import { sheError } from '@she/protocol'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface AdminRouteHandlers {
  readonly requestShutdown?: () => void
  readonly storeIntegrity?: () => StoreIntegrityReportView | Promise<StoreIntegrityReportView>
  readonly storeStats?: () => StoreTransactionStatsView | Promise<StoreTransactionStatsView>
  readonly backupStore?: () => StoreBackupResultView | Promise<StoreBackupResultView>
}

export async function handleAdminRoutes(context: RouteContext, handlers: AdminRouteHandlers): Promise<boolean> {
  const { request, response, url } = context

  if (request.method === 'POST' && url.pathname === '/v1/admin/shutdown') {
    if (handlers.requestShutdown === undefined) {
      jsonWrite(response, 503, resultErr(sheError('unavailable', 'shutdown callback is not configured')))
      return true
    }
    jsonWrite(response, 200, resultOk({ shuttingDown: true }))
    handlers.requestShutdown()
    return true
  }

  if (request.method === 'GET' && url.pathname === '/v1/admin/store-integrity') {
    if (handlers.storeIntegrity === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'store integrity diagnostics are not configured')))
      return true
    }
    jsonWrite(response, 200, resultOk(await handlers.storeIntegrity()))
    return true
  }

  if (request.method === 'GET' && url.pathname === '/v1/admin/store-stats') {
    if (handlers.storeStats === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'store transaction stats are not configured')))
      return true
    }
    jsonWrite(response, 200, resultOk(await handlers.storeStats()))
    return true
  }

  if (request.method === 'POST' && url.pathname === '/v1/admin/store-backup') {
    if (handlers.backupStore === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'store backup is not configured')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.backupStore()))
    } catch (error) {
      jsonWrite(response, 500, resultErr(sheError('internal', error instanceof Error ? error.message : String(error))))
    }
    return true
  }

  return false
}
