/** Worker-pool grant management API for the PWA. */

import type {
  CreateWorkerGrantRequest,
  UpdateWorkerGrantRequest,
  WorkerGrantView,
} from '@she/protocol'
import { getResult, mutateResult } from './http.js'

export async function loadWorkerGrants(
  groupId?: string,
  signal?: AbortSignal,
): Promise<readonly WorkerGrantView[]> {
  const suffix = groupId === undefined || groupId.trim() === ''
    ? ''
    : `?groupId=${encodeURIComponent(groupId.trim())}`
  return await getResult<readonly WorkerGrantView[]>(`/v1/worker-grants${suffix}`, signal)
}

export async function createWorkerGrant(input: CreateWorkerGrantRequest): Promise<WorkerGrantView> {
  return await mutateResult<WorkerGrantView>('POST', '/v1/worker-grants', input)
}

export async function updateWorkerGrant(grantId: string, input: UpdateWorkerGrantRequest): Promise<WorkerGrantView> {
  return await mutateResult<WorkerGrantView>('PATCH', `/v1/worker-grants/${encodeURIComponent(grantId)}`, input)
}

export async function revokeWorkerGrant(grantId: string): Promise<WorkerGrantView> {
  return await mutateResult<WorkerGrantView>('POST', `/v1/worker-grants/${encodeURIComponent(grantId)}/revoke`)
}
