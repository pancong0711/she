/** Composition root for the group backup control-plane feature. */

import type { IncomingMessage } from 'node:http'
import type { AgentGroupMember, Task } from '@she/core'
import type { AgentInstanceView, GroupBackupJobView, GroupBackupPreviewView, SandboxView, StartGroupBackupRequest } from '@she/protocol'
import { BaiduOAuthClient } from '@she/baidu-pcs'
import { BackupDomainError, GroupBackupDb, GroupBackupService, type BackupSourceInput } from '@she/backup'
import type { FileCredentialStore } from '@she/credential-store'
import { GroupBackupConnectionService } from './group-backup-connection-service.js'
import { GroupRestoreService } from './group-restore-service.js'
import { ControlPlaneGroupBackupSourceProvider } from './group-backup-source-provider.js'
import type { GroupBackupActorInput, GroupBackupRouteHandlers } from './routes/group-backups.js'

export interface GroupBackupRuntimeDeps {
  readonly env: NodeJS.ProcessEnv
  readonly databasePath: string
  readonly workRoot: string
  readonly sandboxRoot: string
  readonly hostWorkspacePath: string
  readonly credentials: FileCredentialStore
  readonly listMembers: (groupId: string) => Promise<readonly AgentGroupMember[]>
  readonly listTasks: () => Promise<readonly Task[]>
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined>
  readonly resolveCoordinator?: (groupId: string) => Promise<string | undefined> | string | undefined
  readonly listSandboxes: () => Promise<readonly SandboxView[]>
  readonly groupExists: (groupId: string) => Promise<boolean>
  /** Resolve the user who may approve/reject a staged restore. */
  readonly resolveRestoreActor: (request: IncomingMessage) => Promise<GroupBackupActorInput> | GroupBackupActorInput
}

export interface GroupBackupHoldController {
  findActive(query: { readonly groupId?: string; readonly taskId?: string; readonly sandboxName?: string }): { readonly jobId: string; readonly groupId: string } | undefined
}

export interface GroupBackupRuntime {
  readonly handlers: GroupBackupRouteHandlers
  readonly holds: GroupBackupHoldController
  /** Recover durable jobs/restores left behind by a previous process. */
  recover(): Promise<{ readonly backups: number; readonly restores: number }>
  /** Consistent backup of group-backups.db for the admin backup bundle. */
  backupTo(path: string): { readonly path: string; readonly bytes: number; readonly createdAt: number }
  close(): void
}

function oauthClientFromEnv(env: NodeJS.ProcessEnv): BaiduOAuthClient | undefined {
  const clientId = env.SHE_BAIDU_CLIENT_ID?.trim()
  const clientSecret = env.SHE_BAIDU_CLIENT_SECRET?.trim()
  if (clientId === undefined || clientId === '' || clientSecret === undefined || clientSecret === '') return undefined
  return new BaiduOAuthClient({
    clientId,
    clientSecret,
    redirectUri: env.SHE_BAIDU_REDIRECT_URI?.trim() || 'oob',
  })
}

