/** Shared execution service used by PWA, CLI, gateway commands and leader tools. */

import { randomUUID } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  GroupBackupActorView,
  GroupBackupJobState,
  GroupBackupJobView,
  GroupBackupPreviewView,
  GroupBackupSourceView,
} from '@she/protocol'
import { deriveBackupEncryptionKey, encryptBackupSnapshot } from './crypto.js'
import { BackupDomainError } from './errors.js'
import { buildBackupSnapshot, computeBackupScopeDigest } from './snapshot-builder.js'
import type { BackupSourceInput } from './types.js'
import { uploadEncryptedSnapshot, type RemoteBlobStore } from './uploader.js'

export interface GroupBackupSourceResolution {
  readonly sources: readonly BackupSourceInput[]
  readonly leaderAgentId?: string
  readonly leaderEpoch?: number
  readonly warnings?: readonly string[]
}

export interface GroupBackupSourceProvider {
  resolve(groupId: string): Promise<GroupBackupSourceResolution>
}

export interface GroupBackupRecoveryContext {
  /** Frozen source scope captured at start; required to safely requeue a crash. */
  readonly sources: readonly BackupSourceInput[]
}

export interface GroupBackupJobStore {
  save(job: GroupBackupJobView): Promise<void> | void
  get(jobId: string): Promise<GroupBackupJobView | undefined> | GroupBackupJobView | undefined
  listByGroup(groupId: string): Promise<readonly GroupBackupJobView[]> | readonly GroupBackupJobView[]
  /** Used on startup to recover jobs left non-terminal by a crash. */
  listAll?(): Promise<readonly GroupBackupJobView[]> | readonly GroupBackupJobView[]
  saveRecoveryContext?(jobId: string, context: GroupBackupRecoveryContext): Promise<void> | void
  getRecoveryContext?(jobId: string): Promise<GroupBackupRecoveryContext | undefined> | GroupBackupRecoveryContext | undefined
}

export class InMemoryGroupBackupJobStore implements GroupBackupJobStore {
  private readonly jobs = new Map<string, GroupBackupJobView>()
  private readonly recovery = new Map<string, GroupBackupRecoveryContext>()

  save(job: GroupBackupJobView): void {
    this.jobs.set(job.id, job)
  }

  get(jobId: string): GroupBackupJobView | undefined {
    return this.jobs.get(jobId)
  }

  listByGroup(groupId: string): readonly GroupBackupJobView[] {
    return [...this.jobs.values()].filter(job => job.groupId === groupId).sort((left, right) => right.createdAt - left.createdAt)
  }

  listAll(): readonly GroupBackupJobView[] {
    return [...this.jobs.values()].sort((left, right) => right.createdAt - left.createdAt)
  }

  saveRecoveryContext(jobId: string, context: GroupBackupRecoveryContext): void {
    this.recovery.set(jobId, context)
  }

  getRecoveryContext(jobId: string): GroupBackupRecoveryContext | undefined {
    return this.recovery.get(jobId)
  }
}

export interface GroupBackupServiceOptions {
  readonly sourceProvider: GroupBackupSourceProvider
  readonly jobs: GroupBackupJobStore
  readonly workRoot: string
  readonly encryptionKeyForGroup: (groupId: string) => Promise<string | Buffer> | string | Buffer
  readonly remoteRootForGroup: (groupId: string) => Promise<string> | string
  readonly remoteStoreForGroup: (groupId: string) => Promise<RemoteBlobStore> | RemoteBlobStore
  readonly now?: () => number
  readonly idFactory?: (prefix: string) => string
  /** Called after a job is created and its source set is frozen. */
  readonly onJobStarted?: (job: GroupBackupJobView, sources: readonly BackupSourceInput[]) => Promise<void> | void
  /** Called after a job reaches a terminal state. Must not mask the job result. */
  readonly onJobFinished?: (job: GroupBackupJobView) => Promise<void> | void
}

export interface RunGroupBackupInput {
  readonly groupId: string
  readonly previewId: string
  readonly scopeDigest: string
  readonly actor: GroupBackupActorView
  readonly note?: string
}

function previewIdOf(scopeDigest: string): string {
  return `preview-${scopeDigest.slice(0, 24)}`
}

