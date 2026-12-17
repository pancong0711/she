/** Safe config readers/writers shared by model-proxy agent writers. */

import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isRecord, type JsonRecord } from './types.js'

export async function readConfigText(path: string): Promise<{ readonly exists: boolean; readonly text?: string }> {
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

export async function readJsonConfig(path: string): Promise<{ readonly exists: boolean; readonly value?: JsonRecord }> {
  const current = await readConfigText(path)
  if (!current.exists) return { exists: false }
  const parsed = JSON.parse(current.text ?? '') as unknown
  if (!isRecord(parsed)) throw new Error('agent config root must be a JSON object')
  return { exists: true, value: parsed }
}

export async function writeJsonConfig(path: string, value: JsonRecord): Promise<void> {
  const directory = dirname(path)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await chmod(directory, 0o700).catch(() => undefined)
  const temporary = `${path}.she.${String(process.pid)}.${Date.now()}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    await rename(temporary, path)
    await chmod(path, 0o600)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}

export async function writeConfigText(path: string, text: string): Promise<void> {
  const directory = dirname(path)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await chmod(directory, 0o700).catch(() => undefined)
  const temporary = `${path}.she.${String(process.pid)}.${Date.now()}.tmp`
  try {
    await writeFile(temporary, text, { mode: 0o600, flag: 'wx' })
    await rename(temporary, path)
    await chmod(path, 0o600)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}
