/** Group-scoped Baidu backup connection, preview, job and catalog routes. */

import type { IncomingMessage } from 'node:http'
import { sheError } from '@she/protocol'
import type {
  CompleteGroupBackupAuthorizationRequest,
  GroupBackupConnectionView,
  GroupBackupJobView,
  GroupBackupPreviewView,
  StartGroupBackupAuthorizationRequest,
  StartGroupBackupAuthorizationResult,
  StartGroupBackupRequest,
  UpdateGroupBackupConnectionRequest,
  GroupRestoreView,
  RequestGroupRestoreRequest,
} from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface GroupBackupActorInput {
  readonly kind: 'user' | 'agent'
  readonly id: string
  readonly channel: 'pwa' | 'cli' | 'feishu' | 'dingtalk' | 'api' | 'agent'
}

export interface GroupBackupRouteHandlers {
  getConnection(groupId: string): Promise<GroupBackupConnectionView | undefined> | GroupBackupConnectionView | undefined
  listConnections(): Promise<readonly GroupBackupConnectionView[]> | readonly GroupBackupConnectionView[]
  startAuthorization(groupId: string, input: StartGroupBackupAuthorizationRequest): Promise<StartGroupBackupAuthorizationResult>
  completeAuthorization(groupId: string, input: CompleteGroupBackupAuthorizationRequest): Promise<GroupBackupConnectionView>
  updateConnection(groupId: string, input: UpdateGroupBackupConnectionRequest): Promise<GroupBackupConnectionView> | GroupBackupConnectionView
  disconnect(groupId: string): Promise<boolean>
  preview(groupId: string): Promise<GroupBackupPreviewView>
  startBackup(groupId: string, input: StartGroupBackupRequest, actor: GroupBackupActorInput): Promise<GroupBackupJobView>
  listJobs(groupId: string): Promise<readonly GroupBackupJobView[]> | readonly GroupBackupJobView[]
  getJob(groupId: string, jobId: string): Promise<GroupBackupJobView | undefined> | GroupBackupJobView | undefined
  requestRestore(groupId: string, input: RequestGroupRestoreRequest, actor: GroupBackupActorInput): Promise<GroupRestoreView> | GroupRestoreView
  approveRestore(groupId: string, restoreId: string, approvedBy: string): Promise<GroupRestoreView> | GroupRestoreView
  rejectRestore(groupId: string, restoreId: string, rejectedBy: string): Promise<GroupRestoreView> | GroupRestoreView
  listRestores(groupId: string): Promise<readonly GroupRestoreView[]> | readonly GroupRestoreView[]
  getRestore(groupId: string, restoreId: string): Promise<GroupRestoreView | undefined> | GroupRestoreView | undefined
  /**
   * Resolve the authenticated user for restore approval. Implementations must
   * fail closed when no explicit local principal or signed actor is configured.
   */
  resolveRestoreActor?: (request: IncomingMessage) => Promise<GroupBackupActorInput> | GroupBackupActorInput
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function startAuthorizationRequest(value: unknown): StartGroupBackupAuthorizationRequest | undefined {
  if (value === undefined) return {}
  const input = record(value)
  if (input === undefined) return undefined
  if (input.redirectUri !== undefined && typeof input.redirectUri !== 'string') return undefined
  if (input.remoteRoot !== undefined && typeof input.remoteRoot !== 'string') return undefined
  return {
    ...(input.redirectUri === undefined ? {} : { redirectUri: input.redirectUri }),
    ...(input.remoteRoot === undefined ? {} : { remoteRoot: input.remoteRoot }),
  }
}

function completeAuthorizationRequest(value: unknown): CompleteGroupBackupAuthorizationRequest | undefined {
  const input = record(value)
  if (input === undefined) return undefined
  const code = text(input.code)
  const state = text(input.state)
  if (code === undefined || state === undefined) return undefined
  if (input.redirectUri !== undefined && typeof input.redirectUri !== 'string') return undefined
  return {
    code,
    state,
    ...(input.redirectUri === undefined ? {} : { redirectUri: input.redirectUri }),
  }
}

function updateConnectionRequest(value: unknown): UpdateGroupBackupConnectionRequest | undefined {
  const input = record(value)
  if (input === undefined || typeof input.remoteRoot !== 'string' || input.remoteRoot.trim() === '') return undefined
  return { remoteRoot: input.remoteRoot }
}

function startBackupRequest(value: unknown): StartGroupBackupRequest | undefined {
  const input = record(value)
  if (input === undefined) return undefined
  const previewId = text(input.previewId)
  const scopeDigest = text(input.scopeDigest)
  if (previewId === undefined || scopeDigest === undefined) return undefined
  if (input.mode !== undefined && input.mode !== 'full') return undefined
  if (input.note !== undefined && typeof input.note !== 'string') return undefined
  return {
    previewId,
    scopeDigest,
    ...(input.mode === undefined ? {} : { mode: input.mode }),
    ...(input.note === undefined ? {} : { note: input.note }),
  }
}

function requestRestoreInput(value: unknown): RequestGroupRestoreRequest | undefined {
  const input = record(value)
  if (input === undefined) return undefined
  const snapshotId = text(input.snapshotId)
  if (snapshotId === undefined) return undefined
  if (input.mode !== 'download-only' && input.mode !== 'restore-to-new-path') return undefined
  if (input.pathPrefix !== undefined && typeof input.pathPrefix !== 'string') return undefined
  if (input.note !== undefined && typeof input.note !== 'string') return undefined
  return {
    snapshotId,
    mode: input.mode,
    ...(input.pathPrefix === undefined ? {} : { pathPrefix: input.pathPrefix }),
    ...(input.note === undefined ? {} : { note: input.note }),
  }
}

function actorOf(context: RouteContext): GroupBackupActorInput {
  const rawChannel = context.request.headers['x-she-backup-channel']
  const channel = rawChannel === 'pwa' || rawChannel === 'cli' || rawChannel === 'feishu' || rawChannel === 'dingtalk' || rawChannel === 'agent'
    ? rawChannel
    : 'api'
  const rawActor = context.request.headers['x-she-actor-id']
  return {
    kind: channel === 'agent' ? 'agent' : 'user',
    id: typeof rawActor === 'string' && rawActor.trim() !== '' ? rawActor.trim() : 'local-user',
    channel,
  }
}

async function resolveRestoreActorOrReject(
  context: RouteContext,
  handlers: GroupBackupRouteHandlers,
  response: RouteContext['response'],
): Promise<GroupBackupActorInput | undefined> {
  if (handlers.resolveRestoreActor === undefined) {
    jsonWrite(response, 403, resultErr(sheError('forbidden', 'group restore approval identity is not configured')))
    return undefined
  }
  let actor: GroupBackupActorInput
  try {
    actor = await handlers.resolveRestoreActor(context.request)
  } catch (error) {
    jsonWrite(response, 403, resultErr(sheError('forbidden', error instanceof Error ? error.message : String(error))))
    return undefined
  }
  if (actor.kind !== 'user') {
    jsonWrite(response, 403, resultErr(sheError('forbidden', 'only an authenticated user can approve or reject a group restore')))
    return undefined
  }
  return actor
}

export async function handleGroupBackupRoutes(context: RouteContext, handlers: GroupBackupRouteHandlers | undefined): Promise<boolean> {
  const { request, response, url, readJson } = context
  if (request.method === 'GET' && url.pathname === '/v1/group-backup-connections') {
    if (handlers === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'group backup is not configured')))
      return true
    }
    jsonWrite(response, 200, resultOk(await handlers.listConnections()))
    return true
  }
  if (!url.pathname.startsWith('/v1/agent-groups/')) return false
  const match = /^\/v1\/agent-groups\/([^/]+)\/(backup(?:\/.*)?|backups(?:\/.*)?|restores(?:\/.*)?)$/.exec(url.pathname)
  if (match === null) return false
  if (handlers === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'group backup is not configured')))
    return true
  }
  const groupId = decodeURIComponent(match[1] ?? '')
  const path = match[2] ?? ''
  try {
    if (request.method === 'GET' && path === 'backup/connections') {
      jsonWrite(response, 200, resultOk(await handlers.listConnections()))
      return true
    }
    if (request.method === 'GET' && path === 'backup/connection') {
      jsonWrite(response, 200, resultOk(await handlers.getConnection(groupId)))
      return true
    }
    if (request.method === 'POST' && path === 'backup/baidu/authorize/start') {
      const input = startAuthorizationRequest(await readJson().catch(() => undefined))
      if (input === undefined) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid Baidu authorization request')))
        return true
      }
      jsonWrite(response, 200, resultOk(await handlers.startAuthorization(groupId, input)))
      return true
    }
    if (request.method === 'POST' && path === 'backup/baidu/authorize/complete') {
      const input = completeAuthorizationRequest(await readJson().catch(() => undefined))
      if (input === undefined) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid Baidu authorization completion request')))
        return true
      }
      jsonWrite(response, 200, resultOk(await handlers.completeAuthorization(groupId, input)))
      return true
    }
    if (request.method === 'PATCH' && path === 'backup/connection') {
      const input = updateConnectionRequest(await readJson().catch(() => undefined))
      if (input === undefined) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid group backup connection update')))
        return true
      }
      jsonWrite(response, 200, resultOk(await handlers.updateConnection(groupId, input)))
      return true
    }
    if (request.method === 'DELETE' && path === 'backup/connection') {
      jsonWrite(response, 200, resultOk({ disconnected: await handlers.disconnect(groupId) }))
      return true
    }
    if (request.method === 'POST' && path === 'backups/preview') {
      await readJson().catch(() => undefined)
      jsonWrite(response, 200, resultOk(await handlers.preview(groupId)))
      return true
    }
    if (request.method === 'POST' && path === 'backups') {
      const input = startBackupRequest(await readJson().catch(() => undefined))
      if (input === undefined) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid group backup request')))
        return true
      }
      jsonWrite(response, 202, resultOk(await handlers.startBackup(groupId, input, actorOf(context))))
      return true
    }
    if (request.method === 'GET' && path === 'backups') {
      jsonWrite(response, 200, resultOk(await handlers.listJobs(groupId)))
      return true
    }
    const jobMatch = /^backups\/([^/]+)$/.exec(path)
    if (request.method === 'GET' && jobMatch !== null) {
      const job = await handlers.getJob(groupId, decodeURIComponent(jobMatch[1] ?? ''))
      if (job === undefined) {
        jsonWrite(response, 404, resultErr(sheError('not_found', 'group backup job not found')))
      } else {
        jsonWrite(response, 200, resultOk(job))
      }
      return true
    }
    if (request.method === 'POST' && path === 'restores') {
      const input = requestRestoreInput(await readJson().catch(() => undefined))
      if (input === undefined) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid group restore request')))
        return true
      }
      jsonWrite(response, 201, resultOk(await handlers.requestRestore(groupId, input, actorOf(context))))
      return true
    }
    if (request.method === 'GET' && path === 'restores') {
      jsonWrite(response, 200, resultOk(await handlers.listRestores(groupId)))
      return true
    }
    const restoreMatch = /^restores\/([^/]+)$/.exec(path)
    if (request.method === 'GET' && restoreMatch !== null) {
      const restore = await handlers.getRestore(groupId, decodeURIComponent(restoreMatch[1] ?? ''))
      if (restore === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'group restore not found')))
      else jsonWrite(response, 200, resultOk(restore))
      return true
    }
    const restoreApproveMatch = /^restores\/([^/]+)\/approve$/.exec(path)
    if (request.method === 'POST' && restoreApproveMatch !== null) {
      const actor = await resolveRestoreActorOrReject(context, handlers, response)
      if (actor === undefined) return true
      jsonWrite(response, 200, resultOk(await handlers.approveRestore(groupId, decodeURIComponent(restoreApproveMatch[1] ?? ''), actor.id)))
      return true
    }
    const restoreRejectMatch = /^restores\/([^/]+)\/reject$/.exec(path)
    if (request.method === 'POST' && restoreRejectMatch !== null) {
      const actor = await resolveRestoreActorOrReject(context, handlers, response)
      if (actor === undefined) return true
      jsonWrite(response, 200, resultOk(await handlers.rejectRestore(groupId, decodeURIComponent(restoreRejectMatch[1] ?? ''), actor.id)))
      return true
    }
    return false
  } catch (error) {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
    return true
  }
}