function sourceView(source: BackupSourceInput): GroupBackupSourceView {
  return {
    kind: source.kind,
    sourceId: source.id,
    ...(source.agentId === undefined ? {} : { agentId: source.agentId }),
    ...(source.agentSessionId === undefined ? {} : { agentSessionId: source.agentSessionId }),
    ...(source.taskId === undefined ? {} : { taskId: source.taskId }),
    ...(source.sandboxName === undefined ? {} : { sandboxName: source.sandboxName }),
    logicalRoot: source.logicalRoot,
    fileCount: 0,
    totalBytes: 0,
    status: 'available',
  }
}

export class GroupBackupService {
  private readonly now: () => number
  private readonly idFactory: (prefix: string) => string

  constructor(private readonly options: GroupBackupServiceOptions) {
    this.now = options.now ?? Date.now
    this.idFactory = options.idFactory ?? (prefix => `${prefix}-${randomUUID()}`)
  }

  async preview(groupId: string): Promise<GroupBackupPreviewView> {
    const normalizedGroupId = groupId.trim()
    if (normalizedGroupId === '') throw new BackupDomainError('invalid_request', 'groupId must not be empty')
    const resolved = await this.options.sourceProvider.resolve(normalizedGroupId)
    if (resolved.sources.length === 0) throw new BackupDomainError('invalid_request', 'group backup scope contains no associated workspace sources')
    const scopeDigest = computeBackupScopeDigest(resolved.sources)
    return {
      previewId: previewIdOf(scopeDigest),
      schema: 1,
      groupId: normalizedGroupId,
      generatedAt: this.now(),
      ...(resolved.leaderAgentId === undefined ? {} : { leaderAgentId: resolved.leaderAgentId }),
      ...(resolved.leaderEpoch === undefined ? {} : { leaderEpoch: resolved.leaderEpoch }),
      sources: resolved.sources.map(sourceView),
      fileCount: 0,
      totalBytes: 0,
      warnings: [...(resolved.warnings ?? [])],
      scopeDigest,
    }
  }

  private async prepare(input: RunGroupBackupInput): Promise<{ readonly groupId: string; readonly sources: readonly BackupSourceInput[]; readonly job: GroupBackupJobView }> {
    const groupId = input.groupId.trim()
    if (groupId === '') throw new BackupDomainError('invalid_request', 'groupId must not be empty')
    const resolved = await this.options.sourceProvider.resolve(groupId)
    if (resolved.sources.length === 0) throw new BackupDomainError('invalid_request', 'group backup scope contains no associated workspace sources')
    const scopeDigest = computeBackupScopeDigest(resolved.sources)
    if (input.scopeDigest !== scopeDigest) throw new BackupDomainError('conflict', 'backup scope changed since preview; create a new preview')
    if (input.previewId !== previewIdOf(scopeDigest)) throw new BackupDomainError('conflict', 'backup previewId does not match the resolved scope')
    const now = this.now()
    const job: GroupBackupJobView = {
      id: this.idFactory('backup-job'),
      schema: 1,
      groupId,
      requestedBy: input.actor,
      mode: 'full',
      state: 'queued',
      progress: { filesTotal: 0, filesDone: 0, bytesTotal: 0, bytesUploaded: 0 },
      createdAt: now,
    }
    await this.options.jobs.save(job)
    await this.options.jobs.saveRecoveryContext?.(job.id, { sources: resolved.sources })
    return { groupId, sources: resolved.sources, job }
  }

  /** Start a backup and return the queued job immediately for API/UI polling. */
  async start(input: RunGroupBackupInput): Promise<GroupBackupJobView> {
    const prepared = await this.prepare(input)
    await this.options.onJobStarted?.(prepared.job, prepared.sources)
    void this.execute(prepared.job, input.groupId.trim(), prepared.sources).catch(() => undefined)
    return prepared.job
  }

  /** Test/synchronous convenience: run through completion and return the final job. */
  async run(input: RunGroupBackupInput): Promise<GroupBackupJobView> {
    const prepared = await this.prepare(input)
    return await this.execute(prepared.job, prepared.groupId, prepared.sources)
  }

