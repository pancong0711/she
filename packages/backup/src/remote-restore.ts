/** Download, decrypt and restore a remote encrypted snapshot into a new target. */

import { mkdir, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { backupObjectId, decryptBackupFile, decryptBackupSnapshot, deriveBackupEncryptionKey } from './crypto.js'
import { readBackupManifest } from './manifest.js'
import { restoreBackupSnapshot } from './restore.js'
import type { RemoteBlobStore } from './uploader.js'
import type { VerifySnapshotResult } from './types.js'

export interface RestoreFromRemoteInput {
  readonly remoteRoot: string
  readonly snapshotId: string
  readonly store: RemoteBlobStore
  readonly encryptionKey: string | Buffer
  readonly workRoot: string
  readonly targetRoot: string
  readonly pathPrefix?: string
  readonly onProgress?: (downloadedBytes: number, totalBytes: number) => void
}

export interface RestoreFromRemoteResult {
  readonly targetRoot: string
  readonly restoredFiles: number
  readonly restoredBytes: number
  readonly verification: VerifySnapshotResult
}

function trimRoot(value: string): string {
  const root = value.trim().replace(/\/+$/, '')
  if (root === '' || !root.startsWith('/')) throw new Error('remoteRoot must be absolute')
  return root
}

export async function restoreEncryptedSnapshotFromRemote(input: RestoreFromRemoteInput): Promise<RestoreFromRemoteResult> {
  const remoteRoot = trimRoot(input.remoteRoot)
  if (!/^[A-Za-z0-9._-]+$/.test(input.snapshotId)) throw new Error('snapshotId is invalid')
  const workRoot = resolve(input.workRoot)
  const encryptedRoot = join(workRoot, 'encrypted')
  const decryptedRoot = join(workRoot, 'decrypted')
  await mkdir(join(encryptedRoot, 'objects'), { recursive: true, mode: 0o700 })
  const key = deriveBackupEncryptionKey(input.encryptionKey)
  const manifestRemote = `${remoteRoot}/snapshots/${input.snapshotId}/manifest.enc`
  const manifestLocal = join(encryptedRoot, 'manifest.enc')
  const catalogRemote = `${remoteRoot}/snapshots/${input.snapshotId}/catalog.enc`
  const catalogLocal = join(encryptedRoot, 'catalog.enc')
  await input.store.getFile(manifestRemote, manifestLocal)
  if (await input.store.stat(catalogRemote) !== undefined) await input.store.getFile(catalogRemote, catalogLocal)
  const plainManifest = join(workRoot, 'manifest.json')
  await decryptBackupFile(manifestLocal, plainManifest, key)
  const manifest = await readBackupManifest(plainManifest)
  const objectIds = [...new Set(manifest.files.filter(file => file.type === 'file').map(file => backupObjectId(key, file.sha256)))]
  let downloaded = 0
  const total = objectIds.length
  for (const objectId of objectIds) {
    await input.store.getFile(`${remoteRoot}/objects/${objectId}.enc`, join(encryptedRoot, 'objects', `${objectId}.enc`))
    downloaded += 1
    input.onProgress?.(downloaded, total)
  }
  const decrypted = await decryptBackupSnapshot(encryptedRoot, decryptedRoot, key)
  if (!decrypted.verification.ok) throw new Error(`restored snapshot verification failed: ${decrypted.verification.issues.join('; ')}`)
  const restored = await restoreBackupSnapshot({
    stagingRoot: decryptedRoot,
    targetRoot: input.targetRoot,
    ...(input.pathPrefix === undefined ? {} : { pathPrefix: input.pathPrefix }),
  })
  await rm(workRoot, { recursive: true, force: true })
  return {
    targetRoot: restored.targetRoot,
    restoredFiles: restored.restoredFiles,
    restoredBytes: restored.restoredBytes,
    verification: decrypted.verification,
  }
}
