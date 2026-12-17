/** Atomic file-backed ApprovalStore for local development and small installations. */

import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import type { ApprovalStore } from './kernel.js'
import type { ApprovalRecord } from './types.js'

interface ApprovalFileSnapshot {
  readonly schema: 1
  readonly savedAt: number
  readonly records: readonly ApprovalRecord[]
}

function isRecord(value: unknown): value is ApprovalRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Partial<ApprovalRecord>
  return typeof record.updatedAt === 'number'
    && typeof record.status === 'string'
    && typeof record.request === 'object'
    && record.request !== null
    && typeof record.request.approvalId === 'string'
    && typeof record.request.kind === 'string'
}

export class FileApprovalStore implements ApprovalStore {
  readonly filePath: string
  private readonly now: () => number
  private loaded: Map<string, ApprovalRecord> | undefined

  constructor(filePath: string, options: { readonly now?: () => number } = {}) {
    if (filePath.trim() === '') throw new Error('approval store path must not be empty')
    this.filePath = filePath
    this.now = options.now ?? Date.now
  }

  private load(): Map<string, ApprovalRecord> {
    if (this.loaded !== undefined) return this.loaded
    const records = new Map<string, ApprovalRecord>()
    try {
      const info = lstatSync(this.filePath)
      if (info.isSymbolicLink()) throw new Error(`approval store must not be a symlink: ${this.filePath}`)
      if (!info.isFile()) throw new Error(`approval store is not a regular file: ${this.filePath}`)
      chmodSync(this.filePath, 0o600)
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<ApprovalFileSnapshot>
      if (parsed.schema !== 1 || !Array.isArray(parsed.records)) {
        throw new Error(`invalid approval store: ${this.filePath}`)
      }
      for (const record of parsed.records) {
        if (!isRecord(record)) throw new Error(`invalid approval record in store: ${this.filePath}`)
        records.set(record.request.approvalId, record)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    this.loaded = records
    return records
  }

  private flush(): void {
    const records = this.load()
    const directory = dirname(this.filePath)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    chmodSync(directory, 0o700)
    try {
      if (lstatSync(this.filePath).isSymbolicLink()) {
        throw new Error(`approval store must not be a symlink: ${this.filePath}`)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const temporary = `${this.filePath}.${String(process.pid)}.${randomUUID()}.tmp`
    const snapshot: ApprovalFileSnapshot = {
      schema: 1,
      savedAt: this.now(),
      records: [...records.values()],
    }
    try {
      writeFileSync(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
      chmodSync(temporary, 0o600)
      renameSync(temporary, this.filePath)
      chmodSync(this.filePath, 0o600)
    } finally {
      try {
        unlinkSync(temporary)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
  }

  async get(approvalId: string): Promise<ApprovalRecord | undefined> {
    return this.load().get(approvalId)
  }

  async save(record: ApprovalRecord): Promise<void> {
    this.load().set(record.request.approvalId, record)
    this.flush()
  }

  async createIfAbsent(record: ApprovalRecord): Promise<boolean> {
    const records = this.load()
    if (records.has(record.request.approvalId)) return false
    records.set(record.request.approvalId, record)
    this.flush()
    return true
  }

  async compareAndSave(expected: ApprovalRecord, next: ApprovalRecord): Promise<boolean> {
    const records = this.load()
    const current = records.get(expected.request.approvalId)
    if (current === undefined || JSON.stringify(current) !== JSON.stringify(expected)) return false
    records.set(next.request.approvalId, next)
    this.flush()
    return true
  }

  async list(): Promise<readonly ApprovalRecord[]> {
    return [...this.load().values()]
  }
}
