import { constants as fsConstants } from 'node:fs'
import { chmod, copyFile, lstat, mkdir, readdir, symlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { readBackupManifest } from './manifest.js'
import { safeJoin } from './paths.js'

export interface RestoreSnapshotInput {
  readonly stagingRoot: string
  readonly targetRoot: string
  readonly pathPrefix?: string
}

export interface RestoreSnapshotResult {
  readonly targetRoot: string
  readonly restoredFiles: number
  readonly restoredBytes: number
}

/**
 * Restore into a new/empty target directory. Existing files are never
 * overwritten; the caller is responsible for treating the target as staging.
 */
export async function restoreBackupSnapshot(input: RestoreSnapshotInput): Promise<RestoreSnapshotResult> {
  const manifest = await readBackupManifest(join(input.stagingRoot, 'manifest.json'))
  await mkdir(input.targetRoot, { recursive: true, mode: 0o700 })
  const existing = await readdir(input.targetRoot)
  if (existing.length > 0) throw new Error('restore target must be empty')
  const prefix = input.pathPrefix?.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  let restoredFiles = 0
  let restoredBytes = 0
  for (const file of manifest.files) {
    if (prefix !== undefined && prefix !== '' && file.logicalPath !== prefix && !file.logicalPath.startsWith(`${prefix}/`)) continue
    const destination = safeJoin(input.targetRoot, file.logicalPath)
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
    if (file.type === 'symlink') {
      if (file.linkTarget === undefined) throw new Error(`symlink target is missing: ${file.logicalPath}`)
      await symlink(file.linkTarget, destination).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`restore target already exists: ${file.logicalPath}`)
        throw error
      })
      restoredFiles += 1
      continue
    }
    const source = join(input.stagingRoot, 'objects', `${file.sha256}.blob`)
    await copyFile(source, destination, fsConstants.COPYFILE_EXCL)
    await chmod(destination, file.mode)
    const info = await lstat(destination)
    restoredFiles += 1
    restoredBytes += info.size
  }
  return { targetRoot: input.targetRoot, restoredFiles, restoredBytes }
}
