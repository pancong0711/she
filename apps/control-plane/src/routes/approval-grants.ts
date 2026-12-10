/** Leader ApprovalGrant management HTTP routes. */

import type { ApprovalPrincipal } from '@she/approval'
import type {
  ApprovalGrantListQuery,
  ApprovalGrantView,
  CreateApprovalGrantRequest,
  RevokeApprovalGrantRequest,
} from '@she/protocol'
import { sheError } from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface ApprovalGrantRouteHandlers {
  resolvePrincipal(request: RouteContext['request']): ApprovalPrincipal
  listGrants(query: ApprovalGrantListQuery): Promise<readonly ApprovalGrantView[]>
  createGrant(input: CreateApprovalGrantRequest, principal: ApprovalPrincipal): Promise<ApprovalGrantView>
  revokeGrant(grantId: string, input: RevokeApprovalGrantRequest, principal: ApprovalPrincipal): Promise<ApprovalGrantView>
}

function isCreateInput(value: unknown): value is CreateApprovalGrantRequest {
  if (typeof value !== 'object' || value === null) return false
  const input = value as Partial<CreateApprovalGrantRequest>
  if (typeof input.teamGroupId !== 'string' || typeof input.granteeAgentId !== 'string') return false
  if (typeof input.expiresAt !== 'number') return false
  if (input.maxUses !== undefined && typeof input.maxUses !== 'number') return false
  if (typeof input.scope !== 'object' || input.scope === null) return false
  const scope = input.scope as Partial<CreateApprovalGrantRequest['scope']>
  return Array.isArray(scope.toolKinds)
    && scope.toolKinds.every(item => typeof item === 'string')
    && (scope.maxRisk === 'low' || scope.maxRisk === 'medium')
    && (scope.allowedPathPrefixes === undefined
      || (Array.isArray(scope.allowedPathPrefixes) && scope.allowedPathPrefixes.every(item => typeof item === 'string')))
    && (scope.allowNetwork === undefined || typeof scope.allowNetwork === 'boolean')
}

function isRevokeInput(value: unknown): value is RevokeApprovalGrantRequest {
  return typeof value === 'object'
    && value !== null
    && ((value as Partial<RevokeApprovalGrantRequest>).reason === undefined
      || typeof (value as Partial<RevokeApprovalGrantRequest>).reason === 'string')
}

export async function handleApprovalGrantRoutes(
  context: RouteContext,
  handlers: ApprovalGrantRouteHandlers | undefined,
): Promise<boolean> {
  const { request, response, url, readJson } = context
  const notConfigured = (): void => {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'approval grant management is not configured')))
  }
  const writeError = (error: unknown): void => {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
  }

  if (request.method === 'GET' && url.pathname === '/v1/approval-grants') {
    if (handlers === undefined) { notConfigured(); return true }
    const teamGroupId = url.searchParams.get('teamGroupId')?.trim() || undefined
    try {
      jsonWrite(response, 200, resultOk(await handlers.listGrants({
        ...(teamGroupId === undefined ? {} : { teamGroupId }),
        includeRevoked: url.searchParams.get('includeRevoked') === '1',
      })))
    } catch (error) { writeError(error) }
    return true
  }

  if (request.method === 'POST' && url.pathname === '/v1/approval-grants') {
    if (handlers === undefined) { notConfigured(); return true }
    const body = await readJson()
    if (!isCreateInput(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid approval grant request')))
      return true
    }
    try {
      const principal = handlers.resolvePrincipal(request)
      jsonWrite(response, 201, resultOk(await handlers.createGrant(body, principal)))
    } catch (error) { writeError(error) }
    return true
  }

  const revokeMatch = /^\/v1\/approval-grants\/([^/]+)\/revoke$/.exec(url.pathname)
  if (request.method === 'POST' && revokeMatch !== null) {
    if (handlers === undefined) { notConfigured(); return true }
    const body = await readJson()
    if (!isRevokeInput(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid approval grant revocation request')))
      return true
    }
    try {
      const principal = handlers.resolvePrincipal(request)
      const grantId = decodeURIComponent(revokeMatch[1] ?? '')
      jsonWrite(response, 200, resultOk(await handlers.revokeGrant(grantId, body, principal)))
    } catch (error) { writeError(error) }
    return true
  }

  return false
}
