/** Durable host-side store for inbound gateway attachments. */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AttachmentRef } from '@she/protocol'

export type AttachmentStoreErrorCode =
  | 'invalid_request'
  | 'not_found'
  | 'forbidden'
  | 'conflict'
  | 'quota_exceeded'

const DEFAULT_MAX_TOTAL_BYTES = 1024 * 1024 * 1024
const DEFAULT_MAX_FILES = 10_000
const DEFAULT_MAX_CONNECTOR_BYTES = 512 * 1024 * 1024
const DEFAULT_MAX_CONNECTOR_FILES = 5_000
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60_000

const ATTACHMENT_ID_PATTERN = /^att-[A-Za-z0-9._-]{1,80}$/

/**
 * Resolve the connector ownership boundary from an authenticated principal.
 *
 * Owner-authenticated requests (including tokenless local installs) may act
 * for any connector, so they must not be constrained by a client-supplied
 * `connectorId`. Only a connector-scoped bearer token creates an ownership
 * boundary for attachment references.
 */
export function attachmentConnectorScope(
  auth: { readonly kind: 'owner' | 'connector'; readonly connectorId?: string } | undefined,
): string | undefined {
  if (auth?.kind !== 'connector') return undefined
  const connectorId = auth.connectorId?.trim()
  return connectorId === undefined || connectorId === '' ? undefined : connectorId
}

export class AttachmentStoreError extends Error {
  constructor(readonly code: AttachmentStoreErrorCode, message: string) {
    super(message)
    this.name = 'AttachmentStoreError'
  }
}

export interface StoredAttachment {
  readonly ref: AttachmentRef
  readonly bytes: Uint8Array
  readonly connectorId?: string
  readonly createdAt: number
  readonly expiresAt: number
}

interface AttachmentMetadata {
  readonly id: string
  readonly fileName: string
  readonly mediaType?: string
  readonly bytes: number
  readonly sha256: string
  readonly source: 'upload'
  readonly connectorId?: string
  readonly createdAt: number
  readonly expiresAt: number
}

export interface AttachmentStoreOptions {
  readonly root: string
  readonly maxBytes: number
  readonly now?: () => number
  /** Cumulative store-wide byte quota. */
  readonly maxTotalBytes?: number
  /** Cumulative store-wide file quota. */
  readonly maxFiles?: number
  /** Per-connector cumulative byte quota. Owner uploads count only globally. */
  readonly maxConnectorBytes?: number
  /** Per-connector cumulative file quota. Owner uploads count only globally. */
  readonly maxConnectorFiles?: number
  /** TTL for unreferenced uploads. Referenced uploads are retained and refreshed. */
  readonly ttlMs?: number
}

export interface AttachmentConnectorUsageView {
  readonly connectorId: string
  readonly files: number
  readonly bytes: number
  readonly maxFiles: number
  readonly maxBytes: number
}

export interface AttachmentUsageView {
  readonly files: number
  readonly bytes: number
  readonly maxFiles: number
  readonly maxTotalBytes: number
  readonly connectors: readonly AttachmentConnectorUsageView[]
}

export interface AttachmentSweepResultView {
  readonly scanned: number
  readonly removedExpired: number
  readonly removedOrphans: number
  readonly removedBytes: number
  readonly failed: number
  readonly usage: AttachmentUsageView
}

export interface AttachmentStoreStatusView {
  readonly usage: AttachmentUsageView
  readonly maxBytes: number
  readonly ttlMs: number
  readonly lastSweep?: AttachmentSweepResultView
}

interface IndexedAttachment {
  readonly metadata: AttachmentMetadata
}

interface AttachmentScan {
  readonly entries: Map<string, IndexedAttachment>
  readonly corruptMetadataPaths: readonly string[]
  readonly missingBytePaths: readonly string[]
  readonly orphanBytePaths: readonly string[]
  readonly tempPaths: readonly string[]
}

function assertAttachmentId(id: string): string {
  const value = id.trim()
  if (!ATTACHMENT_ID_PATTERN.test(value)) {
    throw new AttachmentStoreError('invalid_request', 'attachment id is invalid')
  }
  return value
}

function assertFileName(fileName: string): string {
  const value = fileName.trim()
  if (value === '' || value.length > 255 || value.includes('\0') || /[\\/]/.test(value)) {
    throw new AttachmentStoreError('invalid_request', 'attachment fileName is invalid')
  }
  return value
}

function normalizeConnectorId(connectorId: string | undefined): string | undefined {
  if (connectorId === undefined) return undefined
  const value = connectorId.trim()
  if (value === '') return undefined
  if (value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new AttachmentStoreError('invalid_request', 'attachment connectorId is invalid')
  }
  return value
}

