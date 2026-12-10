/** Leader ApprovalGrant management API for the PWA. */

import type {
  ApprovalGrantListQuery,
  ApprovalGrantView,
  CreateApprovalGrantRequest,
  RevokeApprovalGrantRequest,
} from '@she/protocol'
import { getResult, mutateResult } from './http.js'

export async function loadApprovalGrants(
  query: ApprovalGrantListQuery = {},
  signal?: AbortSignal,
): Promise<readonly ApprovalGrantView[]> {
  const params = new URLSearchParams()
  if (query.teamGroupId !== undefined && query.teamGroupId.trim() !== '') params.set('teamGroupId', query.teamGroupId)
  if (query.includeRevoked === true) params.set('includeRevoked', '1')
  const suffix = params.size === 0 ? '' : `?${params.toString()}`
  return await getResult<readonly ApprovalGrantView[]>(`/v1/approval-grants${suffix}`, signal)
}

export async function createApprovalGrant(input: CreateApprovalGrantRequest): Promise<ApprovalGrantView> {
  return await mutateResult<ApprovalGrantView>('POST', '/v1/approval-grants', input)
}

export async function revokeApprovalGrant(
  grantId: string,
  input: RevokeApprovalGrantRequest = {},
): Promise<ApprovalGrantView> {
  return await mutateResult<ApprovalGrantView>(
    'POST',
    `/v1/approval-grants/${encodeURIComponent(grantId)}/revoke`,
    input,
  )
}
