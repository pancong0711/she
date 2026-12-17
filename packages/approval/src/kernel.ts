/** Runtime-agnostic approval lifecycle kernel. */

import { ApprovalError } from './errors.js'
import type {
  ApprovalDecision,
  ApprovalEvent,
  ApprovalKind,
  ApprovalOption,
  ApprovalPrincipal,
  ApprovalRecord,
  ApprovalRequest,
  ApprovalResolution,
  ApprovalStatus,
} from './types.js'

export interface ApprovalStore {
  get(approvalId: string): Promise<ApprovalRecord | undefined>
  save(record: ApprovalRecord): Promise<void>
  list(): Promise<readonly ApprovalRecord[]>
  /**
   * Optional optimistic CAS used by durable stores. Returns false when the
   * stored record no longer matches `expected` (for example because another
   * process resolved or expired the same approval).
   */
  compareAndSave?(expected: ApprovalRecord, next: ApprovalRecord): Promise<boolean>
  /** Atomically insert only when the approvalId is absent. */
  createIfAbsent?(record: ApprovalRecord): Promise<boolean>
}

export class InMemoryApprovalStore implements ApprovalStore {
  private readonly records = new Map<string, ApprovalRecord>()

  async get(approvalId: string): Promise<ApprovalRecord | undefined> {
    return this.records.get(approvalId)
  }

  async save(record: ApprovalRecord): Promise<void> {
    this.records.set(record.request.approvalId, record)
  }

  async createIfAbsent(record: ApprovalRecord): Promise<boolean> {
    if (this.records.has(record.request.approvalId)) return false
    this.records.set(record.request.approvalId, record)
    return true
  }

  async compareAndSave(expected: ApprovalRecord, next: ApprovalRecord): Promise<boolean> {
    const current = this.records.get(expected.request.approvalId)
    if (current === undefined || JSON.stringify(current) !== JSON.stringify(expected)) return false
    this.records.set(next.request.approvalId, next)
    return true
  }

  async list(): Promise<readonly ApprovalRecord[]> {
    return [...this.records.values()]
  }
}

export interface ApprovalKernelOptions {
  readonly clock: () => number
  readonly store?: ApprovalStore
  readonly onEvent?: (event: ApprovalEvent) => void | Promise<void>
}

export interface ResolveApprovalInput {
  readonly decision: ApprovalDecision
  readonly resolvedBy: ApprovalPrincipal
  readonly optionId?: string
  readonly reason?: string
  /** Fail closed if the caller's current subject version has moved. */
  readonly expectedSubjectVersion?: string
  readonly expectedSubjectDigest?: string
}

export interface CancelApprovalInput {
  readonly by: ApprovalPrincipal
  readonly reason?: string
}

export interface MarkReplyFailedInput {
  readonly detail: string
}

export interface ApprovalListFilter {
  readonly kind?: ApprovalKind
  readonly status?: ApprovalStatus
  readonly taskId?: string
  readonly topicId?: string
  readonly teamGroupId?: string
}

function isTerminal(status: ApprovalStatus): boolean {
  return status !== 'pending'
}

function optionForDecision(
  options: readonly ApprovalOption[],
  decision: ApprovalDecision,
  optionId: string | undefined,
): ApprovalOption | undefined {
  if (optionId !== undefined) {
    const explicit = options.find(option => option.optionId === optionId)
    if (explicit === undefined) return undefined
    if (decision === 'approve' && explicit.effect !== 'approve') return undefined
    if (decision === 'reject' && explicit.effect !== 'reject' && explicit.effect !== 'cancel') return undefined
    return explicit
  }
  const preferred = decision === 'approve' ? 'approve' : 'reject'
  return options.find(option => option.effect === preferred)
    ?? (decision === 'reject' ? options.find(option => option.effect === 'cancel') : undefined)
}

export class ApprovalKernel {
  private readonly clock: () => number
  private readonly store: ApprovalStore
  private readonly onEvent: ((event: ApprovalEvent) => void | Promise<void>) | undefined
  private readonly locks = new Map<string, Promise<void>>()

  constructor(options: ApprovalKernelOptions) {
    this.clock = options.clock
    this.store = options.store ?? new InMemoryApprovalStore()
    this.onEvent = options.onEvent
  }

