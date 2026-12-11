/** Atomic file-backed TaskProposal repository for local control-plane storage. */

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
import type { TaskProposal, TaskProposalRepository } from '@she/core'

interface ProposalFileSnapshot {
  readonly schema: 1
  readonly savedAt: number
  readonly proposals: readonly TaskProposal[]
}

function isTaskProposal(value: unknown): value is TaskProposal {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proposal = value as Partial<TaskProposal>
  return typeof proposal.proposalId === 'string'
    && proposal.proposalId.trim() !== ''
    && typeof proposal.topicId === 'string'
    && proposal.topicId.trim() !== ''
    && typeof proposal.planVersion === 'number'
    && Number.isSafeInteger(proposal.planVersion)
    && proposal.planVersion >= 1
    && typeof proposal.planDigest === 'string'
    && proposal.planDigest.trim() !== ''
    && typeof proposal.status === 'string'
    && typeof proposal.createdAt === 'number'
    && typeof proposal.updatedAt === 'number'
}

/**
 * Transitional store before a SQLite repository exists. It follows the same
 * local-file safety rules as FileApprovalStore: owner-only permissions, atomic
 * rename and symlink rejection.
 */
export class FileTaskProposalRepository implements TaskProposalRepository {
  readonly filePath: string
  private readonly now: () => number
  private loaded: Map<string, TaskProposal> | undefined

  constructor(filePath: string, options: { readonly now?: () => number } = {}) {
    if (filePath.trim() === '') throw new Error('proposal store path must not be empty')
    this.filePath = filePath
    this.now = options.now ?? Date.now
  }

  private load(): Map<string, TaskProposal> {
    if (this.loaded !== undefined) return this.loaded
    const proposals = new Map<string, TaskProposal>()
    try {
      const info = lstatSync(this.filePath)
      if (info.isSymbolicLink()) throw new Error(`proposal store must not be a symlink: ${this.filePath}`)
      if (!info.isFile()) throw new Error(`proposal store is not a regular file: ${this.filePath}`)
      chmodSync(this.filePath, 0o600)
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<ProposalFileSnapshot>
      if (parsed.schema !== 1 || !Array.isArray(parsed.proposals)) {
        throw new Error(`invalid proposal store: ${this.filePath}`)
      }
      for (const proposal of parsed.proposals) {
        if (!isTaskProposal(proposal)) throw new Error(`invalid proposal record in store: ${this.filePath}`)
        proposals.set(proposal.proposalId, proposal)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    this.loaded = proposals
    return proposals
  }

  private flush(): void {
    const proposals = this.load()
    const directory = dirname(this.filePath)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    chmodSync(directory, 0o700)
    try {
      if (lstatSync(this.filePath).isSymbolicLink()) {
        throw new Error(`proposal store must not be a symlink: ${this.filePath}`)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const temporary = `${this.filePath}.${String(process.pid)}.${randomUUID()}.tmp`
    const snapshot: ProposalFileSnapshot = {
      schema: 1,
      savedAt: this.now(),
      proposals: [...proposals.values()],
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

  async get(proposalId: string): Promise<TaskProposal | undefined> {
    return this.load().get(proposalId)
  }

  async listByTopic(topicId: string): Promise<readonly TaskProposal[]> {
    return [...this.load().values()]
      .filter(proposal => proposal.topicId === topicId)
      .sort((left, right) => left.createdAt - right.createdAt || left.proposalId.localeCompare(right.proposalId))
  }

  async listAll(): Promise<readonly TaskProposal[]> {
    return [...this.load().values()]
      .sort((left, right) => left.createdAt - right.createdAt || left.proposalId.localeCompare(right.proposalId))
  }

  async save(proposal: TaskProposal): Promise<void> {
    this.load().set(proposal.proposalId, proposal)
    this.flush()
  }
}
