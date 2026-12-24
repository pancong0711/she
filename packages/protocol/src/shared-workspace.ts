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

/** Derived Team/membership view for the shared-folder topology graph. */
export interface SharedTopologyTeamView {
  readonly teamId: string
  readonly name: string
  readonly coordinatorAgentId?: string
  readonly memberAgentIds: readonly string[]
}

export interface SharedTopologyRoleView {
  readonly teamId: string
  readonly role: 'coordinator' | 'worker'
}

export interface SharedTopologyPersonalFolderView {
  readonly resourceId: string
  readonly name: string
  readonly mountPath: string
  /** System-created per-Agent folder, not a manually created shared workspace. */
  readonly source: 'system-auto'
  readonly mounted: boolean
  readonly readOnly: boolean
}

export interface SharedTopologyAgentNodeView {
  readonly agentId: string
  readonly displayName: string
  readonly sandboxName?: string
  readonly enabled: boolean
  readonly health: 'healthy' | 'degraded' | 'unhealthy' | 'unknown'
  readonly rolesByTeam: readonly SharedTopologyRoleView[]
  readonly personalFolder?: SharedTopologyPersonalFolderView
}

export interface SharedTopologyWorkspaceBindingView {
  readonly agentId: string
  readonly sandboxName: string
  readonly mode: SharedWorkspaceMountMode
  readonly sandboxStatus: SandboxStatus
  readonly pendingRecreate: boolean
}

export interface SharedTopologyWorkspaceNodeView {
  readonly resourceId: string
  readonly name: string
  readonly ownerAgentId?: string
  readonly mountPath: string
  readonly source: 'manual'
  readonly expiresAt?: number
  readonly bindings: readonly SharedTopologyWorkspaceBindingView[]
}

export type SharedTopologyNodeRef =
  | { readonly kind: 'agent'; readonly id: string }
  | { readonly kind: 'personal-folder'; readonly id: string }
  | { readonly kind: 'workspace'; readonly id: string }

export type SharedTopologyEdgeKind =
  | 'personal-folder-owner'
  | 'team-star'
  | 'workspace-mount'
  | 'cross-team-coordinator'

export interface SharedTopologyEdgeView {
  readonly edgeId: string
  readonly kind: SharedTopologyEdgeKind
  readonly source: SharedTopologyNodeRef
  readonly target: SharedTopologyNodeRef
  readonly mode: SharedWorkspaceMountMode
  /** Derived edges cannot be edited directly; users change the source relationship. */
  readonly editable: boolean
  readonly derived: boolean
  readonly teamId?: string
  readonly status: 'applied' | 'drift'
  readonly statusReason?: string
}

/** Bounded host-side collaboration evidence for two Agents. No file contents or secrets. */
export interface SharedTopologyCollaborationView {
  /** Canonical orientation (lexicographically smaller Agent id first). */
  readonly sourceAgentId: string
  readonly targetAgentId: string
  /** Host-observed delegated task edges between the two Agents. */
  readonly taskInteractions: number
  /** Output files produced by tasks on that interaction edge. */
  readonly outputFiles: number
  readonly outputBytes: number
  /** Sum of squared file sizes in bytes²; consumers must log-compress it. */
  readonly outputByteSquareSum: number
}

/** Read-only projection of shared-folder topology; never a second source of truth. */
export interface SharedTopologyView {
  readonly schema: 1
  readonly generatedAt: number
  readonly teams: readonly SharedTopologyTeamView[]
  readonly agents: readonly SharedTopologyAgentNodeView[]
  readonly workspaces: readonly SharedTopologyWorkspaceNodeView[]
  readonly edges: readonly SharedTopologyEdgeView[]
  readonly warnings: readonly string[]
  /** Optional bounded collaboration signals used only as a secondary layout hint. */
  readonly collaboration?: readonly SharedTopologyCollaborationView[]
}

/** Owner/admin request to create or revoke one directed cross-Team Coordinator read-only share. */
export interface CrossTeamCoordinatorShareRequest {
  readonly sourceAgentId: string
  readonly targetAgentId: string
  /** Optional disambiguation when an Agent coordinates multiple Teams. */
  readonly sourceTeamId?: string
  readonly targetTeamId?: string
}

export interface CrossTeamCoordinatorShareView {
  readonly action: 'shared' | 'revoked'
  readonly sourceAgentId: string
  readonly targetAgentId: string
  readonly sourceTeamId?: string
  readonly targetTeamId?: string
  readonly resourceId: string
  readonly mountPath: string
  readonly mode: 'ro'
  readonly binding?: {
    readonly agentId: string
    readonly sandboxName: string
    readonly mode: 'ro'
    readonly sandboxStatus: SandboxStatus
  }
}

/** One explicit topology mutation in a Save & Apply request. */
export type SharedTopologyApplyOperation =
  | {
      readonly kind: 'team-sync'
      readonly teamGroupId: string
      readonly rebind?: boolean
    }
  | {
      readonly kind: 'workspace-bind'
      readonly resourceId: string
      readonly agentId: string
      readonly mode: SharedWorkspaceMountMode
      readonly rebind?: boolean
    }
  | {
      readonly kind: 'workspace-unbind'
      readonly resourceId: string
      readonly agentId: string
      readonly rebind?: boolean
    }
  | {
      readonly kind: 'cross-team-share'
      readonly sourceAgentId: string
      readonly targetAgentId: string
      readonly sourceTeamId?: string
      readonly targetTeamId?: string
    }
  | {
      readonly kind: 'cross-team-revoke'
      readonly sourceAgentId: string
      readonly targetAgentId: string
      readonly sourceTeamId?: string
      readonly targetTeamId?: string
    }

export interface SharedTopologyApplyRequest {
  readonly operations: readonly SharedTopologyApplyOperation[]
}

export interface SharedTopologyApplyItemResult {
  readonly index: number
  readonly kind: SharedTopologyApplyOperation['kind']
  readonly status: 'applied' | 'failed'
  readonly reason?: string
}

export interface SharedTopologyApplyResult {
  readonly applied: number
  readonly failed: number
  readonly results: readonly SharedTopologyApplyItemResult[]
}
