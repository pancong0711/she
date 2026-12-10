/** PWA access to the shared approval inbox and decision APIs. */

import type {
  AnyApprovalView,
  ApprovalListQuery,
  CancelApprovalApiRequest,
  ResolveApprovalApiRequest,
} from '@she/protocol'
import { getResult, mutateResult } from './http.js'

export async function loadApprovals(
  query: ApprovalListQuery = {},
  signal?: AbortSignal,
): Promise<readonly AnyApprovalView[]> {
  const params = new URLSearchParams()
  if (query.kind !== undefined) params.set('kind', query.kind)
  if (query.status !== undefined) params.set('status', query.status)
  if (query.taskId !== undefined && query.taskId !== '') params.set('taskId', query.taskId)
  if (query.topicId !== undefined && query.topicId !== '') params.set('topicId', query.topicId)
  if (query.teamGroupId !== undefined && query.teamGroupId !== '') params.set('teamGroupId', query.teamGroupId)
  const suffix = params.size === 0 ? '' : `?${params.toString()}`
  return await getResult<readonly AnyApprovalView[]>(`/v1/approvals${suffix}`, signal)
}

export async function resolveApproval(
  approvalId: string,
  input: ResolveApprovalApiRequest,
): Promise<AnyApprovalView> {
  return await mutateResult<AnyApprovalView>(
    'POST',
    `/v1/approvals/${encodeURIComponent(approvalId)}/resolve`,
    input,
  )
}

export async function cancelApproval(
  approvalId: string,
  input: CancelApprovalApiRequest = {},
): Promise<AnyApprovalView> {
  return await mutateResult<AnyApprovalView>(
    'POST',
    `/v1/approvals/${encodeURIComponent(approvalId)}/cancel`,
    input,
  )
}
