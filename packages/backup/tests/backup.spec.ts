import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BackupSnapshotError,
  buildBackupSnapshot,
  decryptBackupSnapshot,
  deriveBackupEncryptionKey,
  queryBackupCatalog,
  resolveGroupWorkspaceSources,
  GroupBackupService,
  GroupBackupDb,
  InMemoryGroupBackupJobStore,
  encryptBackupSnapshot,
  restoreBackupSnapshot,
  restoreEncryptedSnapshotFromRemote,
  uploadEncryptedSnapshot,
  verifyBackupSnapshot,
  type RemoteBlobStore,
  type RemoteObjectView,
} from '../src/index.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

async function tempRoot(label: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), `she-backup-${label}-`))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  return root
}

describe('backup snapshot', () => {
  it('builds a deduplicated structured snapshot and restores it', async () => {
    const root = await tempRoot('build')
    const sourceA = join(root, 'workspace-a')
    const sourceB = join(root, 'workspace-b')
    const staging = join(root, 'staging')
    const restored = join(root, 'restored')
    await mkdir(sourceA, { recursive: true })
    await mkdir(sourceB, { recursive: true })
    await writeFile(join(sourceA, 'a.txt'), 'same')
    await writeFile(join(sourceB, 'b.txt'), 'same')
    await mkdir(join(sourceA, 'node_modules'), { recursive: true })
    await writeFile(join(sourceA, 'node_modules', 'ignored.txt'), 'ignored')

    const built = await buildBackupSnapshot({
      stagingRoot: staging,
      groupId: 'team-1',
      snapshotId: 'snap-1',
      sources: [
        { id: 'src-a', kind: 'agent-workspace', rootPath: sourceA, logicalRoot: 'agents/a/workspace', agentId: 'agent-a' },
        { id: 'src-b', kind: 'task-sandbox-workspace', rootPath: sourceB, logicalRoot: 'tasks/t1/workspace', taskId: 't1' },
      ],
      now: () => 1000,
    })

    expect(built.manifest).toMatchObject({ schema: 1, groupId: 'team-1', snapshotId: 'snap-1', createdAt: 1000 })
    expect(built.manifest.files.map(file => file.logicalPath)).toEqual([
      'agents/a/workspace/a.txt',
      'tasks/t1/workspace/b.txt',
    ])
    expect(built.manifest.objectCount).toBe(1)
    expect(built.manifest.totalBytes).toBe(8)
    expect(built.manifest.scopeDigest).toMatch(/^[a-f0-9]{64}$/)

    const verified = await verifyBackupSnapshot(staging)
    expect(verified).toMatchObject({ ok: true, checkedFiles: 2, checkedObjects: 1 })

    const restore = await restoreBackupSnapshot({ stagingRoot: staging, targetRoot: restored })
    expect(restore).toMatchObject({ restoredFiles: 2, restoredBytes: 8 })
    expect(await readFile(join(restored, 'agents/a/workspace/a.txt'), 'utf8')).toBe('same')
    expect(await readFile(join(restored, 'tasks/t1/workspace/b.txt'), 'utf8')).toBe('same')
  })

  it('supports partial restore by logical path and refuses a non-empty target', async () => {
    const root = await tempRoot('restore')
    const source = join(root, 'workspace')
    const staging = join(root, 'staging')
    const restored = join(root, 'restored')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'a.txt'), 'a')
    await writeFile(join(source, 'b.txt'), 'b')
    await buildBackupSnapshot({
      stagingRoot: staging,
      groupId: 'team-1',
      snapshotId: 'snap-1',
      sources: [{ id: 'src', kind: 'agent-workspace', rootPath: source, logicalRoot: 'agents/a/workspace' }],
    })
    const result = await restoreBackupSnapshot({ stagingRoot: staging, targetRoot: restored, pathPrefix: 'agents/a/workspace/a.txt' })
    expect(result.restoredFiles).toBe(1)
    expect(await readFile(join(restored, 'agents/a/workspace/a.txt'), 'utf8')).toBe('a')
    await expect(restoreBackupSnapshot({ stagingRoot: staging, targetRoot: restored })).rejects.toThrow('must be empty')
  })

  it('rejects duplicate logical roots and reports missing workspace sources', async () => {
    const root = await tempRoot('scope')
    const source = join(root, 'workspace')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'x.txt'), 'x')
    await expect(buildBackupSnapshot({
      stagingRoot: join(root, 'staging'),
      groupId: 'team-1',
      snapshotId: 'snap-1',
      sources: [
        { id: 'a', kind: 'agent-workspace', rootPath: source, logicalRoot: 'same/path' },
        { id: 'b', kind: 'agent-workspace', rootPath: source, logicalRoot: 'same/path' },
      ],
    })).rejects.toBeInstanceOf(BackupSnapshotError)

    const built = await buildBackupSnapshot({
      stagingRoot: join(root, 'staging-2'),
      groupId: 'team-1',
      snapshotId: 'snap-2',
      sources: [
        { id: 'a', kind: 'agent-workspace', rootPath: source, logicalRoot: 'agents/a/workspace' },
        { id: 'missing', kind: 'leader-sandbox-workspace', rootPath: join(root, 'missing'), logicalRoot: 'agents/leader/workspace' },
      ],
    })
    expect(built.manifest.sources.map(item => item.status)).toEqual(['available', 'missing'])
    expect(built.manifest.sources[1]?.warnings[0]).toContain('does not exist')
  })

  it('skips unsafe symlinks and records a warning', async () => {
    const root = await tempRoot('symlink')
    const source = join(root, 'workspace')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'x.txt'), 'x')
    await symlink('../outside', join(source, 'bad-link'))
    const built = await buildBackupSnapshot({
      stagingRoot: join(root, 'staging'),
      groupId: 'team-1',
      snapshotId: 'snap-1',
      sources: [{ id: 'src', kind: 'agent-workspace', rootPath: source, logicalRoot: 'agents/a/workspace' }],
    })
    expect(built.manifest.files.map(file => file.relativePath)).toEqual(['x.txt'])
    expect(built.manifest.sources[0]?.warnings[0]).toContain('unsafe symlink')
  })
})


