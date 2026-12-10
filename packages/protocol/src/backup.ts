/** Group-scoped cloud backup contracts shared by PWA, CLI, gateway and agent tools. */

export type GroupBackupProvider = 'baidu'

export type GroupBackupConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reauth_required'
  | 'error'

/** Public connection metadata. Secret tokens and credential refs never appear here. */
export interface GroupBackupConnectionView {
  readonly id: string
  readonly schema: 1
  readonly groupId: string
  readonly provider: GroupBackupProvider
  readonly status: GroupBackupConnectionStatus
  /** Provider-specific account label safe for display. */
  readonly displayAccount?: string
  /** Stable account fingerprint; may be shared by multiple group bindings. */
  readonly accountFingerprint?: string
  /** User-selected directory under /apps/RemoteSync for this group. */
  readonly remoteRoot?: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly lastVerifiedAt?: number
  readonly lastError?: string
}

export interface StartGroupBackupAuthorizationRequest {
  /** Optional provider-specific redirect URI. */
  readonly redirectUri?: string
  /** User-selected directory under /apps/RemoteSync for this group. */
  readonly remoteRoot?: string
}

export interface StartGroupBackupAuthorizationResult {
  readonly authorizationUrl: string
  readonly state: string
  readonly expiresAt: number
}

export interface CompleteGroupBackupAuthorizationRequest {
  readonly code: string
  readonly state: string
  readonly redirectUri?: string
}

export interface UpdateGroupBackupConnectionRequest {
  /** Absolute provider namespace path selected by the user. */
  readonly remoteRoot?: string
}

export type GroupBackupSourceKind =
  | 'agent-workspace'
  | 'leader-sandbox-workspace'
  | 'task-sandbox-workspace'

/** Resolved workspace source recorded for audit and restore. */
export interface GroupBackupSourceView {
  readonly kind: GroupBackupSourceKind
  readonly sourceId: string
  readonly agentId?: string
  readonly agentSessionId?: string
  readonly taskId?: string
  readonly sandboxName?: string
  readonly logicalRoot: string
  readonly fileCount: number
  readonly totalBytes: number
  readonly status: 'available' | 'missing' | 'unavailable'
  readonly warning?: string
}

export type GroupBackupMode = 'full' | 'incremental'

export interface PreviewGroupBackupRequest {
  readonly mode?: GroupBackupMode
}

export interface GroupBackupPreviewView {
  readonly previewId: string
  readonly schema: 1
  readonly groupId: string
  readonly generatedAt: number
  /** Current active leader at preview time, when leadership is configured. */
  readonly leaderAgentId?: string
  readonly leaderEpoch?: number
  readonly sources: readonly GroupBackupSourceView[]
  readonly fileCount: number
  readonly totalBytes: number
  readonly warnings: readonly string[]
  /** Digest binds a run request to the exact previewed source set. */
  readonly scopeDigest: string
}

export interface StartGroupBackupRequest {
  readonly previewId: string
  readonly scopeDigest: string
  readonly mode?: GroupBackupMode
  readonly note?: string
}

export type GroupBackupJobState =
  | 'queued'
  | 'capturing'
  | 'encrypting'
  | 'uploading'
  | 'verifying'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

export interface GroupBackupProgressView {
  readonly filesTotal: number
  readonly filesDone: number
  readonly bytesTotal: number
  readonly bytesUploaded: number
}

export interface GroupBackupActorView {
  readonly kind: 'user' | 'agent'
  readonly id: string
  readonly channel: 'pwa' | 'cli' | 'feishu' | 'dingtalk' | 'api' | 'agent'
}

export interface GroupBackupJobView {
  readonly id: string
  readonly schema: 1
  readonly groupId: string
  readonly requestedBy: GroupBackupActorView
  readonly mode: GroupBackupMode
  readonly state: GroupBackupJobState
  readonly progress: GroupBackupProgressView
  readonly snapshotId?: string
  readonly remoteRoot?: string
  readonly error?: string
  readonly createdAt: number
  readonly startedAt?: number
  readonly finishedAt?: number
}

export interface GroupBackupSnapshotView {
  readonly id: string
  readonly schema: 1
  readonly groupId: string
  readonly createdAt: number
  readonly leaderAgentId?: string
  readonly leaderEpoch?: number
  readonly fileCount: number
  readonly totalBytes: number
  readonly objectCount: number
  readonly remoteRoot: string
}

export interface GroupBackupFileView {
  readonly path: string
  readonly size: number
  readonly sha256: string
  readonly objectId: string
}

export interface GroupBackupCatalogPageView {
  readonly snapshotId: string
  readonly prefix: string
  readonly entries: readonly GroupBackupFileView[]
  readonly nextCursor?: string
}

export type GroupRestoreMode = 'download-only' | 'restore-to-new-path'

export interface RequestGroupRestoreRequest {
  readonly snapshotId: string
  readonly mode: GroupRestoreMode
  /** Logical path prefix to restore; omitted means whole snapshot. */
  readonly pathPrefix?: string
  readonly note?: string
}

export type GroupRestoreState =
  | 'pending_approval'
  | 'approved'
  | 'downloading'
  | 'verified'
  | 'staged'
  | 'completed'
  | 'rejected'
  | 'failed'

export interface GroupRestoreView {
  readonly id: string
  readonly schema: 1
  readonly groupId: string
  readonly snapshotId: string
  readonly requestedBy: GroupBackupActorView
  readonly mode: GroupRestoreMode
  readonly state: GroupRestoreState
  readonly pathPrefix?: string
  readonly targetPath?: string
  readonly stagingPath?: string
  readonly approvedBy?: string
  readonly error?: string
  readonly createdAt: number
  readonly updatedAt: number
}
