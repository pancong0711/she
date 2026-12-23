/** TaskExecutionGrant management HTTP routes. */

import type { ApprovalPrincipal } from '@she/approval'
import type {
  CreateTaskExecutionGrantRequest,
  RevokeTaskExecutionGrantRequest,
  TaskExecutionGrantListQuery,
  TaskExecutionGrantView,
} from '@she/protocol'
import { sheError } from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface TaskExecutionGrantRouteHandlers {
  resolvePrincipal(request: RouteContext['request']): ApprovalPrincipal
  listGrants(query: TaskExecutionGrantListQuery): Promise<readonly TaskExecutionGrantView[]>
  createGrant(input: CreateTaskExecutionGrantRequest, principal: ApprovalPrincipal): Promise<TaskExecutionGrantView>
  revokeGrant(grantId: string, input: RevokeTaskExecutionGrantRequest, principal: ApprovalPrincipal): Promise<TaskExecutionGrantView>
}

function isCreateInput(value: unknown): value is CreateTaskExecutionGrantRequest {
  if (typeof value !== 'object' || value === null) return false
  const input = value as Partial<CreateTaskExecutionGrantRequest>
  return typeof input.granteeAgentId === 'string'
    && (input.topicId === undefined || typeof input.topicId === 'string')
    && (input.workspaceId === undefined || typeof input.workspaceId === 'string')
    && (input.teamGroupId === undefined || typeof input.teamGroupId === 'string')
    && (input.rootTaskId === undefined || typeof input.rootTaskId === 'string')
    && (input.allowedRisk === 'low' || input.allowedRisk === 'medium')
    && typeof input.expiresAt === 'number'
    && (input.maxBudget === undefined || typeof input.maxBudget === 'number')
    && (input.maxChildTasks === undefined || typeof input.maxChildTasks === 'number')
    && (input.maxDelegationDepth === undefined || typeof input.maxDelegationDepth === 'number')
    && (input.maxUses === undefined || typeof input.maxUses === 'number')
}

function isRevokeInput(value: unknown): value is RevokeTaskExecutionGrantRequest {
  return typeof value === 'object'
    && value !== null
    && ((value as Partial<RevokeTaskExecutionGrantRequest>).reason === undefined
      || typeof (value as Partial<RevokeTaskExecutionGrantRequest>).reason === 'string')
}

export async function handleTaskExecutionGrantRoutes(
  context: RouteContext,
  handlers: TaskExecutionGrantRouteHandlers | undefined,
): Promise<boolean> {
  const { request, response, url, readJson } = context
  const notConfigured = (): void => {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'task execution grant management is not configured')))
  }
  const writeError = (error: unknown): void => {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
  }

  if (request.method === 'GET' && url.pathname === '/v1/task-execution-grants') {
    if (handlers === undefined) { notConfigured(); return true }
    const topicId = url.searchParams.get('topicId')?.trim() || undefined
    const workspaceId = url.searchParams.get('workspaceId')?.trim() || undefined
    const teamGroupId = url.searchParams.get('teamGroupId')?.trim() || undefined
    const rootTaskId = url.searchParams.get('rootTaskId')?.trim() || undefined
    const granteeAgentId = url.searchParams.get('granteeAgentId')?.trim() || undefined
    try {
      jsonWrite(response, 200, resultOk(await handlers.listGrants({
        ...(topicId === undefined ? {} : { topicId }),
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(teamGroupId === undefined ? {} : { teamGroupId }),
        ...(rootTaskId === undefined ? {} : { rootTaskId }),
        ...(granteeAgentId === undefined ? {} : { granteeAgentId }),
        includeRevoked: url.searchParams.get('includeRevoked') === '1',
      })))
    } catch (error) { writeError(error) }
    return true
  }

  if (request.method === 'POST' && url.pathname === '/v1/task-execution-grants') {
    if (handlers === undefined) { notConfigured(); return true }
    const body = await readJson()
    if (!isCreateInput(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid task execution grant request')))
      return true
    }
    try {
      const principal = handlers.resolvePrincipal(request)
      jsonWrite(response, 201, resultOk(await handlers.createGrant(body, principal)))
    } catch (error) { writeError(error) }
    return true
  }

  const revokeMatch = /^\/v1\/task-execution-grants\/([^/]+)\/revoke$/.exec(url.pathname)
  if (request.method === 'POST' && revokeMatch !== null) {
    if (handlers === undefined) { notConfigured(); return true }
    const body = await readJson()
    if (!isRevokeInput(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid task execution grant revocation request')))
      return true
    }
    try {
      const principal = handlers.resolvePrincipal(request)
      jsonWrite(response, 200, resultOk(await handlers.revokeGrant(decodeURIComponent(revokeMatch[1] ?? ''), body, principal)))
    } catch (error) { writeError(error) }
    return true
  }

  return false
}