describe('backup encryption', () => {
  it('encrypts snapshot objects and restores after decryption', async () => {
    const root = await tempRoot('encryption')
    const source = join(root, 'workspace')
    const staging = join(root, 'staging')
    const encrypted = join(root, 'encrypted')
    const decrypted = join(root, 'decrypted')
    const restored = join(root, 'restored')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'secret.txt'), 'very-secret-workspace-content')
    await buildBackupSnapshot({
      stagingRoot: staging,
      groupId: 'team-1',
      snapshotId: 'snap-1',
      sources: [{ id: 'src', kind: 'agent-workspace', rootPath: source, logicalRoot: 'agents/a/workspace' }],
    })
    const key = deriveBackupEncryptionKey('group-key-material')
    const result = await encryptBackupSnapshot(staging, encrypted, key)
    expect(result.objectCount).toBe(1)
    expect(result.catalogPath).toBe(join(encrypted, 'catalog.enc'))
    const objectFiles = await import('node:fs/promises').then(fs => fs.readdir(join(encrypted, 'objects')))
    expect(objectFiles).toHaveLength(1)
    expect(objectFiles[0]).toMatch(/^[a-f0-9]{64}\.enc$/)
    const encryptedBytes = await readFile(join(encrypted, 'objects', objectFiles[0]!))
    expect(encryptedBytes.includes(Buffer.from('very-secret-workspace-content'))).toBe(false)
    const decryptedResult = await decryptBackupSnapshot(encrypted, decrypted, key)
    expect(decryptedResult.verification).toMatchObject({ ok: true, checkedFiles: 1, checkedObjects: 1 })
    expect(await readFile(join(decrypted, 'catalog.sqlite'))).toBeInstanceOf(Buffer)
    const restore = await restoreBackupSnapshot({ stagingRoot: decrypted, targetRoot: restored })
    expect(restore.restoredFiles).toBe(1)
    expect(await readFile(join(restored, 'agents/a/workspace/secret.txt'), 'utf8')).toBe('very-secret-workspace-content')
  })

  it('fails closed when decrypting with the wrong key', async () => {
    const root = await tempRoot('wrong-key')
    const source = join(root, 'workspace')
    const staging = join(root, 'staging')
    const encrypted = join(root, 'encrypted')
    const decrypted = join(root, 'decrypted')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'a.txt'), 'a')
    await buildBackupSnapshot({
      stagingRoot: staging,
      groupId: 'team-1',
      snapshotId: 'snap-1',
      sources: [{ id: 'src', kind: 'agent-workspace', rootPath: source, logicalRoot: 'agents/a/workspace' }],
    })
    await encryptBackupSnapshot(staging, encrypted, deriveBackupEncryptionKey('right-key'))
    await expect(decryptBackupSnapshot(encrypted, decrypted, deriveBackupEncryptionKey('wrong-key'))).rejects.toThrow('decryption failed')
  })
})


