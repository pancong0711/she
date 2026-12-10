/** Approval inbox and decision API for the PWA. */

import type {
  AnyApprovalView,
  ApprovalListQuery,
  CancelApprovalApiRequest,
  ResolveApprovalApiRequest,
} from '@she/protocol'
import { getResult, mutateResult } from './http.js'

function querySuffix(query: ApprovalListQuery): string {
  const params = new URLSearchParams()
  if (query.kind !== undefined) params.set('kind', query.kind)
  if (query.status !== undefined) params.set('status', query.status)
  if (query.taskId !== undefined && query.taskId !== '') params.set('taskId', query.taskId)
  if (query.topicId !== undefined && query.topicId !== '') params.set('topicId', query.topicId)
  if (query.teamGroupId !== undefined && query.teamGroupId !== '') params.set('teamGroupId', query.teamGroupId)
  return params.size === 0 ? '' : `?${params.toString()}`
}

export async function loadApprovals(query: ApprovalListQuery = {}, signal?: AbortSignal): Promise<readonly AnyApprovalView[]> {
  return await getResult<readonly AnyApprovalView[]>(`/v1/approvals${querySuffix(query)}`, signal)
}

export async function loadApproval(approvalId: string, signal?: AbortSignal): Promise<AnyApprovalView> {
  return await getResult<AnyApprovalView>(`/v1/approvals/${encodeURIComponent(approvalId)}`, signal)
}

export async function resolveApproval(approvalId: string, input: ResolveApprovalApiRequest): Promise<AnyApprovalView> {
  return await mutateResult<AnyApprovalView>('POST', `/v1/approvals/${encodeURIComponent(approvalId)}/resolve`, input)
}

export async function cancelApproval(approvalId: string, input: CancelApprovalApiRequest = {}): Promise<AnyApprovalView> {
  return await mutateResult<AnyApprovalView>('POST', `/v1/approvals/${encodeURIComponent(approvalId)}/cancel`, input)
}
