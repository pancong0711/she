/** Backup retention helpers for SQLite store files. */

import { readdir, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'

export interface PruneBackupsResult {
  readonly removed: readonly string[]
  readonly kept: readonly string[]
}

/** Keep the newest N `she-*.db` backup files and remove older ones. */
export async function pruneBackups(directory: string, keep: number): Promise<PruneBackupsResult> {
  if (!Number.isSafeInteger(keep) || keep < 1) throw new Error('backup retention must be a positive integer')
  let names: string[]
  try {
    names = await readdir(directory)
  } catch {
    return { removed: [], kept: [] }
  }
  const files = await Promise.all(names
    .filter(name => /^she-.*\.db$/.test(name))
    .map(async name => {
      const path = join(directory, name)
      return { path, mtimeMs: (await stat(path)).mtimeMs }
    }))
  files.sort((left, right) => right.mtimeMs - left.mtimeMs)
  const kept = files.slice(0, keep).map(file => file.path)
  const removed: string[] = []
  for (const file of files.slice(keep)) {
    await unlink(file.path)
    removed.push(file.path)
  }
  return { removed, kept }
}
