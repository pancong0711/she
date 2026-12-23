/** Atomic file-backed WorkTask and ProposalTaskLink store for local installs. */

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
import type {
  ProposalTaskLink,
  ProposalTaskLinkRepository,
  WorkTask,
  WorkTaskRepository,
} from '@she/core'

interface WorkTaskFileSnapshot {
  readonly schema: 1
  readonly savedAt: number
  readonly workTasks: readonly WorkTask[]
  readonly proposalTaskLinks: readonly ProposalTaskLink[]
}

function isWorkTask(value: unknown): value is WorkTask {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const task = value as Partial<WorkTask>
  return typeof task.taskId === 'string'
    && task.taskId.trim() !== ''
    && (task.topicId === undefined || (typeof task.topicId === 'string' && task.topicId.trim() !== ''))
    && typeof task.approvedPlanVersion === 'number'
    && typeof task.createdAt === 'number'
    && typeof task.updatedAt === 'number'
}

function isProposalTaskLink(value: unknown): value is ProposalTaskLink {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const link = value as Partial<ProposalTaskLink>
  return typeof link.proposalId === 'string'
    && link.proposalId.trim() !== ''
    && typeof link.taskId === 'string'
    && link.taskId.trim() !== ''
    && typeof link.role === 'string'
    && typeof link.createdAt === 'number'
}

/**
 * Implements both WorkTaskRepository and ProposalTaskLinkRepository so a single
 * atomic file keeps task commitments and their proposal links consistent.
 */
export class FileWorkTaskStore implements WorkTaskRepository, ProposalTaskLinkRepository {
  readonly filePath: string
  private readonly now: () => number
  private loaded: { readonly tasks: Map<string, WorkTask>; readonly links: Map<string, ProposalTaskLink> } | undefined

  constructor(filePath: string, options: { readonly now?: () => number } = {}) {
    if (filePath.trim() === '') throw new Error('work task store path must not be empty')
    this.filePath = filePath
    this.now = options.now ?? Date.now
  }

  private linkKey(link: ProposalTaskLink): string {
    return `${link.proposalId}\u0000${link.taskId}\u0000${link.role}`
  }

  private load(): { readonly tasks: Map<string, WorkTask>; readonly links: Map<string, ProposalTaskLink> } {
    if (this.loaded !== undefined) return this.loaded
    const tasks = new Map<string, WorkTask>()
    const links = new Map<string, ProposalTaskLink>()
    try {
      const info = lstatSync(this.filePath)
      if (info.isSymbolicLink()) throw new Error(`work task store must not be a symlink: ${this.filePath}`)
      if (!info.isFile()) throw new Error(`work task store is not a regular file: ${this.filePath}`)
      chmodSync(this.filePath, 0o600)
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<WorkTaskFileSnapshot>
      if (parsed.schema !== 1 || !Array.isArray(parsed.workTasks) || !Array.isArray(parsed.proposalTaskLinks)) {
        throw new Error(`invalid work task store: ${this.filePath}`)
      }
      for (const task of parsed.workTasks) {
        if (!isWorkTask(task)) throw new Error(`invalid work task record: ${this.filePath}`)
        tasks.set(task.taskId, task)
      }
      for (const link of parsed.proposalTaskLinks) {
        if (!isProposalTaskLink(link)) throw new Error(`invalid proposal task link: ${this.filePath}`)
        links.set(this.linkKey(link), link)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    this.loaded = { tasks, links }
    return this.loaded
  }

  private flush(): void {
    const snapshot = this.load()
    const directory = dirname(this.filePath)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    chmodSync(directory, 0o700)
    try {
      if (lstatSync(this.filePath).isSymbolicLink()) throw new Error(`work task store must not be a symlink: ${this.filePath}`)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const temporary = `${this.filePath}.${String(process.pid)}.${randomUUID()}.tmp`
    const output: WorkTaskFileSnapshot = {
      schema: 1,
      savedAt: this.now(),
      workTasks: [...snapshot.tasks.values()],
      proposalTaskLinks: [...snapshot.links.values()],
    }
    try {
      writeFileSync(temporary, `${JSON.stringify(output, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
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

  async get(taskId: string): Promise<WorkTask | undefined> {
    return this.load().tasks.get(taskId)
  }

  async listByTopic(topicId: string): Promise<readonly WorkTask[]> {
    return [...this.load().tasks.values()]
      .filter(task => task.topicId === topicId)
      .sort((left, right) => right.updatedAt - left.updatedAt || left.taskId.localeCompare(right.taskId))
  }

  /** Legacy-store import helper; not part of the runtime WorkTaskRepository port. */
  async listAll(): Promise<readonly WorkTask[]> {
    return [...this.load().tasks.values()]
      .sort((left, right) => left.createdAt - right.createdAt || left.taskId.localeCompare(right.taskId))
  }

  async save(task: WorkTask): Promise<void> {
    this.load().tasks.set(task.taskId, task)
    this.flush()
  }

  async listByProposal(proposalId: string): Promise<readonly ProposalTaskLink[]> {
    return [...this.load().links.values()].filter(link => link.proposalId === proposalId)
  }

  async listByTask(taskId: string): Promise<readonly ProposalTaskLink[]> {
    return [...this.load().links.values()].filter(link => link.taskId === taskId)
  }

  async saveLink(link: ProposalTaskLink): Promise<void> {
    this.load().links.set(this.linkKey(link), link)
    this.flush()
  }
}
