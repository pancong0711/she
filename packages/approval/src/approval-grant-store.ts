/** Durable storage for user-created leader ApprovalGrants. */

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
import type { ApprovalGrant } from './grants.js'

export interface ApprovalGrantRepository {
  get(grantId: string): Promise<ApprovalGrant | undefined>
  listAll(): Promise<readonly ApprovalGrant[]>
  save(grant: ApprovalGrant): Promise<void>
}

interface ApprovalGrantFileSnapshot {
  readonly schema: 1
  readonly savedAt: number
  readonly grants: readonly ApprovalGrant[]
}

function isApprovalGrant(value: unknown): value is ApprovalGrant {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const grant = value as Partial<ApprovalGrant>
  return typeof grant.grantId === 'string'
    && grant.grantId.trim() !== ''
    && typeof grant.teamGroupId === 'string'
    && grant.teamGroupId.trim() !== ''
    && typeof grant.granteeAgentId === 'string'
    && grant.granteeAgentId.trim() !== ''
    && typeof grant.expiresAt === 'number'
    && typeof grant.createdBy === 'string'
    && typeof grant.scope === 'object'
    && grant.scope !== null
    && Array.isArray(grant.scope.toolKinds)
}

export class InMemoryApprovalGrantStore implements ApprovalGrantRepository {
  private readonly grants = new Map<string, ApprovalGrant>()

  async get(grantId: string): Promise<ApprovalGrant | undefined> {
    return this.grants.get(grantId)
  }

  async listAll(): Promise<readonly ApprovalGrant[]> {
    return [...this.grants.values()]
      .sort((left, right) => left.grantId.localeCompare(right.grantId))
  }

  async save(grant: ApprovalGrant): Promise<void> {
    this.grants.set(grant.grantId, grant)
  }
}

/** Atomic owner-only JSON store following the same safety rules as other local stores. */
export class FileApprovalGrantStore implements ApprovalGrantRepository {
  readonly filePath: string
  private readonly now: () => number
  private loaded: Map<string, ApprovalGrant> | undefined

  constructor(filePath: string, options: { readonly now?: () => number } = {}) {
    if (filePath.trim() === '') throw new Error('approval grant store path must not be empty')
    this.filePath = filePath
    this.now = options.now ?? Date.now
  }

  private load(): Map<string, ApprovalGrant> {
    if (this.loaded !== undefined) return this.loaded
    const grants = new Map<string, ApprovalGrant>()
    try {
      const info = lstatSync(this.filePath)
      if (info.isSymbolicLink()) throw new Error(`approval grant store must not be a symlink: ${this.filePath}`)
      if (!info.isFile()) throw new Error(`approval grant store is not a regular file: ${this.filePath}`)
      chmodSync(this.filePath, 0o600)
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<ApprovalGrantFileSnapshot>
      if (parsed.schema !== 1 || !Array.isArray(parsed.grants)) {
        throw new Error(`invalid approval grant store: ${this.filePath}`)
      }
      for (const grant of parsed.grants) {
        if (!isApprovalGrant(grant)) throw new Error(`invalid approval grant record: ${this.filePath}`)
        grants.set(grant.grantId, grant)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    this.loaded = grants
    return grants
  }

  private flush(): void {
    const grants = this.load()
    const directory = dirname(this.filePath)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    chmodSync(directory, 0o700)
    try {
      if (lstatSync(this.filePath).isSymbolicLink()) {
        throw new Error(`approval grant store must not be a symlink: ${this.filePath}`)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const temporary = `${this.filePath}.${String(process.pid)}.${randomUUID()}.tmp`
    const snapshot: ApprovalGrantFileSnapshot = {
      schema: 1,
      savedAt: this.now(),
      grants: [...grants.values()],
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

  async get(grantId: string): Promise<ApprovalGrant | undefined> {
    return this.load().get(grantId)
  }

  async listAll(): Promise<readonly ApprovalGrant[]> {
    return [...this.load().values()].sort((left, right) => left.grantId.localeCompare(right.grantId))
  }

  async save(grant: ApprovalGrant): Promise<void> {
    this.load().set(grant.grantId, grant)
    this.flush()
  }
}
