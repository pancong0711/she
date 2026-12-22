/** Package-level approval management facade for control-plane integration. */

import { ApprovalError } from './errors.js'
import type { ApprovalKernel, ApprovalListFilter, CancelApprovalInput, ResolveApprovalInput } from './kernel.js'
import type { ApprovalKind, ApprovalPrincipal, ApprovalRecord, ApprovalRequest } from './types.js'

export type ApprovalSettlementOutcome = 'resolved' | 'cancelled' | 'expired'

export interface ApprovalServiceOptions {
  readonly kernel: ApprovalKernel
  /**
   * Host observer for the control path. Runs after the durable approval state
   * transition and before any runtime reply, so waiting tasks can be woken
   * without entering an ordinary mailbox/task queue.
   */
  readonly onSettled?: (record: ApprovalRecord, outcome: ApprovalSettlementOutcome) => Promise<void> | void
}

export type ApprovalReplyHandler = (record: ApprovalRecord) => Promise<void>

export interface ApprovalReplyResult {
  readonly record: ApprovalRecord
  readonly replied: boolean
  readonly error?: string
}

export class ApprovalService {
  private readonly kernel: ApprovalKernel
  private readonly onSettled: ApprovalServiceOptions['onSettled']

  constructor(options: ApprovalServiceOptions) {
    this.kernel = options.kernel
    this.onSettled = options.onSettled
  }

  private async notifySettled(record: ApprovalRecord, outcome: ApprovalSettlementOutcome): Promise<void> {
    await this.onSettled?.(record, outcome)
  }

  async create(request: ApprovalRequest): Promise<ApprovalRecord> {
    return await this.kernel.create(request)
  }

  async get(approvalId: string): Promise<ApprovalRecord | undefined> {
    return await this.kernel.get(approvalId)
  }

  async list(filter: ApprovalListFilter = {}): Promise<readonly ApprovalRecord[]> {
    return await this.kernel.list(filter)
  }

  async listPending(kind?: ApprovalKind): Promise<readonly ApprovalRecord[]> {
    return await this.kernel.listPending(kind)
  }

  async resolve(approvalId: string, input: ResolveApprovalInput): Promise<ApprovalRecord> {
    const record = await this.kernel.resolve(approvalId, input)
    await this.notifySettled(record, 'resolved')
    return record
  }

  async cancel(approvalId: string, input: CancelApprovalInput): Promise<ApprovalRecord> {
    const record = await this.kernel.cancel(approvalId, input)
    await this.notifySettled(record, 'cancelled')
    return record
  }

  /**
   * Resolve an approval and then deliver the selected option to the agent
   * runtime. A reply failure is recorded as `reply_failed` instead of being
   * reported as a successful resolution.
   */
  async resolveWithReply(
    approvalId: string,
    input: ResolveApprovalInput,
    reply: ApprovalReplyHandler,
  ): Promise<ApprovalReplyResult> {
    const resolved = await this.kernel.resolve(approvalId, input)
    await this.notifySettled(resolved, 'resolved')
    return await this.deliver(approvalId, resolved, reply)
  }

  /**
   * Reject a pending approval through its reject/cancel option and deliver the
   * decision to the runtime. If no reject/cancel option exists, cancel the
   * approval without pretending it was delivered.
   */
  async rejectWithReply(
    approvalId: string,
    input: CancelApprovalInput,
    reply: ApprovalReplyHandler,
  ): Promise<ApprovalReplyResult> {
    const record = await this.kernel.get(approvalId)
    if (record === undefined) throw new ApprovalError('not_found', `approval not found: ${approvalId}`)
    if (record.status !== 'pending') throw new ApprovalError('conflict', `approval is ${record.status}: ${approvalId}`)
    const option = record.request.options.find(item => item.effect === 'reject')
      ?? record.request.options.find(item => item.effect === 'cancel')
    if (option === undefined) {
      const cancelled = await this.kernel.cancel(approvalId, input)
      await this.notifySettled(cancelled, 'cancelled')
      return { record: cancelled, replied: false, error: 'no reject or cancel option available' }
    }
    const resolved = await this.kernel.resolve(approvalId, {
      decision: 'reject',
      optionId: option.optionId,
      resolvedBy: input.by,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
    })
    await this.notifySettled(resolved, 'resolved')
    return await this.deliver(approvalId, resolved, reply)
  }

  private async deliver(
    approvalId: string,
    record: ApprovalRecord,
    reply: ApprovalReplyHandler,
  ): Promise<ApprovalReplyResult> {
    try {
      await reply(record)
      return { record, replied: true }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      const failed = await this.kernel.markReplyFailed(approvalId, { detail })
      return { record: failed, replied: false, error: detail }
    }
  }

  /** Cancel every pending approval attached to a Task, e.g. on task cancellation/session close. */
  async cancelForTask(taskId: string, by: ApprovalPrincipal, reason?: string): Promise<readonly ApprovalRecord[]> {
    if (taskId.trim() === '') throw new ApprovalError('invalid_request', 'taskId must not be empty')
    const pending = await this.kernel.list({ status: 'pending', taskId })
    const cancelled: ApprovalRecord[] = []
    for (const record of pending) {
      const settled = await this.kernel.cancel(record.request.approvalId, {
        by,
        ...(reason === undefined ? {} : { reason }),
      })
      await this.notifySettled(settled, 'cancelled')
      cancelled.push(settled)
    }
    return cancelled
  }

  async expireDue(now?: number): Promise<readonly ApprovalRecord[]> {
    const expired = now === undefined ? await this.kernel.expireDue() : await this.kernel.expireDue(now)
    for (const record of expired) await this.notifySettled(record, 'expired')
    return expired
  }

  async markReplyFailed(approvalId: string, detail: string): Promise<ApprovalRecord> {
    return await this.kernel.markReplyFailed(approvalId, { detail })
  }
}
