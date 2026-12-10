/** Composition root for the group backup control-plane feature. */

import type { AgentGroupMember, Task } from '@she/core'
import type { AgentInstanceView, GroupBackupJobView, GroupBackupPreviewView, SandboxView, StartGroupBackupRequest } from '@she/protocol'
import { BaiduOAuthClient } from '@she/baidu-pcs'
import { GroupBackupDb, GroupBackupService } from '@she/backup'
import type { FileCredentialStore } from '@she/credential-store'
import { GroupBackupConnectionService } from './group-backup-connection-service.js'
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
  readonly listSandboxes: () => Promise<readonly SandboxView[]>
  readonly groupExists: (groupId: string) => Promise<boolean>
}

export interface GroupBackupRuntime {
  readonly handlers: GroupBackupRouteHandlers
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
  }
  return { handlers, close: () => db.close() }
}