  private async execute(initialJob: GroupBackupJobView, groupId: string, sources: readonly BackupSourceInput[]): Promise<GroupBackupJobView> {
    let job = initialJob
    const snapshotId = this.idFactory('snapshot')
    const update = async (patch: Partial<GroupBackupJobView>): Promise<void> => {
      job = { ...job, ...patch }
      await this.options.jobs.save(job)
    }
    const jobRoot = join(this.options.workRoot, job.id)
    const stagingRoot = join(jobRoot, 'staging')
    const encryptedRoot = join(jobRoot, 'encrypted')
    // Remove any partial staging left by a crashed attempt before resuming.
    await rm(jobRoot, { recursive: true, force: true })
    await mkdir(jobRoot, { recursive: true, mode: 0o700 })
    try {
      await update({ state: 'capturing', startedAt: this.now() })
      const built = await buildBackupSnapshot({ stagingRoot, groupId, snapshotId, sources })
      await update({
        progress: {
          filesTotal: built.manifest.files.length,
          filesDone: 0,
          bytesTotal: built.manifest.totalBytes,
          bytesUploaded: 0,
        },
      })
      await update({ state: 'encrypting' })
      const key = deriveBackupEncryptionKey(await this.options.encryptionKeyForGroup(groupId))
      await encryptBackupSnapshot(stagingRoot, encryptedRoot, key)
      await update({ state: 'uploading' })
      const remoteRoot = await this.options.remoteRootForGroup(groupId)
      const store = await this.options.remoteStoreForGroup(groupId)
      let latestProgress = job.progress
      await uploadEncryptedSnapshot({
        encryptedRoot,
        remoteRoot,
        snapshotId,
        store,
        onProgress: (uploadedBytes, totalBytes) => {
          latestProgress = {
            filesTotal: built.manifest.files.length,
            filesDone: Math.min(built.manifest.files.length, Math.floor((uploadedBytes / Math.max(1, totalBytes)) * built.manifest.files.length)),
            bytesTotal: totalBytes,
            bytesUploaded: uploadedBytes,
          }
          void update({ progress: latestProgress })
        },
      })
      await update({ state: 'verifying' })
      await update({
        state: 'succeeded',
        snapshotId,
        remoteRoot,
        finishedAt: this.now(),
        progress: {
          filesTotal: built.manifest.files.length,
          filesDone: built.manifest.files.length,
          bytesTotal: built.manifest.totalBytes,
          bytesUploaded: built.manifest.totalBytes,
        },
      })
      return job
    } catch (error) {
      await update({
        state: 'failed',
        error: error instanceof Error ? error.message : String(error),
        finishedAt: this.now(),
      })
      throw error
    } finally {
      await Promise.resolve(this.options.onJobFinished?.(job)).catch(() => undefined)
      await rm(jobRoot, { recursive: true, force: true })
    }
  }

  async getJob(jobId: string): Promise<GroupBackupJobView | undefined> {
    return await this.options.jobs.get(jobId)
  }

  async listJobs(groupId: string): Promise<readonly GroupBackupJobView[]> {
    return await this.options.jobs.listByGroup(groupId)
  }

  /**
   * Mark jobs interrupted by a process restart as failed and release their
   * workspace holds. The source set is intentionally not persisted, so a
   * silent re-run could back up a different scope; surfacing a terminal error
   * is safer than leaving jobs stuck in capturing/uploading forever.
   */
  async recoverInterrupted(): Promise<number> {
    if (this.options.jobs.listAll === undefined) return 0
    const jobs = await this.options.jobs.listAll()
    let recovered = 0
    for (const job of jobs) {
      if (isTerminalGroupBackupState(job.state)) continue
      const context = await this.options.jobs.getRecoveryContext?.(job.id)
      if (context !== undefined && context.sources.length > 0) {
        // The frozen source scope is durable, so a process restart can safely
        // requeue and resume the job without silently changing backup scope.
        const queued: GroupBackupJobView = {
          ...job,
          state: 'queued',
          progress: { filesTotal: 0, filesDone: 0, bytesTotal: 0, bytesUploaded: 0 },
        }
        await this.options.jobs.save(queued)
        void this.execute(queued, queued.groupId, context.sources).catch(() => undefined)
        recovered += 1
        continue
      }
      const failed: GroupBackupJobView = {
        ...job,
        state: 'failed',
        error: 'backup interrupted before completion (process restarted and no durable source scope exists); create a new preview and retry',
        finishedAt: this.now(),
      }
      await this.options.jobs.save(failed)
      await Promise.resolve(this.options.onJobFinished?.(failed)).catch(() => undefined)
      recovered += 1
    }
    return recovered
  }
}

export function isTerminalGroupBackupState(state: GroupBackupJobState): boolean {
  return state === 'succeeded' || state === 'failed' || state === 'cancelled'
}
