/** Per-group Baidu OAuth, credentials, encryption keys and remote store factory. */

import { createHash, randomBytes } from 'node:crypto'
import { dirname } from 'node:path'
import type {
  CompleteGroupBackupAuthorizationRequest,
  GroupBackupConnectionView,
  StartGroupBackupAuthorizationRequest,
  StartGroupBackupAuthorizationResult,
  UpdateGroupBackupConnectionRequest,
} from '@she/protocol'
import {
  BaiduOAuthClient,
  BaiduPcsClient,
  isBaiduRemotePathUnderRoot,
  normalizeBaiduRemoteRoot,
  type BaiduOAuthToken,
  type BaiduTokenProvider,
} from '@she/baidu-pcs'
import { BackupDomainError, GroupBackupDb, type RemoteBlobStore, type RemoteObjectView } from '@she/backup'
import type { FileCredentialStore } from '@she/credential-store'

interface StoredBaiduToken {
  readonly accessToken: string
  readonly refreshToken: string
  readonly expiresAt: number
  readonly scope?: string
}

function credentialId(groupId: string, kind: 'token' | 'key'): string {
  const digest = createHash('sha256').update(groupId).digest('hex').slice(0, 20)
  return `group-backup-${kind}-${digest}`
}

function parseStoredToken(secret: string): StoredBaiduToken {
  const parsed = JSON.parse(secret) as Partial<StoredBaiduToken>
  if (typeof parsed.accessToken !== 'string' || parsed.accessToken.trim() === ''
    || typeof parsed.refreshToken !== 'string' || parsed.refreshToken.trim() === ''
    || typeof parsed.expiresAt !== 'number' || !Number.isFinite(parsed.expiresAt)) {
    throw new Error('stored Baidu token is invalid')
  }
  return {
    accessToken: parsed.accessToken,
    refreshToken: parsed.refreshToken,
    expiresAt: parsed.expiresAt,
    ...(typeof parsed.scope === 'string' && parsed.scope.trim() !== '' ? { scope: parsed.scope } : {}),
  }
}

function tokenRecord(token: BaiduOAuthToken, now: number): StoredBaiduToken {
  return {
    accessToken: token.accessToken,
    refreshToken: token.refreshToken,
    expiresAt: now + token.expiresIn * 1000,
    ...(token.scope === undefined ? {} : { scope: token.scope }),
  }
}

export class GroupBaiduTokenProvider implements BaiduTokenProvider {
  constructor(
    private readonly groupId: string,
    private readonly credentials: FileCredentialStore,
    private readonly oauthClient: BaiduOAuthClient | undefined,
    private readonly now: () => number,
  ) {}

  async getAccessToken(): Promise<string> {
    const id = credentialId(this.groupId, 'token')
    const stored = await this.credentials.get(id)
    if (stored === undefined) throw new Error(`Baidu account is not connected for group ${this.groupId}`)
    const token = parseStoredToken(stored.secret)
    if (token.expiresAt > this.now() + 60_000) return token.accessToken
    if (this.oauthClient === undefined) throw new Error('Baidu OAuth client is not configured; reconnect the account')
    const refreshed = await this.oauthClient.refresh(token.refreshToken)
    await this.saveToken(refreshed)
    return refreshed.accessToken
  }

  async saveToken(token: BaiduOAuthToken): Promise<void> {
    await this.credentials.set({
      id: credentialId(this.groupId, 'token'),
      provider: 'baidu-netdisk',
      label: `Baidu group backup ${this.groupId}`,
      secret: JSON.stringify(tokenRecord(token, this.now())),
    })
  }
}

export class BaiduRemoteBlobStore implements RemoteBlobStore {
  constructor(private readonly client: BaiduPcsClient) {}

  async stat(remotePath: string): Promise<RemoteObjectView | undefined> {
    try {
      const file = await this.client.stat(remotePath)
      return file === undefined ? undefined : { path: file.path, size: file.size }
    } catch (error) {
      if (error instanceof Error && 'errno' in error && (error as { errno?: number }).errno === -9) return undefined
      if (error instanceof Error && 'httpStatus' in error && (error as { httpStatus?: number }).httpStatus === 404) return undefined
      throw error
    }
  }

  async putFile(localPath: string, remotePath: string): Promise<RemoteObjectView> {
    await this.client.createDirectory(dirname(remotePath))
    const uploaded = await this.client.uploadFile(localPath, remotePath)
    return { path: uploaded.remotePath, size: uploaded.size }
  }

  async getFile(remotePath: string, localPath: string): Promise<void> {
    await this.client.downloadFile(remotePath, localPath)
  }
}

export interface GroupBackupConnectionServiceOptions {
  readonly db: GroupBackupDb
  readonly credentials: FileCredentialStore
  readonly oauthClient?: BaiduOAuthClient
  readonly now?: () => number
  readonly idFactory?: (prefix: string) => string
}

export class GroupBackupConnectionService {
  private readonly now: () => number
  private readonly idFactory: (prefix: string) => string

  constructor(private readonly options: GroupBackupConnectionServiceOptions) {
    this.now = options.now ?? Date.now
    this.idFactory = options.idFactory ?? (prefix => `${prefix}-${randomBytes(12).toString('hex')}`)
  }

  getConnection(groupId: string): GroupBackupConnectionView | undefined {
    return this.options.db.getConnection(groupId)
  }

  listConnections(): readonly GroupBackupConnectionView[] {
    return this.options.db.listConnections()
  }