export function createGroupBackupRuntime(deps: GroupBackupRuntimeDeps): GroupBackupRuntime {
  const db = new GroupBackupDb(deps.databasePath)
  const oauthClient = oauthClientFromEnv(deps.env)
  const connections = new GroupBackupConnectionService({
    db,
    credentials: deps.credentials,
    ...(oauthClient === undefined ? {} : { oauthClient }),
  })
  const sourceProvider = new ControlPlaneGroupBackupSourceProvider({
    listMembers: deps.listMembers,
    listTasks: deps.listTasks,
    getAgent: deps.getAgent,
    ...(deps.resolveCoordinator === undefined ? {} : { resolveCoordinator: deps.resolveCoordinator }),
    listSandboxes: deps.listSandboxes,
    sandboxRoot: deps.sandboxRoot,
    hostWorkspacePath: deps.hostWorkspacePath,
  })
  const service = new GroupBackupService({
    sourceProvider,
    jobs: db,
    workRoot: deps.workRoot,
    encryptionKeyForGroup: groupId => connections.encryptionKeyForGroup(groupId),
    remoteRootForGroup: groupId => connections.remoteRootForGroup(groupId),
    remoteStoreForGroup: groupId => connections.remoteStoreForGroup(groupId),
    onJobStarted: (job: GroupBackupJobView, sources: readonly BackupSourceInput[]) => {
      db.saveHolds(job.id, job.groupId, sources.map(source => ({
        ...(source.taskId === undefined ? {} : { taskId: source.taskId }),
        ...(source.sandboxName === undefined ? {} : { sandboxName: source.sandboxName }),
      })), Date.now())
    },
    onJobFinished: job => { db.releaseHolds(job.id, Date.now()) },
  })
  const restores = new GroupRestoreService({
    db,
    connections,
    restoreRoot: `${deps.workRoot}/restores`,
  })
  const handlers: GroupBackupRouteHandlers = {
    getConnection: groupId => connections.getConnection(groupId),
    listConnections: () => connections.listConnections(),
    async startAuthorization(groupId, input) {
      if (!(await deps.groupExists(groupId))) throw Object.assign(new Error(`agent group not found: ${groupId}`), { code: 'not_found' })
      return await connections.startAuthorization(groupId, input)
    },
    async completeAuthorization(groupId, input) {
      if (!(await deps.groupExists(groupId))) throw Object.assign(new Error(`agent group not found: ${groupId}`), { code: 'not_found' })
      return await connections.completeAuthorization(groupId, input)
    },
    updateConnection: (groupId, input) => connections.updateRemoteRoot(groupId, input),
    disconnect: groupId => connections.disconnect(groupId),
    async preview(groupId): Promise<GroupBackupPreviewView> {
      if (!(await deps.groupExists(groupId))) throw Object.assign(new Error(`agent group not found: ${groupId}`), { code: 'not_found' })
      return await service.preview(groupId)
    },
    async startBackup(groupId: string, input: StartGroupBackupRequest, actor: GroupBackupActorInput): Promise<GroupBackupJobView> {
      if (!(await deps.groupExists(groupId))) throw Object.assign(new Error(`agent group not found: ${groupId}`), { code: 'not_found' })
      return await service.start({
        groupId,
        previewId: input.previewId,
        scopeDigest: input.scopeDigest,
        actor,
        ...(input.note === undefined ? {} : { note: input.note }),
      })
    },
    listJobs: groupId => service.listJobs(groupId),
    getJob: (groupId, jobId) => service.getJob(jobId).then(job => job?.groupId === groupId ? job : undefined),
    requestRestore: (groupId, input, actor) => restores.request(groupId, input, actor),
    approveRestore: (groupId, restoreId, approvedBy) => {
      const restore = restores.get(restoreId)
      if (restore === undefined || restore.groupId !== groupId) throw new BackupDomainError('not_found', `group restore not found: ${restoreId}`)
      return restores.approve(restoreId, approvedBy)
    },
    rejectRestore: (groupId, restoreId, rejectedBy) => {
      const restore = restores.get(restoreId)
      if (restore === undefined || restore.groupId !== groupId) throw new BackupDomainError('not_found', `group restore not found: ${restoreId}`)
      return restores.reject(restoreId, rejectedBy)
    },
    listRestores: groupId => restores.list(groupId),
    getRestore: (groupId, restoreId) => {
      const restore = restores.get(restoreId)
      return restore?.groupId === groupId ? restore : undefined
    },
    resolveRestoreActor: deps.resolveRestoreActor,
  }
  return {
    handlers,
    holds: { findActive: query => db.findActiveHold(query) },
    recover: async () => {
      const backups = await service.recoverInterrupted()
      const recoveredRestores = restores.recoverInterrupted()
      return { backups, restores: recoveredRestores }
    },
    backupTo: path => db.backupTo(path),
    close: () => db.close(),
  }
}