describe('backup uploader', () => {
  it('uploads objects before manifest and reuses identical remote objects', async () => {
    const root = await tempRoot('uploader')
    const source = join(root, 'workspace')
    const staging = join(root, 'staging')
    const encrypted = join(root, 'encrypted')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'a.txt'), 'a')
    await buildBackupSnapshot({
      stagingRoot: staging,
      groupId: 'team-1',
      snapshotId: 'snap-1',
      sources: [{ id: 'src', kind: 'agent-workspace', rootPath: source, logicalRoot: 'agents/a/workspace' }],
    })
    await encryptBackupSnapshot(staging, encrypted, deriveBackupEncryptionKey('key'))
    const files = new Map<string, { size: number; content: Buffer }>()
    const order: string[] = []
    const store: RemoteBlobStore = {
      async stat(remotePath: string): Promise<RemoteObjectView | undefined> {
        const file = files.get(remotePath)
        return file === undefined ? undefined : { path: remotePath, size: file.size }
      },
      async putFile(localPath: string, remotePath: string): Promise<RemoteObjectView> {
        const { readFile } = await import('node:fs/promises')
        const content = await readFile(localPath)
        const view = { path: remotePath, size: content.byteLength }
        files.set(remotePath, { size: view.size, content })
        order.push(remotePath)
        return view
      },
      async getFile(remotePath: string, localPath: string): Promise<void> {
        const { writeFile } = await import('node:fs/promises')
        const file = files.get(remotePath)
        if (file === undefined) throw new Error(`missing remote file: ${remotePath}`)
        await writeFile(localPath, file.content)
      },
    }
    const first = await uploadEncryptedSnapshot({
      encryptedRoot: encrypted,
      remoteRoot: '/apps/RemoteSync/team-a',
      snapshotId: 'snap-1',
      store,
    })
    expect(first).toMatchObject({ snapshotPrefix: '/apps/RemoteSync/team-a/snapshots/snap-1', uploadedObjects: 1, skippedObjects: 0 })
    expect(order[order.length - 1]).toBe('/apps/RemoteSync/team-a/snapshots/snap-1/manifest.enc')
    const second = await uploadEncryptedSnapshot({
      encryptedRoot: encrypted,
      remoteRoot: '/apps/RemoteSync/team-a',
      snapshotId: 'snap-2',
      store,
    })
    expect(second).toMatchObject({ uploadedObjects: 0, skippedObjects: 1 })
  })
})