function assertPositiveInteger(value: number | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new AttachmentStoreError('invalid_request', `${label} must be a positive integer`)
  }
  return value
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function metadataOf(raw: string, fallbackTtlMs: number): AttachmentMetadata {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new AttachmentStoreError('not_found', 'attachment metadata is corrupted')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new AttachmentStoreError('not_found', 'attachment metadata is corrupted')
  }
  const record = parsed as Record<string, unknown>
  if (
    typeof record.id !== 'string'
    || typeof record.fileName !== 'string'
    || typeof record.bytes !== 'number'
    || !Number.isSafeInteger(record.bytes)
    || record.bytes < 0
    || typeof record.sha256 !== 'string'
    || record.source !== 'upload'
    || typeof record.createdAt !== 'number'
    || !Number.isFinite(record.createdAt)
  ) {
    throw new AttachmentStoreError('not_found', 'attachment metadata is invalid')
  }
  const createdAt = record.createdAt
  const expiresAt = typeof record.expiresAt === 'number' && Number.isFinite(record.expiresAt)
    ? record.expiresAt
    : createdAt + fallbackTtlMs
  const connectorId = typeof record.connectorId === 'string' && record.connectorId.trim() !== ''
    ? normalizeConnectorId(record.connectorId)
    : undefined
  return {
    id: assertAttachmentId(record.id),
    fileName: assertFileName(record.fileName),
    ...(typeof record.mediaType === 'string' && record.mediaType.trim() !== '' ? { mediaType: record.mediaType.trim() } : {}),
    bytes: record.bytes,
    sha256: record.sha256,
    source: 'upload',
    ...(connectorId === undefined ? {} : { connectorId }),
    createdAt,
    expiresAt,
  }
}

function refOf(metadata: AttachmentMetadata): AttachmentRef {
  return {
    id: metadata.id,
    fileName: metadata.fileName,
    ...(metadata.mediaType === undefined ? {} : { mediaType: metadata.mediaType }),
    bytes: metadata.bytes,
    sha256: metadata.sha256,
    source: 'upload',
  }
}

function fileId(name: string, extension: '.json' | '.bin'): string | undefined {
  if (!name.endsWith(extension)) return undefined
  const id = name.slice(0, -extension.length)
  return ATTACHMENT_ID_PATTERN.test(id) ? id : undefined
}

/**
 * Stores inbound attachment metadata and bytes under a private 0700 directory.
 * Only storage-backed ids can be attached to tasks; callers never supply paths.
 *
 * Quotas are reserved and committed under a per-store async lock, so concurrent
 * uploads cannot overshoot cumulative limits. Sweeps remove expired unreferenced
 * files and crash-orphaned bytes idempotently.
 */
export class AttachmentStore {
  private readonly now: () => number
  private readonly maxTotalBytes: number
  private readonly maxFiles: number
  private readonly maxConnectorBytes: number
  private readonly maxConnectorFiles: number
  private readonly attachmentTtlMs: number
  private index: Map<string, IndexedAttachment> | undefined
  private lock: Promise<void> = Promise.resolve()
  private lastSweep: AttachmentSweepResultView | undefined

  constructor(private readonly options: AttachmentStoreOptions) {
    if (options.root.trim() === '') throw new AttachmentStoreError('invalid_request', 'attachment root must not be empty')
    if (!Number.isInteger(options.maxBytes) || options.maxBytes < 1) {
      throw new AttachmentStoreError('invalid_request', 'attachment maxBytes must be a positive integer')
    }
    this.now = options.now ?? (() => Date.now())
    this.maxTotalBytes = assertPositiveInteger(options.maxTotalBytes, DEFAULT_MAX_TOTAL_BYTES, 'attachment maxTotalBytes')
    this.maxFiles = assertPositiveInteger(options.maxFiles, DEFAULT_MAX_FILES, 'attachment maxFiles')
    this.maxConnectorBytes = assertPositiveInteger(options.maxConnectorBytes, DEFAULT_MAX_CONNECTOR_BYTES, 'attachment maxConnectorBytes')
    this.maxConnectorFiles = assertPositiveInteger(options.maxConnectorFiles, DEFAULT_MAX_CONNECTOR_FILES, 'attachment maxConnectorFiles')
    this.attachmentTtlMs = assertPositiveInteger(options.ttlMs, DEFAULT_TTL_MS, 'attachment ttlMs')
  }

  get root(): string {
    return this.options.root
  }