  private async emit(event: ApprovalEvent): Promise<void> {
    await this.onEvent?.(event)
  }

  private async save(record: ApprovalRecord): Promise<void> {
    await this.store.save(record)
  }

  /**
   * Serialize all state transitions for one approvalId inside this kernel
   * instance. Durable stores can additionally supply compareAndSave() for
   * cross-process CAS protection.
   */
  private async withApprovalLock<T>(approvalId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(approvalId) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>(resolve => { release = resolve })
    const tail = previous.then(() => current)
    this.locks.set(approvalId, tail)
    await previous
    try {
      return await fn()
    } finally {
      release()
      if (this.locks.get(approvalId) === tail) this.locks.delete(approvalId)
    }
  }

  private async saveTransition(expected: ApprovalRecord, next: ApprovalRecord): Promise<void> {
    if (this.store.compareAndSave !== undefined) {
      const saved = await this.store.compareAndSave(expected, next)
      if (!saved) throw new ApprovalError('conflict', `approval changed concurrently: ${next.request.approvalId}`)
      return
    }
    await this.save(next)
  }

  async create(request: ApprovalRequest): Promise<ApprovalRecord> {
    if (request.approvalId.trim() === '') throw new ApprovalError('invalid_request', 'approvalId must not be empty')
    if (request.subject.id.trim() === '') throw new ApprovalError('invalid_request', 'subject.id must not be empty')
    if (request.subject.version.trim() === '') throw new ApprovalError('invalid_request', 'subject.version must not be empty')
    if (request.options.length === 0) throw new ApprovalError('invalid_request', 'approval request requires at least one option')
    return await this.withApprovalLock(request.approvalId, async () => {
      const existing = await this.store.get(request.approvalId)
      if (existing !== undefined) throw new ApprovalError('conflict', `approval already exists: ${request.approvalId}`)
      const now = this.clock()
      if (request.expiresAt !== undefined && request.expiresAt <= now) {
        throw new ApprovalError('expired', `approval already expired: ${request.approvalId}`)
      }
      const stored: ApprovalRecord = {
        request,
        status: 'pending',
        updatedAt: now,
      }
      if (this.store.createIfAbsent !== undefined) {
        const created = await this.store.createIfAbsent(stored)
        if (!created) throw new ApprovalError('conflict', `approval already exists: ${request.approvalId}`)
      } else {
        await this.save(stored)
      }
      await this.emit({
        type: 'approval.requested',
        approvalId: request.approvalId,
        kind: request.kind,
        subject: request.subject,
        at: now,
      })
      if (request.policy !== undefined) {
        await this.emit({
          type: 'approval.evaluated',
          approvalId: request.approvalId,
          policy: request.policy,
          at: now,
        })
      }
      return stored
    })
  }

  async get(approvalId: string): Promise<ApprovalRecord | undefined> {
    return await this.store.get(approvalId)
  }

  async list(filter: ApprovalListFilter = {}): Promise<readonly ApprovalRecord[]> {
    return (await this.store.list()).filter(record => {
      if (filter.kind !== undefined && record.request.kind !== filter.kind) return false
      if (filter.status !== undefined && record.status !== filter.status) return false
      if (filter.taskId !== undefined && record.request.context?.taskId !== filter.taskId) return false
      if (filter.topicId !== undefined && record.request.context?.topicId !== filter.topicId) return false
      if (filter.teamGroupId !== undefined && record.request.context?.teamGroupId !== filter.teamGroupId) return false
      return true
    })
  }

  async listPending(kind?: ApprovalKind): Promise<readonly ApprovalRecord[]> {
    return await this.list({ status: 'pending', ...(kind === undefined ? {} : { kind }) })
  }