describe('backup catalog', () => {
  it('builds a queryable structured catalog with source and file indexes', async () => {
    const root = await tempRoot('catalog')
    const source = join(root, 'workspace')
    const staging = join(root, 'staging')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'a.txt'), 'a')
    await writeFile(join(source, 'b.txt'), 'b')
    const built = await buildBackupSnapshot({
      stagingRoot: staging,
      groupId: 'team-1',
      snapshotId: 'snap-1',
      sources: [{ id: 'src', kind: 'agent-workspace', rootPath: source, logicalRoot: 'agents/a/workspace', agentId: 'agent-a' }],
    })
    expect(built.catalogPath).toBe(join(staging, 'catalog.sqlite'))
    const page = queryBackupCatalog(built.catalogPath, { pathPrefix: 'agents/a/workspace', limit: 1 })
    expect(page.summary).toMatchObject({ snapshotId: 'snap-1', groupId: 'team-1', sourceCount: 1, fileCount: 2, objectCount: 2 })
    expect(page.files).toHaveLength(1)
    expect(page.files[0]?.logicalPath).toBe('agents/a/workspace/a.txt')
    expect(page.nextOffset).toBe(1)
    const all = queryBackupCatalog(built.catalogPath)
    expect(all.files.map(file => file.logicalPath)).toEqual(['agents/a/workspace/a.txt', 'agents/a/workspace/b.txt'])
  })
})


describe('group workspace source resolver', () => {
  it('keeps only group-associated sources, prefers leader source, and deduplicates paths', async () => {
    const root = await tempRoot('resolver')
    const shared = join(root, 'shared')
    const other = join(root, 'other')
    await mkdir(shared, { recursive: true })
    await mkdir(other, { recursive: true })
    const resolved = await resolveGroupWorkspaceSources({
      groupId: 'team-a',
      leaderAgentId: 'leader-1',
      candidates: [
        { id: 'leader-shared', groupIds: ['team-a'], kind: 'leader-sandbox-workspace', workspacePath: shared, logicalRoot: 'agents/leader-1/workspace', agentId: 'leader-1' },
        { id: 'task-shared', groupIds: ['team-a'], kind: 'task-sandbox-workspace', workspacePath: shared, logicalRoot: 'tasks/t1/workspace', taskId: 't1' },
        { id: 'other-group', groupIds: ['team-b'], kind: 'agent-workspace', workspacePath: other, logicalRoot: 'agents/other/workspace', agentId: 'agent-b' },
        { id: 'old-leader', groupIds: ['team-a'], kind: 'leader-sandbox-workspace', workspacePath: other, logicalRoot: 'agents/old/workspace', agentId: 'leader-old' },
      ],
    })
    expect(resolved.sources).toHaveLength(1)
    expect(resolved.sources[0]).toMatchObject({ id: 'leader-shared', agentId: 'leader-1', rootPath: shared })
    expect(resolved.skipped.map(item => item.candidateId)).toEqual(expect.arrayContaining(['task-shared', 'other-group', 'old-leader']))
  })

  it('skips read-only sources unless explicitly included and reports missing paths', async () => {
    const root = await tempRoot('resolver-readonly')
    const writable = join(root, 'writable')
    await mkdir(writable, { recursive: true })
    const missing = join(root, 'missing')
    const result = await resolveGroupWorkspaceSources({
      groupId: 'team-a',
      candidates: [
        { id: 'ro', groupIds: ['team-a'], kind: 'agent-workspace', workspacePath: writable, logicalRoot: 'agents/ro/workspace', readOnly: true },
        { id: 'missing', groupIds: ['team-a'], kind: 'agent-workspace', workspacePath: missing, logicalRoot: 'agents/missing/workspace' },
      ],
    })
    expect(result.sources.map(source => source.id)).toEqual(['missing'])
    expect(result.warnings[0]).toContain('currently missing')
    expect(result.skipped[0]).toMatchObject({ candidateId: 'ro', reason: 'read-only workspace is skipped by default' })
  })
})


