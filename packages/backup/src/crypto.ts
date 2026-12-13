/** Client-side encryption for structured backup snapshots. */

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { access, appendFile, chmod, mkdir, open, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { join, resolve } from 'node:path'
import { readBackupManifest, writeBackupManifest } from './manifest.js'
import { verifyBackupSnapshot } from './verify.js'
import type { BackupManifest, VerifySnapshotResult } from './types.js'

const MAGIC = Buffer.from('SHEBK1', 'utf8')
const IV_BYTES = 12
const TAG_BYTES = 16
const HEADER_BYTES = MAGIC.length + IV_BYTES
const KEY_BYTES = 32

export interface EncryptedSnapshotResult {
  readonly manifest: BackupManifest
  readonly encryptedRoot: string
  readonly manifestPath: string
  readonly catalogPath?: string
  readonly objectCount: number
  readonly encryptedBytes: number
}

export interface DecryptedSnapshotResult {
  readonly decryptedRoot: string
  readonly verification: VerifySnapshotResult
}

export function deriveBackupEncryptionKey(secret: string | Buffer): Buffer {
  if (Buffer.isBuffer(secret) && secret.byteLength === KEY_BYTES) return Buffer.from(secret)
  return createHash('sha256').update(secret).digest()
}

export function backupObjectId(key: Buffer, plaintextSha256: string): string {
  if (key.byteLength !== KEY_BYTES) throw new Error('backup encryption key must be 32 bytes')
  if (!/^[a-f0-9]{64}$/.test(plaintextSha256)) throw new Error('plaintext sha256 must be lowercase hex')
  return createHmac('sha256', key).update(plaintextSha256).digest('hex')
}

export async function encryptBackupFile(inputPath: string, outputPath: string, key: Buffer): Promise<number> {
  if (key.byteLength !== KEY_BYTES) throw new Error('backup encryption key must be 32 bytes')
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  await mkdir(join(outputPath, '..'), { recursive: true, mode: 0o700 })
  try {
    await writeFile(outputPath, Buffer.concat([MAGIC, iv]), { flag: 'wx', mode: 0o600 })
    await pipeline(
      createReadStream(inputPath),
      cipher,
      createWriteStream(outputPath, { flags: 'a', mode: 0o600 }),
    )
    await appendFile(outputPath, cipher.getAuthTag())
    return (await stat(outputPath)).size
  } catch (error) {
    await rm(outputPath, { force: true })
    throw error
  }
}

export async function decryptBackupFile(inputPath: string, outputPath: string, key: Buffer): Promise<number> {
  if (key.byteLength !== KEY_BYTES) throw new Error('backup encryption key must be 32 bytes')
  const info = await stat(inputPath)
  if (info.size < HEADER_BYTES + TAG_BYTES) throw new Error('encrypted backup file is truncated')
  const handle = await open(inputPath, 'r')
  let iv: Buffer
  let tag: Buffer
  try {
    const header = Buffer.alloc(HEADER_BYTES)
    const headerRead = await handle.read(header, 0, HEADER_BYTES, 0)
    if (headerRead.bytesRead !== HEADER_BYTES || !header.subarray(0, MAGIC.length).equals(MAGIC)) {
      throw new Error('encrypted backup file header is invalid')
    }
    iv = header.subarray(MAGIC.length)
    tag = Buffer.alloc(TAG_BYTES)
    const tagRead = await handle.read(tag, 0, TAG_BYTES, info.size - TAG_BYTES)
    if (tagRead.bytesRead !== TAG_BYTES) throw new Error('encrypted backup file tag is truncated')
  } finally {
    await handle.close()
  }
  await mkdir(join(outputPath, '..'), { recursive: true, mode: 0o700 })
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  try {
    await pipeline(
      createReadStream(inputPath, { start: HEADER_BYTES, end: info.size - TAG_BYTES - 1 }),
      decipher,
      createWriteStream(outputPath, { flags: 'wx', mode: 0o600 }),
    )
    return (await stat(outputPath)).size
  } catch (error) {
    await rm(outputPath, { force: true })
    throw new Error(`backup decryption failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function requireEmptyDirectory(root: string): Promise<void> {
  await mkdir(root, { recursive: true, mode: 0o700 })
  await chmod(root, 0o700)
  const entries = await readdir(root)
  if (entries.length > 0) throw new Error('backup output directory must be empty')
}

export async function encryptBackupSnapshot(stagingRoot: string, encryptedRoot: string, key: Buffer): Promise<EncryptedSnapshotResult> {
  if (key.byteLength !== KEY_BYTES) throw new Error('backup encryption key must be 32 bytes')
  const sourceRoot = resolve(stagingRoot)
  const targetRoot = resolve(encryptedRoot)
  await requireEmptyDirectory(targetRoot)
  const objectsRoot = join(targetRoot, 'objects')
  await mkdir(objectsRoot, { recursive: true, mode: 0o700 })
  const manifest = await readBackupManifest(join(sourceRoot, 'manifest.json'))
  const verification = await verifyBackupSnapshot(sourceRoot)
  if (!verification.ok) throw new Error(`cannot encrypt an invalid snapshot: ${verification.issues.join('; ')}`)
  const objectIds = new Set<string>()
  let encryptedBytes = 0
  for (const file of manifest.files) {
    if (file.type !== 'file' || objectIds.has(file.sha256)) continue
    const objectId = backupObjectId(key, file.sha256)
    objectIds.add(file.sha256)
    encryptedBytes += await encryptBackupFile(
      join(sourceRoot, 'objects', `${file.sha256}.blob`),
      join(objectsRoot, `${objectId}.enc`),
      key,
    )
  }
  const catalogSource = join(sourceRoot, 'catalog.sqlite')
  const catalogExists = await access(catalogSource).then(() => true).catch(() => false)
  const catalogPath = catalogExists ? join(targetRoot, 'catalog.enc') : undefined
  if (catalogPath !== undefined) {
    encryptedBytes += await encryptBackupFile(catalogSource, catalogPath, key)
  }
  const plainManifest = join(targetRoot, 'manifest.json')
  await writeBackupManifest(plainManifest, manifest)
  encryptedBytes += await encryptBackupFile(plainManifest, join(targetRoot, 'manifest.enc'), key)
  await rm(plainManifest, { force: true })
  return {
    manifest,
    encryptedRoot: targetRoot,
    manifestPath: join(targetRoot, 'manifest.enc'),
    ...(catalogPath === undefined ? {} : { catalogPath }),
    objectCount: objectIds.size,
    encryptedBytes,
  }
}

export async function decryptBackupSnapshot(encryptedRoot: string, decryptedRoot: string, key: Buffer): Promise<DecryptedSnapshotResult> {
  if (key.byteLength !== KEY_BYTES) throw new Error('backup encryption key must be 32 bytes')
  const sourceRoot = resolve(encryptedRoot)
  const targetRoot = resolve(decryptedRoot)
  await requireEmptyDirectory(targetRoot)
  const objectsRoot = join(targetRoot, 'objects')
  await mkdir(objectsRoot, { recursive: true, mode: 0o700 })
  const catalogEncrypted = join(sourceRoot, 'catalog.enc')
  const catalogExists = await access(catalogEncrypted).then(() => true).catch(() => false)
  if (catalogExists) await decryptBackupFile(catalogEncrypted, join(targetRoot, 'catalog.sqlite'), key)
  const manifestPath = join(targetRoot, 'manifest.json')
  await decryptBackupFile(join(sourceRoot, 'manifest.enc'), manifestPath, key)
  const manifest = await readBackupManifest(manifestPath)
  const restored = new Set<string>()
  for (const file of manifest.files) {
    if (file.type !== 'file' || restored.has(file.sha256)) continue
    restored.add(file.sha256)
    await decryptBackupFile(
      join(sourceRoot, 'objects', `${backupObjectId(key, file.sha256)}.enc`),
      join(objectsRoot, `${file.sha256}.blob`),
      key,
    )
  }
  return { decryptedRoot: targetRoot, verification: await verifyBackupSnapshot(targetRoot) }
}

export async function writeEncryptionKeyFile(path: string, key: Buffer): Promise<void> {
  if (key.byteLength !== KEY_BYTES) throw new Error('backup encryption key must be 32 bytes')
  await writeFile(path, key, { mode: 0o600 })
  await chmod(path, 0o600)
}
