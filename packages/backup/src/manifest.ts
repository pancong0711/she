import { readFile, writeFile } from 'node:fs/promises'
import type { BackupManifest } from './types.js'

function validateEntry(entry: unknown, index: number): void {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) throw new Error(`manifest.files[${String(index)}] must be an object`)
  const row = entry as Record<string, unknown>
  if (typeof row.sourceId !== 'string' || row.sourceId.trim() === '') throw new Error('file entry sourceId is invalid')
  if (typeof row.logicalPath !== 'string' || row.logicalPath.trim() === '') throw new Error('file entry logicalPath is invalid')
  if (row.type !== 'file' && row.type !== 'symlink') throw new Error('file entry type is invalid')
  if (typeof row.size !== 'number' || !Number.isInteger(row.size) || row.size < 0) throw new Error('file entry size is invalid')
  if (typeof row.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(row.sha256)) throw new Error('file entry sha256 is invalid')
  if (typeof row.mode !== 'number' || !Number.isInteger(row.mode)) throw new Error('file entry mode is invalid')
  if (typeof row.mtimeMs !== 'number' || !Number.isFinite(row.mtimeMs)) throw new Error('file entry mtimeMs is invalid')
}

export function parseBackupManifest(value: unknown): BackupManifest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('backup manifest must be an object')
  const row = value as Record<string, unknown>
  if (row.schema !== 1) throw new Error('backup manifest schema must be 1')
  if (typeof row.snapshotId !== 'string' || row.snapshotId.trim() === '') throw new Error('backup manifest snapshotId is invalid')
  if (typeof row.groupId !== 'string' || row.groupId.trim() === '') throw new Error('backup manifest groupId is invalid')
  if (typeof row.createdAt !== 'number' || !Number.isFinite(row.createdAt)) throw new Error('backup manifest createdAt is invalid')
  if (!Array.isArray(row.sources)) throw new Error('backup manifest sources must be an array')
  if (!Array.isArray(row.files)) throw new Error('backup manifest files must be an array')
  row.files.forEach(validateEntry)
  if (typeof row.objectCount !== 'number' || !Number.isInteger(row.objectCount) || row.objectCount < 0) throw new Error('backup manifest objectCount is invalid')
  if (typeof row.totalBytes !== 'number' || !Number.isInteger(row.totalBytes) || row.totalBytes < 0) throw new Error('backup manifest totalBytes is invalid')
  if (typeof row.scopeDigest !== 'string' || !/^[a-f0-9]{64}$/.test(row.scopeDigest)) throw new Error('backup manifest scopeDigest is invalid')
  return value as BackupManifest
}

export async function readBackupManifest(path: string): Promise<BackupManifest> {
  const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
  return parseBackupManifest(parsed)
}

export async function writeBackupManifest(path: string, manifest: BackupManifest): Promise<void> {
  parseBackupManifest(manifest)
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
}
