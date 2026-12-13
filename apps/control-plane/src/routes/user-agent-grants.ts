/** Owner-managed UserAgentGrant management HTTP routes. */

import { sheError } from '@she/protocol'
import type {
  CreateUserAgentGrantRequest,
  RevokeUserAgentGrantRequest,
  UpdateUserAgentGrantRequest,
  UserAgentAccessModeView,
  UserAgentGrantView,
} from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface UserAgentGrantRouteHandlers {
  list(query: { readonly principalId?: string; readonly agentId?: string }): Promise<readonly UserAgentGrantView[]> | readonly UserAgentGrantView[]
  get(grantId: string): Promise<UserAgentGrantView | undefined>
  create(input: CreateUserAgentGrantRequest): Promise<UserAgentGrantView>
  update(grantId: string, input: UpdateUserAgentGrantRequest): Promise<UserAgentGrantView>
  revoke(grantId: string, input: RevokeUserAgentGrantRequest): Promise<UserAgentGrantView>
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}
function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}
function modes(value: unknown): readonly UserAgentAccessModeView[] | undefined {
  if (!Array.isArray(value) || value.some(item => item !== 'direct' && item !== 'team-coordinator')) return undefined
  return value as readonly UserAgentAccessModeView[]
}
function createRequest(value: unknown): CreateUserAgentGrantRequest | undefined {
  const input = record(value)
  if (input === undefined) return undefined
  const principalId = text(input.principalId)
  const agentId = text(input.agentId)
  if (principalId === undefined || agentId === undefined) return undefined
  if (input.allowedModes !== undefined && modes(input.allowedModes) === undefined) return undefined
  if (input.exclusive !== undefined && typeof input.exclusive !== 'boolean') return undefined
  if (input.connectorId !== undefined && text(input.connectorId) === undefined) return undefined
  if (input.teamGroupId !== undefined && text(input.teamGroupId) === undefined) return undefined
  if (input.maxConcurrentTasks !== undefined && typeof input.maxConcurrentTasks !== 'number') return undefined
  if (input.expiresAt !== undefined && typeof input.expiresAt !== 'number') return undefined
  return {
    principalId,
    agentId,
    ...(input.connectorId === undefined ? {} : { connectorId: text(input.connectorId) as string }),
    ...(input.allowedModes === undefined ? {} : { allowedModes: modes(input.allowedModes) as readonly UserAgentAccessModeView[] }),
    ...(input.exclusive === undefined ? {} : { exclusive: input.exclusive as boolean }),
    ...(input.teamGroupId === undefined ? {} : { teamGroupId: text(input.teamGroupId) as string }),
    ...(input.maxConcurrentTasks === undefined ? {} : { maxConcurrentTasks: input.maxConcurrentTasks as number }),
    ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt as number }),
  }
}
function updateRequest(value: unknown): UpdateUserAgentGrantRequest | undefined {
  const input = record(value)
  if (input === undefined) return undefined
  if (input.connectorId !== undefined && input.connectorId !== null && text(input.connectorId) === undefined) return undefined
  if (input.allowedModes !== undefined && modes(input.allowedModes) === undefined) return undefined
  if (input.exclusive !== undefined && typeof input.exclusive !== 'boolean') return undefined
  if (input.teamGroupId !== undefined && input.teamGroupId !== null && text(input.teamGroupId) === undefined) return undefined
  if (input.maxConcurrentTasks !== undefined && input.maxConcurrentTasks !== null && typeof input.maxConcurrentTasks !== 'number') return undefined
  if (input.expiresAt !== undefined && input.expiresAt !== null && typeof input.expiresAt !== 'number') return undefined
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') return undefined
  const result: UpdateUserAgentGrantRequest = {
    ...(input.connectorId === undefined ? {} : { connectorId: input.connectorId === null ? null : text(input.connectorId) as string }),
    ...(input.allowedModes === undefined ? {} : { allowedModes: modes(input.allowedModes) as readonly UserAgentAccessModeView[] }),
    ...(input.exclusive === undefined ? {} : { exclusive: input.exclusive as boolean }),
    ...(input.teamGroupId === undefined ? {} : { teamGroupId: input.teamGroupId === null ? null : text(input.teamGroupId) as string }),
    ...(input.maxConcurrentTasks === undefined ? {} : { maxConcurrentTasks: input.maxConcurrentTasks === null ? null : input.maxConcurrentTasks as number }),
    ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt === null ? null : input.expiresAt as number }),
    ...(input.enabled === undefined ? {} : { enabled: input.enabled as boolean }),
  }
  return Object.keys(result).length === 0 ? undefined : result
}
function revokeRequest(value: unknown): RevokeUserAgentGrantRequest {
  const input = record(value)
  return input !== undefined && typeof input.reason === 'string' ? { reason: input.reason } : {}
}

export async function handleUserAgentGrantRoutes(
  context: RouteContext,
  handlers: UserAgentGrantRouteHandlers | undefined,
): Promise<boolean> {
  const { request, response, url, readJson } = context
  if (!url.pathname.startsWith('/v1/user-agent-grants')) return false
  if (handlers === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'user agent grant management is not configured')))
    return true
  }
  const writeError = (error: unknown) => {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
  }

  if (url.pathname === '/v1/user-agent-grants') {
    if (request.method === 'GET') {
      try {
        jsonWrite(response, 200, resultOk(await handlers.list({
          ...(url.searchParams.get('principalId')?.trim() ? { principalId: url.searchParams.get('principalId')!.trim() } : {}),
          ...(url.searchParams.get('agentId')?.trim() ? { agentId: url.searchParams.get('agentId')!.trim() } : {}),
        })))
      } catch (error) { writeError(error) }
      return true
    }
    if (request.method === 'POST') {
      const body = createRequest(await readJson())
      if (body === undefined) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid create user agent grant request')))
        return true
      }
      try { jsonWrite(response, 200, resultOk(await handlers.create(body))) } catch (error) { writeError(error) }
      return true
    }
    jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
    return true
  }

  const revokeMatch = /^\/v1\/user-agent-grants\/([^/]+)\/revoke$/.exec(url.pathname)
  if (revokeMatch !== null && request.method === 'POST') {
    try {
      jsonWrite(response, 200, resultOk(await handlers.revoke(
        decodeURIComponent(revokeMatch[1] ?? ''),
        revokeRequest(await readJson()),
      )))
    } catch (error) { writeError(error) }
    return true
  }

  const match = /^\/v1\/user-agent-grants\/([^/]+)$/.exec(url.pathname)
  if (match !== null) {
    const grantId = decodeURIComponent(match[1] ?? '')
    if (request.method === 'GET') {
      try {
        const grant = await handlers.get(grantId)
        if (grant === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'user agent grant not found')))
        else jsonWrite(response, 200, resultOk(grant))
      } catch (error) { writeError(error) }
      return true
    }
    if (request.method === 'PATCH') {
      const body = updateRequest(await readJson())
      if (body === undefined) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid update user agent grant request')))
        return true
      }
      try { jsonWrite(response, 200, resultOk(await handlers.update(grantId, body))) } catch (error) { writeError(error) }
      return true
    }
    jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
    return true
  }
  return false
}
