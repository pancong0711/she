/** Shared safe readers/writers for agent configuration files. */

import { randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export interface AgentConfigTextFile {
  readonly exists: boolean
  readonly text?: string
}

/** Read a regular (non-symlink), bounded-size agent config file. */
export async function readConfigText(path: string): Promise<AgentConfigTextFile> {
  let info
  try {
    info = await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false }
    throw error
  }
  if (info.isSymbolicLink() || !info.isFile()) throw new Error('agent config path must be a regular file, not a symlink')
  if (info.size > 1024 * 1024) throw new Error('agent config is too large to manage safely')
  return { exists: true, text: await readFile(path, 'utf8') }
}

/** Atomically replace an agent config file with owner-only permissions. */
export async function writeConfigText(path: string, text: string): Promise<void> {
  const directory = dirname(path)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await chmod(directory, 0o700).catch(() => undefined)
  const temporary = `${path}.she.${String(process.pid)}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, text, { mode: 0o600, flag: 'wx' })
    await rename(temporary, path)
    await chmod(path, 0o600)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}