describe('group backup service', () => {
  it('previews and executes one shared backup job through encryption and remote upload', async () => {
    const root = await tempRoot('group-service')
    const source = join(root, 'workspace')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'notes.txt'), 'service-output')
    const remote = new Map<string, Buffer>()
    const remoteStore: RemoteBlobStore = {
      async stat(remotePath: string): Promise<RemoteObjectView | undefined> {
        const content = remote.get(remotePath)
        return content === undefined ? undefined : { path: remotePath, size: content.byteLength }
      },
      async putFile(localPath: string, remotePath: string): Promise<RemoteObjectView> {
        const { readFile } = await import('node:fs/promises')
        const content = await readFile(localPath)
        remote.set(remotePath, content)
        return { path: remotePath, size: content.byteLength }
      },
      async getFile(remotePath: string, localPath: string): Promise<void> {
        const { writeFile } = await import('node:fs/promises')
        const content = remote.get(remotePath)
        if (content === undefined) throw new Error(`missing remote file: ${remotePath}`)
        await writeFile(localPath, content)
      },
    }
    const ids = ['backup-job-1', 'snapshot-1']
    const service = new GroupBackupService({
      sourceProvider: {
        async resolve(groupId: string) {
          expect(groupId).toBe('team-a')
          return {
            sources: [{ id: 'leader-workspace', kind: 'leader-sandbox-workspace', rootPath: source, logicalRoot: 'agents/leader/workspace', agentId: 'leader-1' }],
            leaderAgentId: 'leader-1',
            leaderEpoch: 3,
          }
        },
      },
      jobs: new InMemoryGroupBackupJobStore(),
      workRoot: join(root, 'work'),
      encryptionKeyForGroup: () => 'group-key',
      remoteRootForGroup: () => '/apps/RemoteSync/team-a',
      remoteStoreForGroup: () => remoteStore,
      now: () => 1000,
      idFactory: () => ids.shift() ?? 'id',
    })
    const preview = await service.preview('team-a')
    expect(preview).toMatchObject({ groupId: 'team-a', leaderAgentId: 'leader-1', leaderEpoch: 3, fileCount: 0, totalBytes: 0 })
    expect(preview.scopeDigest).toMatch(/^[a-f0-9]{64}$/)
    const job = await service.run({
      groupId: 'team-a',
      previewId: preview.previewId,
      scopeDigest: preview.scopeDigest,
      actor: { kind: 'user', id: 'user-1', channel: 'cli' },
    })
    expect(job).toMatchObject({ id: 'backup-job-1', groupId: 'team-a', state: 'succeeded', snapshotId: 'snapshot-1', remoteRoot: '/apps/RemoteSync/team-a' })
    expect([...remote.keys()].some(path => path.endsWith('/manifest.enc'))).toBe(true)
    expect([...remote.keys()].some(path => path.endsWith('/snapshots/snapshot-1/manifest.enc'))).toBe(true)
    expect(await service.getJob('backup-job-1')).toMatchObject({ state: 'succeeded' })
    expect((await service.listJobs('team-a')).map(item => item.id)).toEqual(['backup-job-1'])
  })

  it('requeues a crashed backup using the durable frozen source scope', async () => {
    const root = await tempRoot('group-service-recover')
    const source = join(root, 'workspace')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'notes.txt'), 'recover-me')
    const remote = new Map<string, Buffer>()
    const remoteStore: RemoteBlobStore = {
      async stat(remotePath: string): Promise<RemoteObjectView | undefined> {
        const content = remote.get(remotePath)
        return content === undefined ? undefined : { path: remotePath, size: content.byteLength }
      },
      async putFile(localPath: string, remotePath: string): Promise<RemoteObjectView> {
        const { readFile } = await import('node:fs/promises')
        const content = await readFile(localPath)
        remote.set(remotePath, content)
        return { path: remotePath, size: content.byteLength }
      },
      async getFile(): Promise<void> { throw new Error('unused') },
    }
    const jobs = new InMemoryGroupBackupJobStore()
    const sources = [{ id: 'leader-workspace', kind: 'leader-sandbox-workspace' as const, rootPath: source, logicalRoot: 'agents/leader/workspace', agentId: 'leader-1' }]
    jobs.save({
      id: 'backup-job-recover', schema: 1, groupId: 'team-a',
      requestedBy: { kind: 'user', id: 'user-1', channel: 'cli' },
      mode: 'full', state: 'uploading', progress: { filesTotal: 0, filesDone: 0, bytesTotal: 0, bytesUploaded: 0 }, createdAt: 900,
    })
    jobs.saveRecoveryContext('backup-job-recover', { sources })
    const service = new GroupBackupService({
      sourceProvider: { async resolve() { return { sources } } },
      jobs,
      workRoot: join(root, 'work'),
      encryptionKeyForGroup: () => 'group-key',
      remoteRootForGroup: () => '/apps/RemoteSync/team-a',
      remoteStoreForGroup: () => remoteStore,
      now: () => 1_000,
      idFactory: () => 'snapshot-recovered',
    })
    expect(await service.recoverInterrupted()).toBe(1)
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (jobs.get('backup-job-recover')?.state === 'succeeded') break
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    expect(jobs.get('backup-job-recover')).toMatchObject({
      state: 'succeeded',
      snapshotId: 'snapshot-recovered',
    })
  })

  it('rejects a run when the workspace scope changed after preview', async () => {
    const root = await tempRoot('group-service-stale')
    const source = join(root, 'workspace')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'a.txt'), 'a')
    const service = new GroupBackupService({
      sourceProvider: {
        async resolve() {
          return { sources: [{ id: 's1', kind: 'agent-workspace', rootPath: source, logicalRoot: 'agents/a/workspace' }] }
        },
      },
      jobs: new InMemoryGroupBackupJobStore(),
      workRoot: join(root, 'work'),
      encryptionKeyForGroup: () => 'key',
      remoteRootForGroup: () => '/apps/RemoteSync/team-a',
      remoteStoreForGroup: () => ({
        async stat() { return undefined },
        async putFile() { throw new Error('should not upload') },
        async getFile() { throw new Error('should not download') },
      }),
    })
    await expect(service.run({
      groupId: 'team-a',
      previewId: 'preview-stale',
      scopeDigest: '0'.repeat(64),
      actor: { kind: 'user', id: 'u', channel: 'pwa' },
    })).rejects.toThrow('scope changed')
  })
})


