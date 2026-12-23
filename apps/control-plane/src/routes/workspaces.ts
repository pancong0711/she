/** Workspace management and migration shadow routes (Topic demotion Phase 2). */

import type {
  CreateWorkspaceRequest,
  UpdateWorkspaceRequest,
  WorkspaceMigrationShadowReportView,
  WorkspaceRootView,
  WorkspaceView,
} from '@she/protocol'
import { sheError } from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface WorkspaceRouteHandlers {
  list(): Promise<readonly WorkspaceView[]>
  get(id: string): Promise<WorkspaceView | undefined>
  create(input: CreateWorkspaceRequest): Promise<WorkspaceView>
  update(id: string, input: UpdateWorkspaceRequest): Promise<WorkspaceView>
  migrationShadow(): Promise<WorkspaceMigrationShadowReportView>
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw Object.assign(new Error('request body must be an object'), { code: 'invalid_request' })
  }
  return value as Record<string, unknown>
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw Object.assign(new Error(`${field} must be a string`), { code: 'invalid_request' })
  return value
}

function rootOf(value: unknown): WorkspaceRootView | undefined {
  if (value === undefined || value === null) return undefined
  const raw = record(value)
  if (raw.kind === 'host-workspace') {
    if (typeof raw.grantId !== 'string') throw Object.assign(new Error('root.grantId must be a string'), { code: 'invalid_request' })
    return { kind: 'host-workspace', grantId: raw.grantId }
  }
  if (raw.kind === 'shared-folder') {
    if (typeof raw.resourceId !== 'string') throw Object.assign(new Error('root.resourceId must be a string'), { code: 'invalid_request' })
    return { kind: 'shared-folder', resourceId: raw.resourceId }
  }
  throw Object.assign(new Error('root.kind must be host-workspace or shared-folder'), { code: 'invalid_request' })
}

function createRequest(value: unknown): CreateWorkspaceRequest {
  const raw = record(value)
  if (typeof raw.name !== 'string') throw Object.assign(new Error('name must be a string'), { code: 'invalid_request' })
  const ownerPrincipalId = optionalString(raw.ownerPrincipalId, 'ownerPrincipalId')
  const defaultAgentId = optionalString(raw.defaultAgentId, 'defaultAgentId')
  const root = rootOf(raw.root)
  return {
    name: raw.name,
    ...(ownerPrincipalId === undefined ? {} : { ownerPrincipalId }),
    ...(root === undefined ? {} : { root }),
    ...(defaultAgentId === undefined ? {} : { defaultAgentId }),
  }
}

function updateRequest(value: unknown): UpdateWorkspaceRequest {
  const raw = record(value)
  const patch: {
    name?: string
    root?: WorkspaceRootView | null
    defaultAgentId?: string | null
    status?: 'active' | 'archived'
  } = {}
  if (raw.name !== undefined) {
    if (typeof raw.name !== 'string') throw Object.assign(new Error('name must be a string'), { code: 'invalid_request' })
    patch.name = raw.name
  }
  if (raw.root !== undefined) {
    if (raw.root === null) {
      patch.root = null
    } else {
      const root = rootOf(raw.root)
      if (root === undefined) throw Object.assign(new Error('root must be an object'), { code: 'invalid_request' })
      patch.root = root
    }
  }
  if (raw.defaultAgentId !== undefined) {
    if (raw.defaultAgentId !== null && typeof raw.defaultAgentId !== 'string') {
      throw Object.assign(new Error('defaultAgentId must be a string or null'), { code: 'invalid_request' })
    }
    patch.defaultAgentId = raw.defaultAgentId as string | null
  }
  if (raw.status !== undefined) {
    if (raw.status !== 'active' && raw.status !== 'archived') {
      throw Object.assign(new Error('status must be active or archived'), { code: 'invalid_request' })
    }
    patch.status = raw.status
  }
  if (Object.keys(patch).length === 0) {
    throw Object.assign(new Error('at least one workspace field is required'), { code: 'invalid_request' })
  }
  return patch
}

export async function handleWorkspaceRoutes(
  context: RouteContext,
  handlers: WorkspaceRouteHandlers | undefined,
): Promise<boolean> {
  const { request, response, url, readJson } = context
  if (!url.pathname.startsWith('/v1/workspaces')) return false
  if (handlers === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'workspaces are not configured')))
    return true
  }
  try {
    if (url.pathname === '/v1/workspaces' && request.method === 'GET') {
      jsonWrite(response, 200, resultOk(await handlers.list()))
      return true
    }
    if (url.pathname === '/v1/workspaces' && request.method === 'POST') {
      const input = createRequest(await readJson())
      jsonWrite(response, 201, resultOk(await handlers.create(input)))
      return true
    }
    if (url.pathname === '/v1/workspaces/migration-shadow' && request.method === 'GET') {
      jsonWrite(response, 200, resultOk(await handlers.migrationShadow()))
      return true
    }
    const idMatch = /^\/v1\/workspaces\/([^/]+)$/.exec(url.pathname)
    if (idMatch !== null) {
      const id = decodeURIComponent(idMatch[1] ?? '')
      if (request.method === 'GET') {
        const workspace = await handlers.get(id)
        if (workspace === undefined) {
          jsonWrite(response, 404, resultErr(sheError('not_found', `workspace not found: ${id}`)))
          return true
        }
        jsonWrite(response, 200, resultOk(workspace))
        return true
      }
      if (request.method === 'PATCH') {
        const input = updateRequest(await readJson())
        jsonWrite(response, 200, resultOk(await handlers.update(id, input)))
        return true
      }
    }
  } catch (error) {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
    return true
  }
  return false
}
