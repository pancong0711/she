/** Control-plane API for broker-managed shared workspaces. */

import type {
  CreateSharedWorkspaceRequest,
  SharePersonalSharedFolderRequest,
  SharedWorkspaceDeletionView,
  SharedWorkspaceFileView,
  SharedWorkspacePolicyDetachRequest,
  SharedWorkspaceView,
  SharedTopologyView,
  CrossTeamCoordinatorShareRequest,
  CrossTeamCoordinatorShareView,
  SharedTopologyApplyRequest,
  SharedTopologyApplyResult,
  SyncTeamSharedFoldersRequest,
  TeamSharedFolderSyncView,
  UpdateSharedWorkspaceBindingRequest,
} from '@she/protocol'
import { apiBase, getResult, invalidateQueries, localActionHeaders, mutateResult } from './http.js'

export type {
  CreateSharedWorkspaceRequest,
  SharedWorkspaceBindingView,
  SharedWorkspaceDeletionBlockerView,
  SharedWorkspaceDeletionView,
  SharedWorkspaceFileView,
  SharedWorkspaceMountMode,
  SharedWorkspacePolicyDetachRequest,
  SharedWorkspaceView,
  SharePersonalSharedFolderRequest,
  SyncTeamSharedFoldersRequest,
  TeamSharedFolderSyncView,
  UpdateSharedWorkspaceBindingRequest,
} from '@she/protocol'

export async function loadSharedWorkspaces(signal?: AbortSignal): Promise<readonly SharedWorkspaceView[]> {
  return await getResult<readonly SharedWorkspaceView[]>('/v1/shared-workspaces', signal)
}

export async function createSharedWorkspace(input: CreateSharedWorkspaceRequest): Promise<SharedWorkspaceView> {
  return await mutateResult<SharedWorkspaceView>('POST', '/v1/shared-workspaces', input)
}

export async function deleteSharedWorkspace(resourceId: string, purge = false): Promise<void> {
  await mutateResult<null>(
    'DELETE',
    `/v1/shared-workspaces/${encodeURIComponent(resourceId)}?purge=${String(purge)}`,
  )
}

export async function getSharedWorkspaceDeletionPlan(
  resourceId: string,
): Promise<SharedWorkspaceDeletionView> {
  return await getResult<SharedWorkspaceDeletionView>(
    `/v1/shared-workspaces/${encodeURIComponent(resourceId)}/deletion-plan`,
  )
}

export async function detachSharedWorkspacePolicy(
  resourceId: string,
  input: SharedWorkspacePolicyDetachRequest,
): Promise<SharedWorkspaceView> {
  return await mutateResult<SharedWorkspaceView>(
    'POST',
    `/v1/shared-workspaces/${encodeURIComponent(resourceId)}/detach-policy`,
    input,
  )
}

export async function bindSharedWorkspace(
  resourceId: string,
  agentId: string,
  input: UpdateSharedWorkspaceBindingRequest,
): Promise<SharedWorkspaceView> {
  return await mutateResult<SharedWorkspaceView>(
    'PUT',
    `/v1/shared-workspaces/${encodeURIComponent(resourceId)}/bindings/${encodeURIComponent(agentId)}`,
    input,
  )
}

export async function unbindSharedWorkspace(
  resourceId: string,
  agentId: string,
  rebind = false,
): Promise<SharedWorkspaceView> {
  return await mutateResult<SharedWorkspaceView>(
    'DELETE',
    `/v1/shared-workspaces/${encodeURIComponent(resourceId)}/bindings/${encodeURIComponent(agentId)}?rebind=${String(rebind)}`,
  )
}

/** Owner/admin-only explicit share2x for one Agent personal shared folder. */
export async function sharePersonalSharedWorkspace(
  resourceId: string,
  input: SharePersonalSharedFolderRequest,
): Promise<SharedWorkspaceView> {
  return await mutateResult<SharedWorkspaceView>(
    'POST',
    `/v1/shared-workspaces/${encodeURIComponent(resourceId)}/share`,
    input,
  )
}

export async function syncTeamSharedFolders(
  input: SyncTeamSharedFoldersRequest,
): Promise<TeamSharedFolderSyncView> {
  return await mutateResult<TeamSharedFolderSyncView>('POST', '/v1/shared-workspaces/team-sync', input)
}

/** One-click create/sync the Team shared space (star topology). */
export async function ensureTeamSharedSpace(
  input: import('@she/protocol').EnsureTeamSharedSpaceRequest,
): Promise<TeamSharedFolderSyncView> {
  return await mutateResult<TeamSharedFolderSyncView>('POST', '/v1/shared-workspaces/team-shared-space', input)
}

export async function uploadSharedWorkspaceFile(
  resourceId: string,
  relativePath: string,
  file: File,
): Promise<SharedWorkspaceFileView> {
  invalidateQueries()
  let response: Response
  try {
    response = await fetch(
      `${apiBase()}/v1/shared-workspaces/${encodeURIComponent(resourceId)}/files?relativePath=${encodeURIComponent(relativePath)}`,
      {
        method: 'POST',
        headers: {
          ...localActionHeaders(),
          'content-type': file.type === '' ? 'application/octet-stream' : file.type,
        },
        body: file,
        cache: 'no-store',
      },
    )
  } catch (cause) {
    throw new Error(`upload failed: ${cause instanceof Error ? cause.message : String(cause)}`)
  }
  let payload: { ok?: boolean; value?: SharedWorkspaceFileView; error?: { message?: string } }
  try {
    payload = await response.json() as typeof payload
  } catch {
    throw new Error(`upload failed: HTTP ${String(response.status)} invalid JSON`)
  }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `upload failed: HTTP ${String(response.status)}`)
  }
  invalidateQueries()
  return payload.value
}

export async function loadSharedTopology(signal?: AbortSignal): Promise<SharedTopologyView> {
  return await getResult<SharedTopologyView>('/v1/shared-topology', signal)
}

export async function shareCrossTeamCoordinator(
  input: CrossTeamCoordinatorShareRequest,
): Promise<CrossTeamCoordinatorShareView> {
  return await mutateResult<CrossTeamCoordinatorShareView>(
    'POST',
    '/v1/shared-topology/cross-team-share',
    input,
  )
}

export async function revokeCrossTeamCoordinator(
  input: CrossTeamCoordinatorShareRequest,
): Promise<CrossTeamCoordinatorShareView> {
  return await mutateResult<CrossTeamCoordinatorShareView>(
    'POST',
    '/v1/shared-topology/cross-team-revoke',
    input,
  )
}

export async function applySharedTopology(
  input: SharedTopologyApplyRequest,
): Promise<SharedTopologyApplyResult> {
  return await mutateResult<SharedTopologyApplyResult>('POST', '/v1/shared-topology/apply', input)
}
