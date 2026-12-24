/** Control-plane views for broker-managed shared workspaces. */

import type { SandboxStatus } from './sandbox.js'

/** Mount mode requested for one Agent's sandbox. At most one Agent may hold rw. */
export type SharedWorkspaceMountMode = 'ro' | 'rw'

export interface CreateSharedWorkspaceRequest {
  /** Optional stable resource id; generated when omitted. */
  readonly id?: string
  /** Human-readable name shown in API/UI. */
  readonly name?: string
  /** When set, only this Agent may mount the workspace read-write. */
  readonly ownerAgentId?: string
  /** Optional absolute epoch milliseconds for automatic cleanup once unmounted. */
  readonly expiresAt?: number
}

export interface UpdateSharedWorkspaceBindingRequest {
  readonly mode: SharedWorkspaceMountMode
  /**
   * Allow the control plane to stop, recreate and restart a running idle
   * sandbox so the new mount takes effect. Defaults to false; when false a
   * running sandbox fails closed with a conflict.
   */
  readonly rebind?: boolean
}

export interface SharedWorkspaceBindingView {
  readonly agentId: string
  readonly sandboxName: string
  readonly mode: SharedWorkspaceMountMode
  readonly sandboxStatus: SandboxStatus
}

export interface SharedWorkspaceFileView {
  readonly resourceId: string
  readonly relativePath: string
  readonly bytes: number
  readonly sha256: string
}

export interface SharedWorkspaceView {
  readonly id: string
  readonly name: string
  readonly ownerAgentId?: string
  /** Container-visible mount path, e.g. /shared/<id>. */
  readonly mountPath: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly expiresAt?: number
  readonly bindings: readonly SharedWorkspaceBindingView[]
}

/** Trigger on-demand reconciliation of automatic per-Agent Team shared folders. */
export interface SyncTeamSharedFoldersRequest {
  readonly teamGroupId: string
  /** Allow stop/recreate/start of idle running sandboxes. Defaults to true. */
  readonly rebind?: boolean
}

/** One-click Team shared-space creation alias with the same idempotent contract. */
export type EnsureTeamSharedSpaceRequest = SyncTeamSharedFoldersRequest

export interface AgentSharedFolderMountResultView {
  readonly agentId: string
  readonly resourceId: string
  readonly mountPath: string
  readonly sandboxName?: string
  readonly status: 'ok' | 'skipped' | 'failed'
  readonly changed?: boolean
  readonly folderCreated?: boolean
  readonly reason?: string
}

export interface TeamSharedFolderSyncView {
  readonly teamGroupId: string
  readonly memberCount: number
  readonly results: readonly AgentSharedFolderMountResultView[]
}

/** Owner/admin-only explicit share2x for one Agent's personal shared folder. */
export interface SharePersonalSharedFolderRequest {
  readonly targetAgentId: string
  /** Allow stop/recreate/start of an idle running sandbox. Defaults to true. */
  readonly rebind?: boolean
}

/**
 * Remove shared mounts from a sandbox without recreating its old image.
 * The sandbox must be stopped (or `stopIfRunning` must be explicitly set);
 * the old container is removed, persistent data is preserved, and the
 * sandbox is marked `pendingRecreate` so it can never start stale mounts.
 */
export interface SharedWorkspacePolicyDetachRequest {
  readonly agentId: string
  /** Stop a running sandbox before policy detach. Defaults to false. */
  readonly stopIfRunning?: boolean
  /** Allow stopping a sandbox with active Agent work. Requires explicit confirmation. */
  readonly force?: boolean
}

/** One sandbox blocking deletion of a shared workspace. */
export interface SharedWorkspaceDeletionBlockerView {
  readonly agentId: string
  readonly sandboxName: string
  readonly mode: SharedWorkspaceMountMode
  readonly sandboxStatus: SandboxStatus
  readonly pendingRecreate: boolean
  readonly canPolicyDetach: boolean
  readonly requiresStop: boolean
  readonly activeWork: boolean
  readonly detail?: string
}

/** Structured deletion precheck for a shared workspace. */
export interface SharedWorkspaceDeletionView {
  readonly resourceId: string
  readonly deletable: boolean
  readonly blockers: readonly SharedWorkspaceDeletionBlockerView[]
}
