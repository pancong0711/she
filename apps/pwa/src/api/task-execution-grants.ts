/** TaskExecutionGrant management API for the PWA. */

import type {
  CreateTaskExecutionGrantRequest,
  RevokeTaskExecutionGrantRequest,
  TaskExecutionGrantListQuery,
  TaskExecutionGrantView,
} from '@she/protocol'
import { getResult, mutateResult } from './http.js'

export async function loadTaskExecutionGrants(
  query: TaskExecutionGrantListQuery = {},
  signal?: AbortSignal,
): Promise<readonly TaskExecutionGrantView[]> {
  const params = new URLSearchParams()
  if (query.topicId !== undefined && query.topicId.trim() !== '') params.set('topicId', query.topicId)
  if (query.workspaceId !== undefined && query.workspaceId.trim() !== '') params.set('workspaceId', query.workspaceId)
  if (query.teamGroupId !== undefined && query.teamGroupId.trim() !== '') params.set('teamGroupId', query.teamGroupId)
  if (query.rootTaskId !== undefined && query.rootTaskId.trim() !== '') params.set('rootTaskId', query.rootTaskId)
  if (query.granteeAgentId !== undefined && query.granteeAgentId.trim() !== '') params.set('granteeAgentId', query.granteeAgentId)
  if (query.includeRevoked === true) params.set('includeRevoked', '1')
  const suffix = params.size === 0 ? '' : `?${params.toString()}`
  return await getResult<readonly TaskExecutionGrantView[]>(`/v1/task-execution-grants${suffix}`, signal)
}

export async function createTaskExecutionGrant(input: CreateTaskExecutionGrantRequest): Promise<TaskExecutionGrantView> {
  return await mutateResult<TaskExecutionGrantView>('POST', '/v1/task-execution-grants', input)
}

export async function revokeTaskExecutionGrant(
  grantId: string,
  input: RevokeTaskExecutionGrantRequest = {},
): Promise<TaskExecutionGrantView> {
  return await mutateResult<TaskExecutionGrantView>(
    'POST',
    `/v1/task-execution-grants/${encodeURIComponent(grantId)}/revoke`,
    input,
  )
}
