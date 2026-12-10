import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BackupSnapshotError,
  buildBackupSnapshot,
  restoreBackupSnapshot,
  verifyBackupSnapshot,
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