  async startAuthorization(groupId: string, input: StartGroupBackupAuthorizationRequest = {}): Promise<StartGroupBackupAuthorizationResult> {
    if (this.options.oauthClient === undefined) throw new BackupDomainError('unavailable', 'Baidu OAuth is not configured on this control plane')
    const normalizedGroupId = groupId.trim()
    if (normalizedGroupId === '') throw new BackupDomainError('invalid_request', 'groupId must not be empty')
    const remoteRoot = normalizeBaiduRemoteRoot(input.remoteRoot?.trim() || `/apps/RemoteSync/${normalizedGroupId}`)
    this.assertRemoteRootAvailable(normalizedGroupId, remoteRoot)
    const state = randomBytes(24).toString('hex')
    const now = this.now()
    const expiresAt = now + 10 * 60_000
    this.options.db.saveOAuthState(state, normalizedGroupId, remoteRoot, expiresAt, now)
    return {
      authorizationUrl: this.options.oauthClient.authorizationUrl(state),
      state,
      expiresAt,
    }
  }

  async completeAuthorization(groupId: string, input: CompleteGroupBackupAuthorizationRequest): Promise<GroupBackupConnectionView> {
    if (this.options.oauthClient === undefined) throw new BackupDomainError('unavailable', 'Baidu OAuth is not configured on this control plane')
    const pending = this.options.db.consumeOAuthState(input.state, this.now())
    if (pending === undefined || pending.groupId !== groupId) throw new BackupDomainError('conflict', 'Baidu OAuth state is invalid or expired')
    const token = await this.options.oauthClient.exchangeCode(input.code, input.redirectUri)
    const provider = new GroupBaiduTokenProvider(groupId, this.options.credentials, this.options.oauthClient, this.now)
    await provider.saveToken(token)
    const client = new BaiduPcsClient({ tokenProvider: provider })
    const user = await client.getUserInfo()
    const now = this.now()
    const existing = this.options.db.getConnection(groupId)
    const remoteRoot = pending.remoteRoot ?? existing?.remoteRoot ?? `/apps/RemoteSync/${groupId}`
    this.assertRemoteRootAvailable(groupId, remoteRoot)
    const connection: GroupBackupConnectionView = {
      id: existing?.id ?? this.idFactory('group-backup-connection'),
      schema: 1,
      groupId,
      provider: 'baidu',
      status: 'connected',
      ...(user.netdiskName === undefined && user.baiduName === undefined
        ? {}
        : { displayAccount: user.netdiskName ?? user.baiduName }),
      accountFingerprint: createHash('sha256').update(user.netdiskName ?? user.baiduName ?? groupId).digest('hex'),
      remoteRoot,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      lastVerifiedAt: now,
    }
    this.options.db.saveConnection(connection)
    return connection
  }

  updateRemoteRoot(groupId: string, input: UpdateGroupBackupConnectionRequest): GroupBackupConnectionView {
    const current = this.options.db.getConnection(groupId)
    if (current === undefined) throw new BackupDomainError('not_found', 'group backup connection not found')
    const remoteRoot = normalizeBaiduRemoteRoot(input.remoteRoot ?? '')
    this.assertRemoteRootAvailable(groupId, remoteRoot)
    const updated: GroupBackupConnectionView = { ...current, remoteRoot, updatedAt: this.now() }
    this.options.db.saveConnection(updated)
    return updated
  }

  async disconnect(groupId: string): Promise<boolean> {
    await this.options.credentials.remove(credentialId(groupId, 'token'))
    return this.options.db.deleteConnection(groupId)
  }

  async encryptionKeyForGroup(groupId: string): Promise<Buffer> {
    const id = credentialId(groupId, 'key')
    const stored = await this.options.credentials.get(id)
    if (stored !== undefined) {
      const key = Buffer.from(stored.secret, 'hex')
      if (key.byteLength !== 32) throw new Error('stored group backup key is invalid')
      return key
    }
    const key = randomBytes(32)
    await this.options.credentials.set({
      id,
      provider: 'she-backup',
      label: `Group backup encryption key ${groupId}`,
      secret: key.toString('hex'),
    })
    return key
  }

  remoteRootForGroup(groupId: string): string {
    const connection = this.options.db.getConnection(groupId)
    if (connection === undefined || connection.status !== 'connected' || connection.remoteRoot === undefined) {
      throw new BackupDomainError('conflict', `Baidu backup is not connected for group ${groupId}`)
    }
    return normalizeBaiduRemoteRoot(connection.remoteRoot)
  }

  remoteStoreForGroup(groupId: string): RemoteBlobStore {
    this.remoteRootForGroup(groupId)
    const provider = new GroupBaiduTokenProvider(groupId, this.options.credentials, this.options.oauthClient, this.now)
    return new BaiduRemoteBlobStore(new BaiduPcsClient({ tokenProvider: provider }))
  }

  private assertRemoteRootAvailable(groupId: string, remoteRoot: string): void {
    for (const connection of this.options.db.listConnections()) {
      if (connection.groupId === groupId || connection.remoteRoot === undefined) continue
      const other = normalizeBaiduRemoteRoot(connection.remoteRoot)
      if (isBaiduRemotePathUnderRoot(other, remoteRoot) || isBaiduRemotePathUnderRoot(remoteRoot, other)) {
        throw new Error(`Baidu remote root overlaps another group connection: ${connection.groupId}`)
      }
    }
  }
}
