/** Owner-managed UserAgentGrant API. */

import type {
  CreateUserAgentGrantRequest,
  RevokeUserAgentGrantRequest,
  UpdateUserAgentGrantRequest,
  UserAgentGrantView,
} from '@she/protocol'
import { getResult, mutateResult } from './http.js'

export async function loadUserAgentGrants(
  query: { readonly principalId?: string; readonly agentId?: string } = {},
  signal?: AbortSignal,
): Promise<readonly UserAgentGrantView[]> {
  const params = new URLSearchParams()
  if (query.principalId?.trim()) params.set('principalId', query.principalId.trim())
  if (query.agentId?.trim()) params.set('agentId', query.agentId.trim())
  const suffix = params.size === 0 ? '' : `?${params.toString()}`
  return await getResult<readonly UserAgentGrantView[]>(`/v1/user-agent-grants${suffix}`, signal)
}

export async function getUserAgentGrant(grantId: string, signal?: AbortSignal): Promise<UserAgentGrantView> {
  return await getResult<UserAgentGrantView>(`/v1/user-agent-grants/${encodeURIComponent(grantId)}`, signal)
}

export async function createUserAgentGrant(input: CreateUserAgentGrantRequest): Promise<UserAgentGrantView> {
  return await mutateResult<UserAgentGrantView>('POST', '/v1/user-agent-grants', input)
}

export async function updateUserAgentGrant(
  grantId: string,
  input: UpdateUserAgentGrantRequest,
): Promise<UserAgentGrantView> {
  return await mutateResult<UserAgentGrantView>('PATCH', `/v1/user-agent-grants/${encodeURIComponent(grantId)}`, input)
}

export async function revokeUserAgentGrant(
  grantId: string,
  input: RevokeUserAgentGrantRequest = {},
): Promise<UserAgentGrantView> {
  return await mutateResult<UserAgentGrantView>('POST', `/v1/user-agent-grants/${encodeURIComponent(grantId)}/revoke`, input)
}
