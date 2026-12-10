import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BackupSnapshotError,
  buildBackupSnapshot,
  decryptBackupSnapshot,
  deriveBackupEncryptionKey,
  encryptBackupSnapshot,
  restoreBackupSnapshot,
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
    const objectFiles = await import('node:fs/promises').then(fs => fs.readdir(join(encrypted, 'objects')))
    expect(objectFiles).toHaveLength(1)
    expect(objectFiles[0]).toMatch(/^[a-f0-9]{64}\.enc$/)
    const encryptedBytes = await readFile(join(encrypted, 'objects', objectFiles[0]!))
    expect(encryptedBytes.includes(Buffer.from('very-secret-workspace-content'))).toBe(false)
    const decryptedResult = await decryptBackupSnapshot(encrypted, decrypted, key)
    expect(decryptedResult.verification).toMatchObject({ ok: true, checkedFiles: 1, checkedObjects: 1 })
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