describe('group backup sqlite store', () => {
  it('persists connections, one-time OAuth states and jobs', async () => {
    const root = await tempRoot('store')
    const path = join(root, 'group-backups.db')
    const store = new GroupBackupDb(path)
    try {
      store.saveConnection({
        id: 'conn-1', schema: 1, groupId: 'team-a', provider: 'baidu', status: 'connected',
        displayAccount: 'account-a', accountFingerprint: 'fingerprint-a', remoteRoot: '/apps/RemoteSync/team-a',
        createdAt: 1, updatedAt: 2, lastVerifiedAt: 2,
      })
      expect(store.getConnection('team-a')).toMatchObject({ groupId: 'team-a', status: 'connected', remoteRoot: '/apps/RemoteSync/team-a' })
      store.saveOAuthState('state-1', 'team-a', '/apps/RemoteSync/team-a', 100, 1)
      expect(store.consumeOAuthState('state-1', 50)).toEqual({ groupId: 'team-a', remoteRoot: '/apps/RemoteSync/team-a' })
      expect(store.consumeOAuthState('state-1', 50)).toBeUndefined()
      store.saveOAuthState('state-2', 'team-a', undefined, 100, 1)
      expect(store.consumeOAuthState('state-2', 101)).toBeUndefined()
      store.save({
        id: 'job-1', schema: 1, groupId: 'team-a',
        requestedBy: { kind: 'user', id: 'u1', channel: 'cli' },
        mode: 'full', state: 'succeeded',
        progress: { filesTotal: 1, filesDone: 1, bytesTotal: 10, bytesUploaded: 10 },
        snapshotId: 'snap-1', remoteRoot: '/apps/RemoteSync/team-a', createdAt: 10, startedAt: 11, finishedAt: 12,
      })
      expect(store.get('job-1')).toMatchObject({ state: 'succeeded', snapshotId: 'snap-1', requestedBy: { channel: 'cli' } })
      expect(store.listByGroup('team-a').map(job => job.id)).toEqual(['job-1'])
      store.saveRecoveryContext('job-1', { sources: [{ id: 's1', kind: 'agent-workspace', rootPath: '/tmp/workspace', logicalRoot: 'agents/a/workspace' }] })
      expect(store.getRecoveryContext('job-1')).toMatchObject({
        sources: [{ id: 's1', kind: 'agent-workspace', rootPath: '/tmp/workspace', logicalRoot: 'agents/a/workspace' }],
      })
      store.saveHolds('job-1', 'team-a', [{ taskId: 'task-1', sandboxName: 'sbx-a' }], 20)
      expect(store.findActiveHold({ sandboxName: 'sbx-a' })).toEqual({ jobId: 'job-1', groupId: 'team-a' })
      expect(store.findActiveHold({ groupId: 'team-a', taskId: 'task-1' })).toEqual({ jobId: 'job-1', groupId: 'team-a' })
      store.releaseHolds('job-1', 21)
      expect(store.findActiveHold({ sandboxName: 'sbx-a' })).toBeUndefined()
    } finally {
      store.close()
    }
    const reopened = new GroupBackupDb(path)
    try {
      expect(reopened.getConnection('team-a')).toMatchObject({ groupId: 'team-a' })
      expect(reopened.get('job-1')).toMatchObject({ snapshotId: 'snap-1' })
    } finally {
      reopened.close()
    }
  })
})