  async resolve(approvalId: string, input: ResolveApprovalInput): Promise<ApprovalRecord> {
    return await this.withApprovalLock(approvalId, async () => {
      const record = await this.store.get(approvalId)
      if (record === undefined) throw new ApprovalError('not_found', `approval not found: ${approvalId}`)
      if (input.expectedSubjectVersion !== undefined && record.request.subject.version !== input.expectedSubjectVersion) {
        throw new ApprovalError('conflict', `approval subject version changed: ${approvalId}`)
      }
      if (input.expectedSubjectDigest !== undefined && record.request.subject.digest !== input.expectedSubjectDigest) {
        throw new ApprovalError('conflict', `approval subject digest changed: ${approvalId}`)
      }
      if (record.status === 'approved' || record.status === 'denied') {
        const existing = record.resolution
        if (existing !== undefined
          && existing.decision === input.decision
          && (input.optionId === undefined || existing.optionId === input.optionId)) {
          return record
        }
        throw new ApprovalError('conflict', `approval already resolved: ${approvalId}`)
      }
      if (isTerminal(record.status)) throw new ApprovalError('conflict', `approval is ${record.status}: ${approvalId}`)
      const now = this.clock()
      if (record.request.expiresAt !== undefined && record.request.expiresAt <= now) {
        const expired: ApprovalRecord = { ...record, status: 'expired', updatedAt: now }
        await this.saveTransition(record, expired)
        await this.emit({ type: 'approval.expired', approvalId, at: now })
        throw new ApprovalError('expired', `approval expired: ${approvalId}`)
      }
      const option = optionForDecision(record.request.options, input.decision, input.optionId)
      if (option === undefined) {
        throw new ApprovalError('invalid_decision', `no ${input.decision} option for approval: ${approvalId}`)
      }
      const resolution: ApprovalResolution = {
        approvalId,
        decision: input.decision,
        optionId: option.optionId,
        resolvedBy: input.resolvedBy,
        resolvedAt: now,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
      }
      const resolved: ApprovalRecord = {
        ...record,
        status: input.decision === 'approve' ? 'approved' : 'denied',
        resolution,
        updatedAt: now,
      }
      await this.saveTransition(record, resolved)
      await this.emit({ type: 'approval.resolved', approvalId, resolution, at: now })
      return resolved
    })
  }

  async cancel(approvalId: string, input: CancelApprovalInput): Promise<ApprovalRecord> {
    return await this.withApprovalLock(approvalId, async () => {
      const record = await this.store.get(approvalId)
      if (record === undefined) throw new ApprovalError('not_found', `approval not found: ${approvalId}`)
      if (record.status === 'cancelled') return record
      if (isTerminal(record.status)) throw new ApprovalError('conflict', `approval is ${record.status}: ${approvalId}`)
      const now = this.clock()
      const cancelled: ApprovalRecord = { ...record, status: 'cancelled', updatedAt: now }
      await this.saveTransition(record, cancelled)
      await this.emit({
        type: 'approval.cancelled',
        approvalId,
        by: input.by,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
        at: now,
      })
      return cancelled
    })
  }

  async expireDue(now = this.clock()): Promise<readonly ApprovalRecord[]> {
    const expired: ApprovalRecord[] = []
    for (const record of await this.store.list()) {
      if (record.status !== 'pending') continue
      if (record.request.expiresAt === undefined || record.request.expiresAt > now) continue
      const approvalId = record.request.approvalId
      await this.withApprovalLock(approvalId, async () => {
        const current = await this.store.get(approvalId)
        if (current === undefined || current.status !== 'pending') return
        if (current.request.expiresAt === undefined || current.request.expiresAt > now) return
        const next: ApprovalRecord = { ...current, status: 'expired', updatedAt: now }
        try {
          await this.saveTransition(current, next)
        } catch (error) {
          // Another process resolved/expired it concurrently. Do not emit a
          // duplicate event; the winning transition already owns the audit.
          if (error instanceof ApprovalError && error.code === 'conflict') return
          throw error
        }
        await this.emit({ type: 'approval.expired', approvalId, at: now })
        expired.push(next)
      })
    }
    return expired
  }

  async markReplyFailed(approvalId: string, input: MarkReplyFailedInput): Promise<ApprovalRecord> {
    return await this.withApprovalLock(approvalId, async () => {
      const record = await this.store.get(approvalId)
      if (record === undefined) throw new ApprovalError('not_found', `approval not found: ${approvalId}`)
      if (record.status !== 'approved' && record.status !== 'denied') {
        throw new ApprovalError('conflict', `approval is not resolved: ${approvalId}`)
      }
      const now = this.clock()
      const failed: ApprovalRecord = { ...record, status: 'reply_failed', updatedAt: now }
      await this.saveTransition(record, failed)
      await this.emit({ type: 'approval.reply_failed', approvalId, detail: input.detail, at: now })
      return failed
    })
  }
}