  get maxBytes(): number {
    return this.options.maxBytes
  }

  get ttlMs(): number {
    return this.attachmentTtlMs
  }

  private bytesPath(id: string): string {
    return join(this.options.root, `${id}.bin`)
  }

  private metadataPath(id: string): string {
    return join(this.options.root, `${id}.json`)
  }

  private async withLock<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.lock
    let release!: () => void
    this.lock = new Promise<void>(resolve => { release = resolve })
    await previous
    try {
      return await fn()
    } finally {
      release()
    }
  }

  private async scanLocked(): Promise<AttachmentScan> {
    await mkdir(this.options.root, { recursive: true, mode: 0o700 })
    const names = await readdir(this.options.root)
    const entries = new Map<string, IndexedAttachment>()
    const corruptMetadataPaths: string[] = []
    const missingBytePaths: string[] = []
    const orphanBytePaths: string[] = []
    const tempPaths: string[] = []
    const knownIds = new Set<string>()
    for (const name of names) {
      if (name.startsWith('.tmp-')) {
        tempPaths.push(join(this.options.root, name))
        continue
      }
      const id = fileId(name, '.json')
      if (id === undefined) continue
      const metadataPath = join(this.options.root, name)
      let metadata: AttachmentMetadata
      try {
        metadata = metadataOf(await readFile(metadataPath, 'utf8'), this.attachmentTtlMs)
      } catch {
        corruptMetadataPaths.push(metadataPath)
        continue
      }
      const bytesPath = this.bytesPath(metadata.id)
      try {
        const info = await stat(bytesPath)
        if (!info.isFile() || info.size !== metadata.bytes) {
          missingBytePaths.push(metadataPath)
          continue
        }
      } catch {
        missingBytePaths.push(metadataPath)
        continue
      }
      entries.set(metadata.id, { metadata })
      knownIds.add(metadata.id)
    }
    for (const name of names) {
      const id = fileId(name, '.bin')
      if (id === undefined) continue
      if (!knownIds.has(id)) orphanBytePaths.push(join(this.options.root, name))
    }
    return { entries, corruptMetadataPaths, missingBytePaths, orphanBytePaths, tempPaths }
  }

  private async ensureIndexLocked(): Promise<Map<string, IndexedAttachment>> {
    if (this.index !== undefined) return this.index
    const scan = await this.scanLocked()
    this.index = scan.entries
    return this.index
  }

  private usageLocked(entries: Map<string, IndexedAttachment>): AttachmentUsageView {
    let bytes = 0
    const connectors = new Map<string, { files: number; bytes: number }>()
    for (const entry of entries.values()) {
      bytes += entry.metadata.bytes
      if (entry.metadata.connectorId === undefined) continue
      const current = connectors.get(entry.metadata.connectorId) ?? { files: 0, bytes: 0 }
      current.files += 1
      current.bytes += entry.metadata.bytes
      connectors.set(entry.metadata.connectorId, current)
    }
    return {
      files: entries.size,
      bytes,
      maxFiles: this.maxFiles,
      maxTotalBytes: this.maxTotalBytes,
      connectors: [...connectors.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([connectorId, usage]) => ({
          connectorId,
          files: usage.files,
          bytes: usage.bytes,
          maxFiles: this.maxConnectorFiles,
          maxBytes: this.maxConnectorBytes,
        })),
    }
  }

  private async writeMetadataAtomicLocked(metadata: AttachmentMetadata): Promise<void> {
    const tmpPath = join(this.options.root, `.tmp-${metadata.id}-${randomUUID()}`)
    await writeFile(tmpPath, `${JSON.stringify(metadata)}\n`, { mode: 0o600, flag: 'wx' })
    try {
      await rename(tmpPath, this.metadataPath(metadata.id))
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => undefined)
      throw error
    }
  }

  private async removeFilesLocked(id: string): Promise<boolean> {
    try {
      await Promise.all([
        rm(this.metadataPath(id), { force: true }),
        rm(this.bytesPath(id), { force: true }),
      ])
      return true
    } catch {
      return false
    }
  }

  async put(input: {
    readonly fileName: string
    readonly mediaType?: string
    readonly bytes: Uint8Array
    readonly sha256?: string
    readonly connectorId?: string
  }): Promise<StoredAttachment> {
    const fileName = assertFileName(input.fileName)
    const bytes = Buffer.from(input.bytes)
    if (bytes.byteLength > this.options.maxBytes) {
      throw new AttachmentStoreError('invalid_request', `attachment exceeds maximum size ${String(this.options.maxBytes)} bytes`)
    }
    const digest = sha256(bytes)
    if (input.sha256 !== undefined && input.sha256.trim() !== '' && input.sha256.trim().toLowerCase() !== digest) {
      throw new AttachmentStoreError('invalid_request', 'attachment sha256 does not match uploaded bytes')
    }
    const mediaType = input.mediaType?.trim()
    if (mediaType !== undefined && (mediaType.length > 127 || /\r|\n/.test(mediaType))) {
      throw new AttachmentStoreError('invalid_request', 'attachment mediaType is invalid')
    }
    const connectorId = normalizeConnectorId(input.connectorId)

    return await this.withLock(async () => {
      const index = await this.ensureIndexLocked()
      const usage = this.usageLocked(index)
      if (usage.files + 1 > this.maxFiles) {
        throw new AttachmentStoreError(
          'quota_exceeded',
          `attachment store file quota exceeded: ${String(usage.files)}/${String(this.maxFiles)} files`,
        )
      }
      if (usage.bytes + bytes.byteLength > this.maxTotalBytes) {
        throw new AttachmentStoreError(
          'quota_exceeded',
          `attachment store byte quota exceeded: ${String(usage.bytes + bytes.byteLength)} > ${String(this.maxTotalBytes)} bytes`,
        )
      }
      if (connectorId !== undefined) {
        const current = usage.connectors.find(item => item.connectorId === connectorId)
        const files = current?.files ?? 0
        const usedBytes = current?.bytes ?? 0
        if (files + 1 > this.maxConnectorFiles) {
          throw new AttachmentStoreError(
            'quota_exceeded',
            `attachment connector file quota exceeded for ${connectorId}: ${String(files)}/${String(this.maxConnectorFiles)} files`,
          )
        }
        if (usedBytes + bytes.byteLength > this.maxConnectorBytes) {
          throw new AttachmentStoreError(
            'quota_exceeded',
            `attachment connector byte quota exceeded for ${connectorId}: ${String(usedBytes + bytes.byteLength)} > ${String(this.maxConnectorBytes)} bytes`,
          )
        }
      }
      const createdAt = this.now()
      const metadata: AttachmentMetadata = {
        id: assertAttachmentId(`att-${randomUUID()}`),
        fileName,
        ...(mediaType === undefined || mediaType === '' ? {} : { mediaType }),
        bytes: bytes.byteLength,
        sha256: digest,
        source: 'upload',
        ...(connectorId === undefined ? {} : { connectorId }),
        createdAt,
        expiresAt: createdAt + this.attachmentTtlMs,
      }
      await mkdir(this.options.root, { recursive: true, mode: 0o700 })
      await writeFile(this.bytesPath(metadata.id), bytes, { mode: 0o600, flag: 'wx' })
      try {
        await writeFile(this.metadataPath(metadata.id), `${JSON.stringify(metadata)}\n`, { mode: 0o600, flag: 'wx' })
      } catch (error) {
        await rm(this.bytesPath(metadata.id), { force: true }).catch(() => undefined)
        throw error
      }
      index.set(metadata.id, { metadata })
      return {
        ref: refOf(metadata),
        bytes,
        ...(metadata.connectorId === undefined ? {} : { connectorId: metadata.connectorId }),
        createdAt: metadata.createdAt,
        expiresAt: metadata.expiresAt,
      }
    })
  }

  private async readLocked(id: string): Promise<StoredAttachment | undefined> {
    let rawMetadata: string
    try {
      rawMetadata = await readFile(this.metadataPath(id), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
    const metadata = metadataOf(rawMetadata, this.attachmentTtlMs)
    let bytes: Buffer
    try {
      bytes = await readFile(this.bytesPath(id))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new AttachmentStoreError('conflict', `attachment ${id} bytes are missing`)
      }
      throw error
    }
    if (bytes.byteLength !== metadata.bytes || sha256(bytes) !== metadata.sha256) {
      throw new AttachmentStoreError('conflict', `attachment ${id} bytes are corrupted`)
    }
    return {
      ref: refOf(metadata),
      bytes,
      ...(metadata.connectorId === undefined ? {} : { connectorId: metadata.connectorId }),
      createdAt: metadata.createdAt,
      expiresAt: metadata.expiresAt,
    }
  }

  async get(id: string): Promise<StoredAttachment | undefined> {
    const safeId = assertAttachmentId(id)
    return await this.withLock(async () => await this.readLocked(safeId))
  }

  private async refreshExpiryLocked(id: string): Promise<void> {
    const index = await this.ensureIndexLocked()
    const entry = index.get(id)
    if (entry === undefined) return
    const desired = this.now() + this.attachmentTtlMs
    if (entry.metadata.expiresAt >= desired - 1_000) return
    const metadata: AttachmentMetadata = { ...entry.metadata, expiresAt: desired }
    await this.writeMetadataAtomicLocked(metadata)
    index.set(id, { metadata })
  }

  /**
   * Resolve client-provided refs against server-side stored metadata. When a
   * connector origin is provided, an attachment uploaded by another connector
   * (or by a different principal) cannot be referenced.
   */
  async resolveRefs(
    refs: readonly AttachmentRef[],
    options: { readonly connectorId?: string } = {},
  ): Promise<readonly AttachmentRef[]> {
    const connectorId = normalizeConnectorId(options.connectorId)
    return await this.withLock(async () => {
      const resolved: AttachmentRef[] = []
      const seen = new Set<string>()
      for (const supplied of refs) {
        const id = assertAttachmentId(supplied.id)
        if (seen.has(id)) continue
        seen.add(id)
        const stored = await this.readLocked(id)
        if (stored === undefined) throw new AttachmentStoreError('not_found', `attachment not found: ${id}`)
        if (connectorId !== undefined && stored.connectorId !== connectorId) {
          throw new AttachmentStoreError('forbidden', `attachment ${id} does not belong to this connector`)
        }
        await this.refreshExpiryLocked(id)
        resolved.push(stored.ref)
      }
      return resolved
    })
  }

  async remove(id: string): Promise<boolean> {
    const safeId = assertAttachmentId(id)
    return await this.withLock(async () => {
      const index = await this.ensureIndexLocked()
      if (!index.has(safeId)) return false
      const removed = await this.removeFilesLocked(safeId)
      if (removed) index.delete(safeId)
      return removed
    })
  }

  async usage(): Promise<AttachmentUsageView> {
    return await this.withLock(async () => {
      const index = await this.ensureIndexLocked()
      return this.usageLocked(index)
    })
  }

  async status(): Promise<AttachmentStoreStatusView> {
    return await this.withLock(async () => {
      const index = await this.ensureIndexLocked()
      return {
        usage: this.usageLocked(index),
        maxBytes: this.options.maxBytes,
        ttlMs: this.ttlMs,
        ...(this.lastSweep === undefined ? {} : { lastSweep: this.lastSweep }),
      }
    })
  }

  /**
   * Reclaim expired unreferenced files and crash-orphaned bytes. Referenced
   * files are retained and their expiration is refreshed so unlinking later
   * still gets a full TTL grace window. Safe to call repeatedly.
   */
  async sweep(options: {
    readonly referencedIds?: ReadonlySet<string>
    readonly now?: number
  } = {}): Promise<AttachmentSweepResultView> {
    const now = options.now ?? this.now()
    const referencedIds = options.referencedIds ?? new Set<string>()
    return await this.withLock(async () => {
      const scan = await this.scanLocked()
      let removedExpired = 0
      let removedOrphans = 0
      let removedBytes = 0
      let failed = 0
      for (const path of [...scan.corruptMetadataPaths, ...scan.missingBytePaths, ...scan.tempPaths]) {
        try {
          await rm(path, { force: true })
          removedOrphans += 1
        } catch {
          failed += 1
        }
      }
      for (const path of scan.orphanBytePaths) {
        try {
          await rm(path, { force: true })
          removedOrphans += 1
        } catch {
          failed += 1
        }
      }
      const entries = new Map(scan.entries)
      for (const [id, entry] of [...entries.entries()]) {
        if (entry.metadata.expiresAt > now) continue
        if (referencedIds.has(id)) {
          const refreshed: AttachmentMetadata = { ...entry.metadata, expiresAt: now + this.attachmentTtlMs }
          try {
            await this.writeMetadataAtomicLocked(refreshed)
            entries.set(id, { metadata: refreshed })
          } catch {
            failed += 1
          }
          continue
        }
        if (await this.removeFilesLocked(id)) {
          entries.delete(id)
          removedExpired += 1
          removedBytes += entry.metadata.bytes
        } else {
          failed += 1
        }
      }
      this.index = entries
      const result: AttachmentSweepResultView = {
        scanned: scan.entries.size + scan.corruptMetadataPaths.length + scan.missingBytePaths.length + scan.orphanBytePaths.length,
        removedExpired,
        removedOrphans,
        removedBytes,
        failed,
        usage: this.usageLocked(entries),
      }
      this.lastSweep = result
      return result
    })
  }
}
