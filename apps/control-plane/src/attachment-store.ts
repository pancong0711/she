/** Durable host-side store for inbound gateway attachments. */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AttachmentRef } from '@she/protocol'

export type AttachmentStoreErrorCode = 'invalid_request' | 'not_found' | 'forbidden' | 'conflict'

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
}

export interface AttachmentStoreOptions {
  readonly root: string
  readonly maxBytes: number
  readonly now?: () => number
}

function assertAttachmentId(id: string): string {
  const value = id.trim()
  if (!/^att-[A-Za-z0-9._-]{1,80}$/.test(value)) {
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

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function metadataOf(raw: string): AttachmentMetadata {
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
  ) {
    throw new AttachmentStoreError('not_found', 'attachment metadata is invalid')
  }
  return {
    id: assertAttachmentId(record.id),
    fileName: assertFileName(record.fileName),
    ...(typeof record.mediaType === 'string' && record.mediaType.trim() !== '' ? { mediaType: record.mediaType.trim() } : {}),
    bytes: record.bytes,
    sha256: record.sha256,
    source: 'upload',
    ...(typeof record.connectorId === 'string' && record.connectorId.trim() !== '' ? { connectorId: record.connectorId.trim() } : {}),
    createdAt: record.createdAt,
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

/**
 * Stores inbound attachment metadata and bytes under a private 0700 directory.
 * Only storage-backed ids can be attached to tasks; callers never supply paths.
 */
export class AttachmentStore {
  private readonly now: () => number

  constructor(private readonly options: AttachmentStoreOptions) {
    if (options.root.trim() === '') throw new AttachmentStoreError('invalid_request', 'attachment root must not be empty')
    if (!Number.isInteger(options.maxBytes) || options.maxBytes < 1) {
      throw new AttachmentStoreError('invalid_request', 'attachment maxBytes must be a positive integer')
    }
    this.now = options.now ?? (() => Date.now())
  }

  get root(): string {
    return this.options.root
  }

  get maxBytes(): number {
    return this.options.maxBytes
  }

  private bytesPath(id: string): string {
    return join(this.options.root, `${id}.bin`)
  }

  private metadataPath(id: string): string {
    return join(this.options.root, `${id}.json`)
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
    const id = assertAttachmentId(`att-${randomUUID()}`)
    const metadata: AttachmentMetadata = {
      id,
      fileName,
      ...(mediaType === undefined || mediaType === '' ? {} : { mediaType }),
      bytes: bytes.byteLength,
      sha256: digest,
      source: 'upload',
      ...(input.connectorId === undefined || input.connectorId.trim() === '' ? {} : { connectorId: input.connectorId.trim() }),
      createdAt: this.now(),
    }
    await mkdir(this.options.root, { recursive: true, mode: 0o700 })
    await writeFile(this.bytesPath(id), bytes, { mode: 0o600, flag: 'wx' })
    try {
      await writeFile(this.metadataPath(id), `${JSON.stringify(metadata)}\n`, { mode: 0o600, flag: 'wx' })
    } catch (error) {
      await rm(this.bytesPath(id), { force: true }).catch(() => undefined)
      throw error
    }
    return {
      ref: refOf(metadata),
      bytes,
      ...(metadata.connectorId === undefined ? {} : { connectorId: metadata.connectorId }),
      createdAt: metadata.createdAt,
    }
  }

  async get(id: string): Promise<StoredAttachment | undefined> {
    const safeId = assertAttachmentId(id)
    let rawMetadata: string
    try {
      rawMetadata = await readFile(this.metadataPath(safeId), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
    const metadata = metadataOf(rawMetadata)
    const bytes = await readFile(this.bytesPath(safeId))
    if (bytes.byteLength !== metadata.bytes || sha256(bytes) !== metadata.sha256) {
      throw new AttachmentStoreError('conflict', `attachment ${safeId} bytes are corrupted`)
    }
    return {
      ref: refOf(metadata),
      bytes,
      ...(metadata.connectorId === undefined ? {} : { connectorId: metadata.connectorId }),
      createdAt: metadata.createdAt,
    }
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
    const resolved: AttachmentRef[] = []
    const seen = new Set<string>()
    for (const supplied of refs) {
      const id = assertAttachmentId(supplied.id)
      if (seen.has(id)) continue
      seen.add(id)
      const stored = await this.get(id)
      if (stored === undefined) throw new AttachmentStoreError('not_found', `attachment not found: ${id}`)
      if (options.connectorId !== undefined && options.connectorId !== '') {
        if (stored.connectorId !== options.connectorId) {
          throw new AttachmentStoreError('forbidden', `attachment ${id} does not belong to this connector`)
        }
      }
      resolved.push(stored.ref)
    }
    return resolved
  }
}
