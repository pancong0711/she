/** Structured, provider-independent group workspace snapshot contracts. */

import type { GroupBackupSourceKind } from '@she/protocol'

export interface BackupSourceInput {
  readonly id: string
  readonly kind: GroupBackupSourceKind
  readonly rootPath: string
  readonly logicalRoot: string
  readonly agentId?: string
  readonly agentSessionId?: string
  readonly taskId?: string
  readonly sandboxName?: string
}

export interface BackupSourceSummary {
  readonly id: string
  readonly kind: GroupBackupSourceKind
  readonly logicalRoot: string
  readonly agentId?: string
  readonly agentSessionId?: string
  readonly taskId?: string
  readonly sandboxName?: string
  readonly status: 'available' | 'missing' | 'unavailable'
  readonly fileCount: number
  readonly totalBytes: number
  readonly warnings: readonly string[]
}

export interface BackupFileEntry {
  readonly sourceId: string
  readonly logicalPath: string
  readonly relativePath: string
  readonly type: 'file' | 'symlink'
  readonly size: number
  readonly sha256: string
  readonly mode: number
  readonly mtimeMs: number
  /** Only present for symlink entries. */
  readonly linkTarget?: string
}

export interface BackupManifest {
  readonly schema: 1
  readonly snapshotId: string
  readonly groupId: string
  readonly createdAt: number
  readonly sources: readonly BackupSourceSummary[]
  readonly files: readonly BackupFileEntry[]
  readonly objectCount: number
  readonly totalBytes: number
  readonly scopeDigest: string
}

export interface BuildSnapshotInput {
  readonly stagingRoot: string
  readonly groupId: string
  readonly snapshotId: string
  readonly sources: readonly BackupSourceInput[]
  readonly exclude?: readonly string[]
  readonly signal?: AbortSignal
  readonly now?: () => number
}

export interface BuildSnapshotResult {
  readonly manifest: BackupManifest
  readonly manifestPath: string
  readonly catalogPath: string
  readonly objectsRoot: string
}

export interface VerifySnapshotResult {
  readonly ok: boolean
  readonly checkedFiles: number
  readonly checkedObjects: number
  readonly issues: readonly string[]
}
