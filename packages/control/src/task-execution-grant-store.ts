/** Atomic local store for user-created TaskExecutionGrants. */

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
import type { TaskExecutionGrant, TaskExecutionGrantRepository } from '@she/core'

interface TaskExecutionGrantFileSnapshot {
  readonly schema: 1
  readonly savedAt: number
  readonly grants: readonly TaskExecutionGrant[]
}

function isGrant(value: unknown): value is TaskExecutionGrant {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const grant = value as Partial<TaskExecutionGrant>
  return typeof grant.grantId === 'string'
    && grant.grantId.trim() !== ''
    && typeof grant.granteeAgentId === 'string'
    && grant.granteeAgentId.trim() !== ''
    && typeof grant.topicId === 'string'
    && grant.topicId.trim() !== ''
    && (grant.allowedRisk === 'low' || grant.allowedRisk === 'medium')
    && typeof grant.expiresAt === 'number'
    && typeof grant.createdBy === 'string'
}

export class InMemoryTaskExecutionGrantStore implements TaskExecutionGrantRepository {
  private readonly grants = new Map<string, TaskExecutionGrant>()

  async get(grantId: string): Promise<TaskExecutionGrant | undefined> {
    return this.grants.get(grantId)
  }

  async listAll(): Promise<readonly TaskExecutionGrant[]> {
    return [...this.grants.values()].sort((left, right) => left.grantId.localeCompare(right.grantId))
  }

  async save(grant: TaskExecutionGrant): Promise<void> {
    this.grants.set(grant.grantId, grant)
  }

  async compareAndSave(expected: TaskExecutionGrant, next: TaskExecutionGrant): Promise<boolean> {
    const current = this.grants.get(expected.grantId)
    if (current === undefined || JSON.stringify(current) !== JSON.stringify(expected)) return false
    this.grants.set(next.grantId, next)
    return true
  }
}

export class FileTaskExecutionGrantStore implements TaskExecutionGrantRepository {
  readonly filePath: string
  private readonly now: () => number
  private loaded: Map<string, TaskExecutionGrant> | undefined

  constructor(filePath: string, options: { readonly now?: () => number } = {}) {
    if (filePath.trim() === '') throw new Error('task execution grant store path must not be empty')
    this.filePath = filePath
    this.now = options.now ?? Date.now
  }

  private load(): Map<string, TaskExecutionGrant> {
    if (this.loaded !== undefined) return this.loaded
    const grants = new Map<string, TaskExecutionGrant>()
    try {
      const info = lstatSync(this.filePath)
      if (info.isSymbolicLink()) throw new Error(`task execution grant store must not be a symlink: ${this.filePath}`)
      if (!info.isFile()) throw new Error(`task execution grant store is not a regular file: ${this.filePath}`)
      chmodSync(this.filePath, 0o600)
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<TaskExecutionGrantFileSnapshot>
      if (parsed.schema !== 1 || !Array.isArray(parsed.grants)) {
        throw new Error(`invalid task execution grant store: ${this.filePath}`)
      }
      for (const grant of parsed.grants) {
        if (!isGrant(grant)) throw new Error(`invalid task execution grant record: ${this.filePath}`)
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
        throw new Error(`task execution grant store must not be a symlink: ${this.filePath}`)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const temporary = `${this.filePath}.${String(process.pid)}.${randomUUID()}.tmp`
    const snapshot: TaskExecutionGrantFileSnapshot = {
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

  async get(grantId: string): Promise<TaskExecutionGrant | undefined> {
    return this.load().get(grantId)
  }

  async listAll(): Promise<readonly TaskExecutionGrant[]> {
    return [...this.load().values()].sort((left, right) => left.grantId.localeCompare(right.grantId))
  }

  async save(grant: TaskExecutionGrant): Promise<void> {
    this.load().set(grant.grantId, grant)
    this.flush()
  }

  async compareAndSave(expected: TaskExecutionGrant, next: TaskExecutionGrant): Promise<boolean> {
    const grants = this.load()
    const current = grants.get(expected.grantId)
    if (current === undefined || JSON.stringify(current) !== JSON.stringify(expected)) return false
    grants.set(next.grantId, next)
    this.flush()
    return true
  }
}
