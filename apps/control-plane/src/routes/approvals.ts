/** Shared approval inbox and decision HTTP routes. */

import type { ApprovalPrincipal } from '@she/approval'
import type {
  AnyApprovalView,
  ApprovalListQuery,
  CancelApprovalApiRequest,
  ResolveApprovalApiRequest,
} from '@she/protocol'
import { sheError } from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface ApprovalRouteHandlers {
  /** Resolve the authenticated actor for one approval action request. */
  resolvePrincipal(request: RouteContext['request']): ApprovalPrincipal
  listApprovals(query: ApprovalListQuery): Promise<readonly AnyApprovalView[]>
  getApproval(approvalId: string): Promise<AnyApprovalView | undefined>
  resolveApproval(approvalId: string, input: ResolveApprovalApiRequest, principal: ApprovalPrincipal): Promise<AnyApprovalView>
  cancelApproval(approvalId: string, input: CancelApprovalApiRequest, principal: ApprovalPrincipal): Promise<AnyApprovalView>
}

const APPROVAL_KINDS = new Set(['task_execution', 'permission'])
const APPROVAL_STATUSES = new Set(['pending', 'approved', 'denied', 'expired', 'cancelled', 'reply_failed'])

function isResolveInput(value: unknown): value is ResolveApprovalApiRequest {
  if (typeof value !== 'object' || value === null) return false
  const input = value as Partial<ResolveApprovalApiRequest>
  return (input.decision === 'approve' || input.decision === 'reject')
    && (input.optionId === undefined || typeof input.optionId === 'string')
    && (input.reason === undefined || typeof input.reason === 'string')
}

function isCancelInput(value: unknown): value is CancelApprovalApiRequest {
  if (typeof value !== 'object' || value === null) return false
  const input = value as Partial<CancelApprovalApiRequest>
  return input.reason === undefined || typeof input.reason === 'string'
}

export async function handleApprovalRoutes(context: RouteContext, handlers: ApprovalRouteHandlers | undefined): Promise<boolean> {
  const { request, response, url, readJson } = context
  const notConfigured = (): void => {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'approval management is not configured')))
  }
  const writeError = (error: unknown): void => {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
  }

  if (request.method === 'GET' && url.pathname === '/v1/approvals') {
    if (handlers === undefined) { notConfigured(); return true }
    const kind = url.searchParams.get('kind')?.trim() || undefined
    const status = url.searchParams.get('status')?.trim() || undefined
    if (kind !== undefined && !APPROVAL_KINDS.has(kind)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', `invalid approval kind: ${kind}`)))
      return true
    }
    if (status !== undefined && !APPROVAL_STATUSES.has(status)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', `invalid approval status: ${status}`)))
      return true
    }
    const taskId = url.searchParams.get('taskId')?.trim() || undefined
    const topicId = url.searchParams.get('topicId')?.trim() || undefined
    const teamGroupId = url.searchParams.get('teamGroupId')?.trim() || undefined
    try {
      jsonWrite(response, 200, resultOk(await handlers.listApprovals({
        ...(kind === undefined ? {} : { kind: kind as NonNullable<ApprovalListQuery['kind']> }),
        ...(status === undefined ? {} : { status: status as NonNullable<ApprovalListQuery['status']> }),
        ...(taskId === undefined ? {} : { taskId }),
        ...(topicId === undefined ? {} : { topicId }),
        ...(teamGroupId === undefined ? {} : { teamGroupId }),
      })))
    } catch (error) { writeError(error) }
    return true
  }

  const approvalMatch = /^\/v1\/approvals\/([^/]+)$/.exec(url.pathname)
  if (request.method === 'GET' && approvalMatch !== null) {
    if (handlers === undefined) { notConfigured(); return true }
    try {
      const approvalId = decodeURIComponent(approvalMatch[1] ?? '')
      const approval = await handlers.getApproval(approvalId)
      if (approval === undefined) {
        jsonWrite(response, 404, resultErr(sheError('not_found', `approval not found: ${approvalId}`)))
        return true
      }
      jsonWrite(response, 200, resultOk(approval))
    } catch (error) { writeError(error) }
    return true
  }

  const resolveMatch = /^\/v1\/approvals\/([^/]+)\/resolve$/.exec(url.pathname)
  if (request.method === 'POST' && resolveMatch !== null) {
    if (handlers === undefined) { notConfigured(); return true }
    const body = await readJson()
    if (!isResolveInput(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid approval resolution request')))
      return true
    }
    try {
      const approvalId = decodeURIComponent(resolveMatch[1] ?? '')
      const principal = handlers.resolvePrincipal(request)
      jsonWrite(response, 200, resultOk(await handlers.resolveApproval(approvalId, body, principal)))
    } catch (error) { writeError(error) }
    return true
  }

  const cancelMatch = /^\/v1\/approvals\/([^/]+)\/cancel$/.exec(url.pathname)
  if (request.method === 'POST' && cancelMatch !== null) {
    if (handlers === undefined) { notConfigured(); return true }
    const body = await readJson()
    if (!isCancelInput(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid approval cancellation request')))
      return true
    }
    try {
      const approvalId = decodeURIComponent(cancelMatch[1] ?? '')
      const principal = handlers.resolvePrincipal(request)
      jsonWrite(response, 200, resultOk(await handlers.cancelApproval(approvalId, body, principal)))
    } catch (error) { writeError(error) }
    return true
  }

  return false
}
