/** Control-plane routes for broker-managed shared workspaces. */

import { sheError } from '@she/protocol'
import type {
  CreateSharedWorkspaceRequest,
  SharePersonalSharedFolderRequest,
  SharedWorkspaceDeletionView,
  SharedWorkspaceFileView,
  SharedWorkspacePolicyDetachRequest,
  SharedWorkspaceView,
  SyncTeamSharedFoldersRequest,
  TeamSharedFolderSyncView,
  UpdateSharedWorkspaceBindingRequest,
} from '@she/protocol'
import { ControlPlaneHttpError, domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface SharedWorkspaceRouteHandlers {
  list(): Promise<readonly SharedWorkspaceView[]>
  get(resourceId: string): Promise<SharedWorkspaceView | undefined>
  create(input: CreateSharedWorkspaceRequest): Promise<SharedWorkspaceView>
  delete(resourceId: string, options: { readonly purge?: boolean }): Promise<void>
  /** Structured deletion preflight with mount/status/active-work blockers. */
  deletionPlan?(resourceId: string): Promise<SharedWorkspaceDeletionView>
  /** Policy-only detach for one binding, optionally after stopping an idle running sandbox. */
  detachPolicy?(resourceId: string, input: SharedWorkspacePolicyDetachRequest): Promise<SharedWorkspaceView>
  uploadFile(resourceId: string, input: { readonly relativePath: string; readonly bytes: Uint8Array }): Promise<SharedWorkspaceFileView>
  bind(resourceId: string, agentId: string, input: UpdateSharedWorkspaceBindingRequest): Promise<SharedWorkspaceView>
  unbind(resourceId: string, agentId: string, options: { readonly rebind?: boolean }): Promise<SharedWorkspaceView>
  /** Reconcile automatic per-Agent personal shared folders for one Team. */
  syncTeam?(input: SyncTeamSharedFoldersRequest): Promise<TeamSharedFolderSyncView>
  /** Owner/admin-only share2x for an Agent personal shared folder. */
  sharePersonal?(resourceId: string, input: SharePersonalSharedFolderRequest): Promise<SharedWorkspaceView>
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function optionalText(value: unknown): string | undefined | null {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

async function readRawBody(request: RouteContext['request'], maxBytes: number): Promise<Uint8Array> {
  const declared = Number(request.headers['content-length'] ?? '0')
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new ControlPlaneHttpError(413, sheError('invalid_request', `file exceeds maximum size ${String(maxBytes)} bytes`))
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk)
    size += buffer.byteLength
    if (size > maxBytes) {
      throw new ControlPlaneHttpError(413, sheError('invalid_request', `file exceeds maximum size ${String(maxBytes)} bytes`))
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

function createRequest(value: unknown): CreateSharedWorkspaceRequest | undefined {
  const input = record(value)
  if (input === undefined) return undefined
  const id = optionalText(input.id)
  const name = optionalText(input.name)
  const ownerAgentId = optionalText(input.ownerAgentId)
  if (id === null || name === null || ownerAgentId === null) return undefined
  if (input.expiresAt !== undefined && (typeof input.expiresAt !== 'number' || !Number.isFinite(input.expiresAt) || input.expiresAt <= 0)) {
    return undefined
  }
  return {
    ...(id === undefined ? {} : { id }),
    ...(name === undefined ? {} : { name }),
    ...(ownerAgentId === undefined ? {} : { ownerAgentId }),
    ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
  }
}

function bindingRequest(value: unknown): UpdateSharedWorkspaceBindingRequest | undefined {
  const input = record(value)
  if (input === undefined) return undefined
  if (input.mode !== 'ro' && input.mode !== 'rw') return undefined
  if (input.rebind !== undefined && typeof input.rebind !== 'boolean') return undefined
  return {
    mode: input.mode,
    ...(input.rebind === undefined ? {} : { rebind: input.rebind }),
  }
}

export async function handleSharedWorkspaceRoutes(
  context: RouteContext,
  handlers: SharedWorkspaceRouteHandlers | undefined,
  maxUploadBytes = 10 * 1024 * 1024,
): Promise<boolean> {
  const { request, response, url, readJson } = context
  if (!url.pathname.startsWith('/v1/shared-workspaces')) return false
  if (handlers === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'shared workspaces are not configured')))
    return true
  }
  const writeError = (error: unknown): void => {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
  }

  if (url.pathname === '/v1/shared-workspaces' && request.method === 'GET') {
    jsonWrite(response, 200, resultOk(await handlers.list()))
    return true
  }
  if (url.pathname === '/v1/shared-workspaces' && request.method === 'POST') {
    try {
      const body = createRequest(await readJson())
      if (body === undefined) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid shared workspace request')))
        return true
      }
      jsonWrite(response, 201, resultOk(await handlers.create(body)))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  if ((url.pathname === '/v1/shared-workspaces/team-sync' || url.pathname === '/v1/shared-workspaces/team-shared-space') && request.method === 'POST') {
    if (handlers.syncTeam === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'team shared-folder sync is not configured')))
      return true
    }
    try {
      const body = record(await readJson())
      const teamGroupId = body === undefined ? undefined : optionalText(body.teamGroupId)
      if (body === undefined || teamGroupId === null || teamGroupId === undefined
        || (body.rebind !== undefined && typeof body.rebind !== 'boolean')) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid team shared-folder sync request')))
        return true
      }
      jsonWrite(response, 200, resultOk(await handlers.syncTeam({
        teamGroupId,
        ...(body.rebind === undefined ? {} : { rebind: body.rebind }),
      })))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const deletionPlanMatch = /^\/v1\/shared-workspaces\/([^/]+)\/deletion-plan$/.exec(url.pathname)
  if (deletionPlanMatch !== null && request.method === 'GET') {
    if (handlers.deletionPlan === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'shared workspace deletion plan is not configured')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.deletionPlan(decodeURIComponent(deletionPlanMatch[1] ?? ''))))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const detachPolicyMatch = /^\/v1\/shared-workspaces\/([^/]+)\/detach-policy$/.exec(url.pathname)
  if (detachPolicyMatch !== null && request.method === 'POST') {
    if (handlers.detachPolicy === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'shared workspace policy detach is not configured')))
      return true
    }
    try {
      const body = record(await readJson())
      const agentId = body === undefined ? undefined : optionalText(body.agentId)
      if (body === undefined || agentId === null || agentId === undefined
        || (body.stopIfRunning !== undefined && typeof body.stopIfRunning !== 'boolean')
        || (body.force !== undefined && typeof body.force !== 'boolean')) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'detach-policy requires agentId and optional boolean stopIfRunning/force')))
        return true
      }
      jsonWrite(response, 200, resultOk(await handlers.detachPolicy(
        decodeURIComponent(detachPolicyMatch[1] ?? ''),
        {
          agentId,
          ...(body.stopIfRunning === undefined ? {} : { stopIfRunning: body.stopIfRunning }),
          ...(body.force === undefined ? {} : { force: body.force }),
        },
      )))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const shareMatch = /^\/v1\/shared-workspaces\/([^/]+)\/share$/.exec(url.pathname)
  if (shareMatch !== null && request.method === 'POST') {
    if (handlers.sharePersonal === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'personal shared-folder share is not configured')))
      return true
    }
    try {
      const body = record(await readJson())
      const targetAgentId = body === undefined ? undefined : optionalText(body.targetAgentId)
      if (body === undefined || targetAgentId === null || targetAgentId === undefined
        || (body.rebind !== undefined && typeof body.rebind !== 'boolean')) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'share requires targetAgentId and optional boolean rebind')))
        return true
      }
      jsonWrite(response, 200, resultOk(await handlers.sharePersonal(
        decodeURIComponent(shareMatch[1] ?? ''),
        {
          targetAgentId,
          ...(body.rebind === undefined ? {} : { rebind: body.rebind }),
        },
      )))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const fileMatch = /^\/v1\/shared-workspaces\/([^/]+)\/files$/.exec(url.pathname)
  if (fileMatch !== null && request.method === 'POST') {
    const resourceId = decodeURIComponent(fileMatch[1] ?? '')
    const relativePath = url.searchParams.get('relativePath')?.trim() ?? ''
    if (relativePath === '') {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'relativePath query parameter is required')))
      return true
    }
    try {
      const bytes = await readRawBody(request, maxUploadBytes)
      jsonWrite(response, 200, resultOk(await handlers.uploadFile(resourceId, { relativePath, bytes })))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const bindingMatch = /^\/v1\/shared-workspaces\/([^/]+)\/bindings\/([^/]+)$/.exec(url.pathname)
  if (bindingMatch !== null) {
    const resourceId = decodeURIComponent(bindingMatch[1] ?? '')
    const agentId = decodeURIComponent(bindingMatch[2] ?? '')
    try {
      if (request.method === 'PUT') {
        const body = bindingRequest(await readJson())
        if (body === undefined) {
          jsonWrite(response, 400, resultErr(sheError('invalid_request', 'binding requires mode=ro|rw and optional boolean rebind')))
          return true
        }
        jsonWrite(response, 200, resultOk(await handlers.bind(resourceId, agentId, body)))
        return true
      }
      if (request.method === 'DELETE') {
        const rebindRaw = url.searchParams.get('rebind')
        if (rebindRaw !== null && rebindRaw !== 'true' && rebindRaw !== 'false') {
          jsonWrite(response, 400, resultErr(sheError('invalid_request', 'rebind must be true or false')))
          return true
        }
        jsonWrite(response, 200, resultOk(await handlers.unbind(resourceId, agentId, {
          ...(rebindRaw === null ? {} : { rebind: rebindRaw === 'true' }),
        })))
        return true
      }
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const resourceMatch = /^\/v1\/shared-workspaces\/([^/]+)$/.exec(url.pathname)
  if (resourceMatch !== null) {
    const resourceId = decodeURIComponent(resourceMatch[1] ?? '')
    try {
      if (request.method === 'GET') {
        const view = await handlers.get(resourceId)
        if (view === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', `shared workspace not found: ${resourceId}`)))
        } else {
          jsonWrite(response, 200, resultOk(view))
        }
        return true
      }
      if (request.method === 'DELETE') {
        const purge = url.searchParams.get('purge') === 'true'
        await handlers.delete(resourceId, { purge })
        jsonWrite(response, 200, resultOk(null))
        return true
      }
    } catch (error) {
      writeError(error)
    }
    return true
  }

  return false
}
