/** PWA transport for group-scoped Baidu backup APIs. */

import type {
  CompleteGroupBackupAuthorizationRequest,
  GroupBackupConnectionView,
  GroupBackupJobView,
  GroupBackupPreviewView,
  StartGroupBackupAuthorizationRequest,
  StartGroupBackupAuthorizationResult,
  StartGroupBackupRequest,
  UpdateGroupBackupConnectionRequest,
  GroupRestoreView,
  RequestGroupRestoreRequest,
} from '@she/protocol'
import { apiBase, getResult, mutateResult } from './http.js'

export async function loadGroupBackupConnection(groupId: string, signal?: AbortSignal): Promise<GroupBackupConnectionView | undefined> {
  return await getResult<GroupBackupConnectionView | undefined>(`/v1/agent-groups/${encodeURIComponent(groupId)}/backup/connection`, signal)
}

export async function startGroupBackupAuthorization(groupId: string, input: StartGroupBackupAuthorizationRequest = {}): Promise<StartGroupBackupAuthorizationResult> {
  return await mutateResult<StartGroupBackupAuthorizationResult>('POST', `/v1/agent-groups/${encodeURIComponent(groupId)}/backup/baidu/authorize/start`, input)
}

export async function completeGroupBackupAuthorization(groupId: string, input: CompleteGroupBackupAuthorizationRequest): Promise<GroupBackupConnectionView> {
  return await mutateResult<GroupBackupConnectionView>('POST', `/v1/agent-groups/${encodeURIComponent(groupId)}/backup/baidu/authorize/complete`, input)
}

export async function updateGroupBackupConnection(groupId: string, input: UpdateGroupBackupConnectionRequest): Promise<GroupBackupConnectionView> {
  return await mutateResult<GroupBackupConnectionView>('PATCH', `/v1/agent-groups/${encodeURIComponent(groupId)}/backup/connection`, input)
}

export async function disconnectGroupBackup(groupId: string): Promise<boolean> {
  const value = await mutateResult<{ readonly disconnected: boolean }>('DELETE', `/v1/agent-groups/${encodeURIComponent(groupId)}/backup/connection`, {})
  return value.disconnected
}

export async function previewGroupBackup(groupId: string): Promise<GroupBackupPreviewView> {
  return await mutateResult<GroupBackupPreviewView>('POST', `/v1/agent-groups/${encodeURIComponent(groupId)}/backups/preview`, {})
}

export async function startGroupBackup(groupId: string, input: StartGroupBackupRequest): Promise<GroupBackupJobView> {
  return await mutateResult<GroupBackupJobView>('POST', `/v1/agent-groups/${encodeURIComponent(groupId)}/backups`, input)
}

export async function loadGroupBackupJobs(groupId: string, signal?: AbortSignal): Promise<readonly GroupBackupJobView[]> {
  return await getResult<readonly GroupBackupJobView[]>(`/v1/agent-groups/${encodeURIComponent(groupId)}/backups`, signal)
}

export async function loadGroupBackupJob(groupId: string, jobId: string, signal?: AbortSignal): Promise<GroupBackupJobView | undefined> {
  return await getResult<GroupBackupJobView | undefined>(`/v1/agent-groups/${encodeURIComponent(groupId)}/backups/${encodeURIComponent(jobId)}`, signal)
}


export async function requestGroupRestore(groupId: string, input: RequestGroupRestoreRequest): Promise<GroupRestoreView> {
  return await mutateResult<GroupRestoreView>('POST', `/v1/agent-groups/${encodeURIComponent(groupId)}/restores`, input)
}

export async function approveGroupRestore(groupId: string, restoreId: string): Promise<GroupRestoreView> {
  return await mutateResult<GroupRestoreView>('POST', `/v1/agent-groups/${encodeURIComponent(groupId)}/restores/${encodeURIComponent(restoreId)}/approve`, {})
}

export async function rejectGroupRestore(groupId: string, restoreId: string): Promise<GroupRestoreView> {
  return await mutateResult<GroupRestoreView>('POST', `/v1/agent-groups/${encodeURIComponent(groupId)}/restores/${encodeURIComponent(restoreId)}/reject`, {})
}

export async function loadGroupRestores(groupId: string, signal?: AbortSignal): Promise<readonly GroupRestoreView[]> {
  return await getResult<readonly GroupRestoreView[]>(`/v1/agent-groups/${encodeURIComponent(groupId)}/restores`, signal)
}

export async function loadGroupRestore(groupId: string, restoreId: string, signal?: AbortSignal): Promise<GroupRestoreView | undefined> {
  return await getResult<GroupRestoreView | undefined>(`/v1/agent-groups/${encodeURIComponent(groupId)}/restores/${encodeURIComponent(restoreId)}`, signal)
}