describe('remote restore', () => {
  it('downloads, decrypts and restores an uploaded snapshot into a new directory', async () => {
    const root = await tempRoot('remote-restore')
    const source = join(root, 'workspace')
    const staging = join(root, 'staging')
    const encrypted = join(root, 'encrypted')
    const target = join(root, 'target')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'a.txt'), 'remote-restore-content')
    await buildBackupSnapshot({
      stagingRoot: staging,
      groupId: 'team-a',
      snapshotId: 'snap-restore-1',
      sources: [{ id: 'src', kind: 'agent-workspace', rootPath: source, logicalRoot: 'agents/a/workspace' }],
    })
    const key = deriveBackupEncryptionKey('restore-key')
    await encryptBackupSnapshot(staging, encrypted, key)
    const remote = new Map<string, Buffer>()
    const store: RemoteBlobStore = {
      async stat(remotePath) {
        const content = remote.get(remotePath)
        return content === undefined ? undefined : { path: remotePath, size: content.byteLength }
      },
      async putFile(localPath, remotePath) {
        const { readFile } = await import('node:fs/promises')
        const content = await readFile(localPath)
        remote.set(remotePath, content)
        return { path: remotePath, size: content.byteLength }
      },
      async getFile(remotePath, localPath) {
        const { writeFile } = await import('node:fs/promises')
        const content = remote.get(remotePath)
        if (content === undefined) throw new Error(`missing remote file: ${remotePath}`)
        await writeFile(localPath, content)
      },
    }
    await uploadEncryptedSnapshot({ encryptedRoot: encrypted, remoteRoot: '/apps/RemoteSync/team-a', snapshotId: 'snap-restore-1', store })
    const result = await restoreEncryptedSnapshotFromRemote({
      remoteRoot: '/apps/RemoteSync/team-a',
      snapshotId: 'snap-restore-1',
      store,
      encryptionKey: key,
      workRoot: join(root, 'restore-work'),
      targetRoot: target,
    })
    expect(result).toMatchObject({ restoredFiles: 1, restoredBytes: 22 })
    expect(result.verification.ok).toBe(true)
    expect(await readFile(join(target, 'agents/a/workspace/a.txt'), 'utf8')).toBe('remote-restore-content')
  })
})
