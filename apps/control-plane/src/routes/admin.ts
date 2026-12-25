/** Administrative diagnostics and lifecycle routes. */

import type {
  IssueModelProxyCapabilityRequest,
  IssueModelProxyCapabilityResult,
  ModelCredentialMetadataView,
  ModelProxyCapabilityView,
  ModelProxyStatusView,
  RebindModelProxyCapabilityRequest,
  RotateModelProxyCapabilityResult,
  StoreBackupResultView,
  StoreIntegrityReportView,
  StoreTransactionStatsView,
  TopicMigrationDryRunReportView,
} from '@she/protocol'
import { sheError } from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface AdminRouteHandlers {
  /** Bounded event-stream queue/dedup/slow-consumer metrics. */
  readonly eventStreamMetrics?: () => unknown | Promise<unknown>
  /** Attachment quota, TTL, usage and last cleanup result. */
  readonly attachmentStatus?: () => unknown | Promise<unknown>
  readonly requestShutdown?: () => void
  readonly storeIntegrity?: () => StoreIntegrityReportView | Promise<StoreIntegrityReportView>
  readonly storeStats?: () => StoreTransactionStatsView | Promise<StoreTransactionStatsView>
  readonly topicMigrationDryRun?: () => TopicMigrationDryRunReportView | Promise<TopicMigrationDryRunReportView>
  readonly backupStore?: () => StoreBackupResultView | Promise<StoreBackupResultView>
  readonly modelCredentials?: () => readonly ModelCredentialMetadataView[] | Promise<readonly ModelCredentialMetadataView[]>
  readonly modelProxyStatus?: () => ModelProxyStatusView | Promise<ModelProxyStatusView>
  readonly modelProxyCapabilities?: () => readonly ModelProxyCapabilityView[] | Promise<readonly ModelProxyCapabilityView[]>
  readonly issueModelProxyCapability?: (input: IssueModelProxyCapabilityRequest) => IssueModelProxyCapabilityResult | Promise<IssueModelProxyCapabilityResult>
  readonly revokeModelProxyCapability?: (capabilityId: string) => boolean | Promise<boolean>
  readonly rotateModelProxyCapability?: (capabilityId: string) => RotateModelProxyCapabilityResult | undefined | Promise<RotateModelProxyCapabilityResult | undefined>
  readonly rebindModelProxyCapability?: (capabilityId: string, input: RebindModelProxyCapabilityRequest) => ModelProxyCapabilityView | undefined | Promise<ModelProxyCapabilityView | undefined>
}

export async function handleAdminRoutes(context: RouteContext, handlers: AdminRouteHandlers): Promise<boolean> {
  const { request, response, url, readJson } = context

  if (request.method === 'POST' && url.pathname === '/v1/admin/shutdown') {
    if (handlers.requestShutdown === undefined) {
      jsonWrite(response, 503, resultErr(sheError('unavailable', 'shutdown callback is not configured')))
      return true
    }
    jsonWrite(response, 200, resultOk({ shuttingDown: true }))
    handlers.requestShutdown()
    return true
  }

  if (request.method === 'GET' && url.pathname === '/v1/admin/event-streams') {
    if (handlers.eventStreamMetrics === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'event stream diagnostics are not configured')))
      return true
    }
    jsonWrite(response, 200, resultOk(await handlers.eventStreamMetrics()))
    return true
  }

  if (request.method === 'GET' && url.pathname === '/v1/admin/attachments') {
    if (handlers.attachmentStatus === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'attachment diagnostics are not configured')))
      return true
    }
    jsonWrite(response, 200, resultOk(await handlers.attachmentStatus()))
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

  if (request.method === 'GET' && url.pathname === '/v1/admin/topic-migration-dry-run') {
    if (handlers.topicMigrationDryRun === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'topic migration dry-run is not configured')))
      return true
    }
    jsonWrite(response, 200, resultOk(await handlers.topicMigrationDryRun()))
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
      const mapped = domainErrorToHttp(error)
      jsonWrite(response, mapped.status, resultErr(mapped.error))
    }
    return true
  }

  if (request.method === 'GET' && url.pathname === '/v1/admin/model-credentials') {
    if (handlers.modelCredentials === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'model credential store is not configured')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.modelCredentials()))
    } catch (error) {
      const mapped = domainErrorToHttp(error)
      jsonWrite(response, mapped.status, resultErr(mapped.error))
    }
    return true
  }

  if (request.method === 'GET' && url.pathname === '/v1/admin/model-proxy/status') {
    if (handlers.modelProxyStatus === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'model proxy status is not configured')))
      return true
    }
    jsonWrite(response, 200, resultOk(await handlers.modelProxyStatus()))
    return true
  }

  if (request.method === 'GET' && url.pathname === '/v1/admin/model-proxy/capabilities') {
    if (handlers.modelProxyCapabilities === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'model proxy capability manager is not configured')))
      return true
    }
    jsonWrite(response, 200, resultOk(await handlers.modelProxyCapabilities()))
    return true
  }

  if (request.method === 'POST' && url.pathname === '/v1/admin/model-proxy/capabilities') {
    if (handlers.issueModelProxyCapability === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'model proxy capability manager is not configured')))
      return true
    }
    const body = await readJson()
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid model proxy capability request')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.issueModelProxyCapability(body as IssueModelProxyCapabilityRequest)))
    } catch (error) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', error instanceof Error ? error.message : String(error))))
    }
    return true
  }

  const rebindMatch = /^\/v1\/admin\/model-proxy\/capabilities\/([^/]+)$/.exec(url.pathname)
  if (request.method === 'PATCH' && rebindMatch !== null) {
    if (handlers.rebindModelProxyCapability === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'model proxy capability manager is not configured')))
      return true
    }
    const body = await readJson()
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid model proxy rebind request')))
      return true
    }
    try {
      const result = await handlers.rebindModelProxyCapability(
        decodeURIComponent(rebindMatch[1] ?? ''),
        body as unknown as RebindModelProxyCapabilityRequest,
      )
      if (result === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'model proxy capability not found')))
      else jsonWrite(response, 200, resultOk(result))
    } catch (error) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', error instanceof Error ? error.message : String(error))))
    }
    return true
  }

  const rotateMatch = /^\/v1\/admin\/model-proxy\/capabilities\/([^/]+)\/rotate$/.exec(url.pathname)
  if (request.method === 'POST' && rotateMatch !== null) {
    if (handlers.rotateModelProxyCapability === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'model proxy capability manager is not configured')))
      return true
    }
    try {
      const result = await handlers.rotateModelProxyCapability(decodeURIComponent(rotateMatch[1] ?? ''))
      if (result === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'model proxy capability not found')))
      else jsonWrite(response, 200, resultOk(result))
    } catch (error) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', error instanceof Error ? error.message : String(error))))
    }
    return true
  }

  const capabilityMatch = /^\/v1\/admin\/model-proxy\/capabilities\/([^/]+)$/.exec(url.pathname)
  if (request.method === 'DELETE' && capabilityMatch !== null) {
    if (handlers.revokeModelProxyCapability === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'model proxy capability manager is not configured')))
      return true
    }
    try {
      const revoked = await handlers.revokeModelProxyCapability(decodeURIComponent(capabilityMatch[1] ?? ''))
      if (!revoked) jsonWrite(response, 404, resultErr(sheError('not_found', 'model proxy capability not found')))
      else jsonWrite(response, 200, resultOk({ revoked: true }))
    } catch (error) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', error instanceof Error ? error.message : String(error))))
    }
    return true
  }

  return false
}
