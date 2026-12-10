import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildBackupSnapshot,
  deriveBackupEncryptionKey,
  encryptBackupSnapshot,
  GroupBackupDb,
  uploadEncryptedSnapshot,
  type RemoteBlobStore,
} from '@she/backup'
import { GroupRestoreService } from '../src/group-restore-service.js'
import type { GroupBackupConnectionService } from '../src/group-backup-connection-service.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

async function waitForStaged(service: GroupRestoreService, restoreId: string): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const restore = service.get(restoreId)
    if (restore?.state === 'staged') return
    if (restore?.state === 'failed') throw new Error(restore.error)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error('restore did not finish')
}

describe('GroupRestoreService', () => {
  it('requires approval then downloads to an isolated new directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-group-restore-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const source = join(root, 'workspace')
    const staging = join(root, 'staging')
    const encrypted = join(root, 'encrypted')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'a.txt'), 'restore-me')
    await buildBackupSnapshot({
      stagingRoot: staging,
      groupId: 'team-a',
      snapshotId: 'snap-1',
      sources: [{ id: 'src', kind: 'agent-workspace', rootPath: source, logicalRoot: 'agents/a/workspace' }],
    })
    const key = deriveBackupEncryptionKey('restore-key')
    await encryptBackupSnapshot(staging, encrypted, key)
    const files = new Map<string, Buffer>()
    const store: RemoteBlobStore = {
      async stat(remotePath) {
        const content = files.get(remotePath)
        return content === undefined ? undefined : { path: remotePath, size: content.byteLength }
      },
      async putFile(localPath, remotePath) {
        const { readFile } = await import('node:fs/promises')
        const content = await readFile(localPath)
        files.set(remotePath, content)
        return { path: remotePath, size: content.byteLength }
      },
      async getFile(remotePath, localPath) {
        const { writeFile } = await import('node:fs/promises')
        const content = files.get(remotePath)
        if (content === undefined) throw new Error(`missing remote file: ${remotePath}`)
        await writeFile(localPath, content)
      },
    }
    await uploadEncryptedSnapshot({
      encryptedRoot: encrypted,
      remoteRoot: '/apps/RemoteSync/team-a',
      snapshotId: 'snap-1',
      store,
    })
    const db = new GroupBackupDb(join(root, 'group-backups.db'))
    cleanup.push(async () => { db.close() })
    db.save({
      id: 'job-1', schema: 1, groupId: 'team-a',
      requestedBy: { kind: 'user', id: 'u', channel: 'pwa' }, mode: 'full', state: 'succeeded',
      progress: { filesTotal: 1, filesDone: 1, bytesTotal: 10, bytesUploaded: 10 },
      snapshotId: 'snap-1', remoteRoot: '/apps/RemoteSync/team-a', createdAt: 1_000, startedAt: 1_000, finishedAt: 2_000,
    })
    const connections = {
      async encryptionKeyForGroup() { return key },
      remoteStoreForGroup() { return store },
    } as unknown as GroupBackupConnectionService
    const service = new GroupRestoreService({
      db,
      connections,
      restoreRoot: join(root, 'restores'),
      now: () => 3_000,
      idFactory: () => 'restore-1',
    })
    const requested = service.request('team-a', {
      snapshotId: 'snap-1',
      mode: 'restore-to-new-path',
      pathPrefix: 'agents/a/workspace',
    }, {
      kind: 'agent', id: 'leader-1', channel: 'agent',
    })
    expect(requested).toMatchObject({ id: 'restore-1', state: 'pending_approval', pathPrefix: 'agents/a/workspace' })
    const approved = service.approve('restore-1', 'user-1')
    expect(approved).toMatchObject({ state: 'approved', approvedBy: 'user-1' })
    await waitForStaged(service, 'restore-1')
    const staged = service.get('restore-1')
    expect(staged).toMatchObject({ state: 'staged' })
    expect(await readFile(join(staged!.stagingPath!, 'agents/a/workspace/a.txt'), 'utf8')).toBe('restore-me')
  })
})
