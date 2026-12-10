/** Upload an encrypted snapshot to a remote object store, manifest last. */

import { access, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

export interface RemoteObjectView {
  readonly path: string
  readonly size: number
}

export interface RemoteBlobStore {
  stat(remotePath: string): Promise<RemoteObjectView | undefined>
  putFile(localPath: string, remotePath: string): Promise<RemoteObjectView>
  getFile(remotePath: string, localPath: string): Promise<void>
}

export interface UploadSnapshotInput {
  readonly encryptedRoot: string
  readonly remoteRoot: string
  readonly snapshotId: string
  readonly store: RemoteBlobStore
  readonly onProgress?: (uploadedBytes: number, totalBytes: number) => void
}

export interface UploadSnapshotResult {
  readonly snapshotPrefix: string
  readonly manifestPath: string
  readonly catalogPath?: string
  readonly uploadedObjects: number
  readonly skippedObjects: number
  readonly uploadedBytes: number
}

function trimRemoteRoot(value: string): string {
  const root = value.trim().replace(/\/+$/, '')
  if (root === '') throw new Error('remoteRoot must not be empty')
  if (!root.startsWith('/')) throw new Error('remoteRoot must be absolute')
  if (root.includes('\u0000') || root.split('/').includes('..')) throw new Error('remoteRoot is unsafe')
  return root
}

function safeRemoteSegment(value: string, field: string): string {
  const segment = value.trim()
  if (segment === '' || segment === '.' || segment === '..' || segment.includes('/') || segment.includes('\\') || segment.includes('\u0000')) {
    throw new Error(`${field} is not a safe remote path segment`)
  }
  return segment
}

export async function uploadEncryptedSnapshot(input: UploadSnapshotInput): Promise<UploadSnapshotResult> {
  const remoteRoot = trimRemoteRoot(input.remoteRoot)
  const snapshotId = safeRemoteSegment(input.snapshotId, 'snapshotId')
  const objects = await readdir(join(input.encryptedRoot, 'objects'))
  const objectFiles = objects.filter(name => name.endsWith('.enc')).sort()
  const manifestLocal = join(input.encryptedRoot, 'manifest.enc')
  const manifestInfo = await stat(manifestLocal)
  const catalogLocal = join(input.encryptedRoot, 'catalog.enc')
  const catalogExists = await access(catalogLocal).then(() => true).catch(() => false)
  const catalogInfo = catalogExists ? await stat(catalogLocal) : undefined
  let totalBytes = manifestInfo.size + (catalogInfo?.size ?? 0)
  for (const objectFile of objectFiles) totalBytes += (await stat(join(input.encryptedRoot, 'objects', objectFile))).size
  let uploadedBytes = 0
  let uploadedObjects = 0
  let skippedObjects = 0
  for (const objectFile of objectFiles) {
    const localPath = join(input.encryptedRoot, 'objects', objectFile)
    const remotePath = `${remoteRoot}/objects/${objectFile}`
    const localInfo = await stat(localPath)
    const existing = await input.store.stat(remotePath)
    if (existing !== undefined) {
      if (existing.size !== localInfo.size) throw new Error(`remote object size mismatch: ${remotePath}`)
      skippedObjects += 1
      uploadedBytes += localInfo.size
      input.onProgress?.(uploadedBytes, totalBytes)
      continue
    }
    const uploaded = await input.store.putFile(localPath, remotePath)
    if (uploaded.size !== localInfo.size) throw new Error(`remote object upload size mismatch: ${remotePath}`)
    uploadedObjects += 1
    uploadedBytes += uploaded.size
    input.onProgress?.(uploadedBytes, totalBytes)
  }
  const snapshotPrefix = `${remoteRoot}/snapshots/${snapshotId}`
  let catalogPath: string | undefined
  if (catalogExists && catalogInfo !== undefined) {
    catalogPath = `${snapshotPrefix}/catalog.enc`
    const existingCatalog = await input.store.stat(catalogPath)
    if (existingCatalog === undefined) {
      const uploadedCatalog = await input.store.putFile(catalogLocal, catalogPath)
      if (uploadedCatalog.size !== catalogInfo.size) throw new Error('remote catalog upload size mismatch')
      uploadedBytes += uploadedCatalog.size
    } else if (existingCatalog.size !== catalogInfo.size) {
      throw new Error('remote catalog already exists with a different size')
    } else {
      uploadedBytes += catalogInfo.size
    }
  }
  const manifestPath = `${snapshotPrefix}/manifest.enc`
  const manifestExisting = await input.store.stat(manifestPath)
  if (manifestExisting === undefined) {
    const uploadedManifest = await input.store.putFile(manifestLocal, manifestPath)
    if (uploadedManifest.size !== manifestInfo.size) throw new Error('remote manifest upload size mismatch')
    uploadedBytes += uploadedManifest.size
  } else if (manifestExisting.size !== manifestInfo.size) {
    throw new Error('remote manifest already exists with a different size')
  } else {
    uploadedBytes += manifestInfo.size
  }
  input.onProgress?.(totalBytes, totalBytes)
  return {
    snapshotPrefix,
    manifestPath,
    ...(catalogPath === undefined ? {} : { catalogPath }),
    uploadedObjects,
    skippedObjects,
    uploadedBytes,
  }
}
