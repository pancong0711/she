/** User-approved group backup restore into an isolated staging directory. */

import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import type { GroupBackupActorView, GroupRestoreMode, GroupRestoreView, RequestGroupRestoreRequest } from '@she/protocol'
import { normalizeBaiduRemoteRoot } from '@she/baidu-pcs'
import { BackupDomainError, GroupBackupDb, restoreEncryptedSnapshotFromRemote } from '@she/backup'
import type { GroupBackupConnectionService } from './group-backup-connection-service.js'

export interface GroupRestoreServiceOptions {
  readonly db: GroupBackupDb
  readonly connections: GroupBackupConnectionService
  readonly restoreRoot: string
  readonly now?: () => number
  readonly idFactory?: (prefix: string) => string
}

export class GroupRestoreService {
  private readonly now: () => number
  private readonly idFactory: (prefix: string) => string

  constructor(private readonly options: GroupRestoreServiceOptions) {
    this.now = options.now ?? Date.now
    this.idFactory = options.idFactory ?? (prefix => `${prefix}-${randomBytes(12).toString('hex')}`)
  }

  request(groupId: string, input: RequestGroupRestoreRequest, actor: GroupBackupActorView): GroupRestoreView {
    if (input.mode !== 'download-only' && input.mode !== 'restore-to-new-path') {
      throw new BackupDomainError('invalid_request', 'invalid restore mode')
    }
    const job = this.options.db.findJobBySnapshotId(groupId, input.snapshotId)
    if (job === undefined) throw new BackupDomainError('not_found', `backup snapshot not found: ${input.snapshotId}`)
    const now = this.now()
    const restore: GroupRestoreView = {
      id: this.idFactory('group-restore'),
      schema: 1,
      groupId,
      snapshotId: input.snapshotId,
      requestedBy: actor,
      mode: input.mode as GroupRestoreMode,
      state: 'pending_approval',
      ...(input.pathPrefix?.trim() === undefined || input.pathPrefix.trim() === '' ? {} : { pathPrefix: input.pathPrefix.trim() }),
      createdAt: now,
      updatedAt: now,
    }
    this.options.db.saveRestore(restore)
    return restore
  }

  approve(restoreId: string, approvedBy: string): GroupRestoreView {
    const current = this.options.db.getRestore(restoreId)
    if (current === undefined) throw new BackupDomainError('not_found', `group restore not found: ${restoreId}`)
    if (current.state !== 'pending_approval') throw new BackupDomainError('conflict', 'group restore is not awaiting approval')
    const now = this.now()
    const approved: GroupRestoreView = {
      ...current,
      state: 'approved',
      approvedBy,
      targetPath: join(this.options.restoreRoot, current.id),
      updatedAt: now,
    }
    this.options.db.saveRestore(approved)
    void this.execute(approved).catch(() => undefined)
    return approved
  }

  reject(restoreId: string, rejectedBy: string): GroupRestoreView {
    const current = this.options.db.getRestore(restoreId)
    if (current === undefined) throw new BackupDomainError('not_found', `group restore not found: ${restoreId}`)
    if (current.state !== 'pending_approval') throw new BackupDomainError('conflict', 'group restore is not awaiting approval')
    const now = this.now()
    const rejected: GroupRestoreView = { ...current, state: 'rejected', approvedBy: rejectedBy, updatedAt: now }
    this.options.db.saveRestore(rejected)
    return rejected
  }

  get(restoreId: string): GroupRestoreView | undefined {
    return this.options.db.getRestore(restoreId)
  }

  list(groupId: string): readonly GroupRestoreView[] {
    return this.options.db.listRestoresByGroup(groupId)
  }

  /** Resume approved/downloading restores that were interrupted by a restart. */
  recoverInterrupted(): number {
    const recoverable = this.options.db.listAllRestores()
      .filter(restore => restore.state === 'approved' || restore.state === 'downloading')
    for (const restore of recoverable) {
      const resumed: GroupRestoreView = { ...restore, state: 'approved', updatedAt: this.now() }
      this.options.db.saveRestore(resumed)
      void this.execute(resumed).catch(() => undefined)
    }
    return recoverable.length
  }

  private async execute(initial: GroupRestoreView): Promise<void> {
    let restore = initial
    const update = (patch: Partial<GroupRestoreView>): void => {
      restore = { ...restore, ...patch, updatedAt: this.now() }
      this.options.db.saveRestore(restore)
    }
    try {
      const job = this.options.db.findJobBySnapshotId(restore.groupId, restore.snapshotId)
      if (job === undefined || job.remoteRoot === undefined) throw new Error('backup job or remote root is missing')
      const remoteRoot = normalizeBaiduRemoteRoot(job.remoteRoot)
      const targetPath = restore.targetPath ?? join(this.options.restoreRoot, restore.id)
      update({ state: 'downloading', targetPath })
      const key = await this.options.connections.encryptionKeyForGroup(restore.groupId)
      const store = this.options.connections.remoteStoreForGroup(restore.groupId)
      const result = await restoreEncryptedSnapshotFromRemote({
        remoteRoot,
        snapshotId: restore.snapshotId,
        store,
        encryptionKey: key,
        workRoot: `${targetPath}.work`,
        targetRoot: targetPath,
        ...(restore.pathPrefix === undefined ? {} : { pathPrefix: restore.pathPrefix }),
      })
      update({ state: 'verified' })
      update({ state: 'staged', stagingPath: result.targetRoot })
    } catch (error) {
      update({ state: 'failed', error: error instanceof Error ? error.message : String(error) })
    }
  }
}
