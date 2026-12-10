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
}

export class InMemoryApprovalStore implements ApprovalStore {
  private readonly records = new Map<string, ApprovalRecord>()

  async get(approvalId: string): Promise<ApprovalRecord | undefined> {
    return this.records.get(approvalId)
  }

  async save(record: ApprovalRecord): Promise<void> {
    this.records.set(record.request.approvalId, record)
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

  async create(request: ApprovalRequest): Promise<ApprovalRecord> {
    if (request.approvalId.trim() === '') throw new ApprovalError('invalid_request', 'approvalId must not be empty')
    if (request.subject.id.trim() === '') throw new ApprovalError('invalid_request', 'subject.id must not be empty')
    if (request.subject.version.trim() === '') throw new ApprovalError('invalid_request', 'subject.version must not be empty')
    if (request.options.length === 0) throw new ApprovalError('invalid_request', 'approval request requires at least one option')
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
    await this.save(stored)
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
    const record = await this.store.get(approvalId)
    if (record === undefined) throw new ApprovalError('not_found', `approval not found: ${approvalId}`)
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
    if (input.expectedSubjectVersion !== undefined && record.request.subject.version !== input.expectedSubjectVersion) {
      throw new ApprovalError('conflict', `approval subject version changed: ${approvalId}`)
    }
    if (input.expectedSubjectDigest !== undefined && record.request.subject.digest !== input.expectedSubjectDigest) {
      throw new ApprovalError('conflict', `approval subject digest changed: ${approvalId}`)
    }
    const now = this.clock()
    if (record.request.expiresAt !== undefined && record.request.expiresAt <= now) {
      const expired: ApprovalRecord = { ...record, status: 'expired', updatedAt: now }
      await this.save(expired)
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
    await this.save(resolved)
    await this.emit({ type: 'approval.resolved', approvalId, resolution, at: now })
    return resolved
  }

  async cancel(approvalId: string, input: CancelApprovalInput): Promise<ApprovalRecord> {
    const record = await this.store.get(approvalId)
    if (record === undefined) throw new ApprovalError('not_found', `approval not found: ${approvalId}`)
    if (record.status === 'cancelled') return record
    if (isTerminal(record.status)) throw new ApprovalError('conflict', `approval is ${record.status}: ${approvalId}`)
    const now = this.clock()
    const cancelled: ApprovalRecord = { ...record, status: 'cancelled', updatedAt: now }
    await this.save(cancelled)
    await this.emit({
      type: 'approval.cancelled',
      approvalId,
      by: input.by,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      at: now,
    })
    return cancelled
  }

  async expireDue(now = this.clock()): Promise<readonly ApprovalRecord[]> {
    const expired: ApprovalRecord[] = []
    for (const record of await this.store.list()) {
      if (record.status !== 'pending') continue
      if (record.request.expiresAt === undefined || record.request.expiresAt > now) continue
      const next: ApprovalRecord = { ...record, status: 'expired', updatedAt: now }
      await this.save(next)
      await this.emit({ type: 'approval.expired', approvalId: next.request.approvalId, at: now })
      expired.push(next)
    }
    return expired
  }

  async markReplyFailed(approvalId: string, input: MarkReplyFailedInput): Promise<ApprovalRecord> {
    const record = await this.store.get(approvalId)
    if (record === undefined) throw new ApprovalError('not_found', `approval not found: ${approvalId}`)
    if (record.status !== 'approved' && record.status !== 'denied') {
      throw new ApprovalError('conflict', `approval is not resolved: ${approvalId}`)
    }
    const now = this.clock()
    const failed: ApprovalRecord = { ...record, status: 'reply_failed', updatedAt: now }
    await this.save(failed)
    await this.emit({ type: 'approval.reply_failed', approvalId, detail: input.detail, at: now })
    return failed
  }
}
