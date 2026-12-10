/** Package-level approval management facade for control-plane integration. */

import { ApprovalError } from './errors.js'
import type { ApprovalKernel, ApprovalListFilter, CancelApprovalInput, ResolveApprovalInput } from './kernel.js'
import type { ApprovalKind, ApprovalPrincipal, ApprovalRecord, ApprovalRequest } from './types.js'

export interface ApprovalServiceOptions {
  readonly kernel: ApprovalKernel
}

export class ApprovalService {
  private readonly kernel: ApprovalKernel

  constructor(options: ApprovalServiceOptions) {
    this.kernel = options.kernel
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
    return await this.kernel.resolve(approvalId, input)
  }

  async cancel(approvalId: string, input: CancelApprovalInput): Promise<ApprovalRecord> {
    return await this.kernel.cancel(approvalId, input)
  }

  /** Cancel every pending approval attached to a Task, e.g. on task cancellation/session close. */
  async cancelForTask(taskId: string, by: ApprovalPrincipal, reason?: string): Promise<readonly ApprovalRecord[]> {
    if (taskId.trim() === '') throw new ApprovalError('invalid_request', 'taskId must not be empty')
    const pending = await this.kernel.list({ status: 'pending', taskId })
    const cancelled: ApprovalRecord[] = []
    for (const record of pending) {
      cancelled.push(await this.kernel.cancel(record.request.approvalId, {
        by,
        ...(reason === undefined ? {} : { reason }),
      }))
    }
    return cancelled
  }

  async expireDue(now?: number): Promise<readonly ApprovalRecord[]> {
    return now === undefined ? await this.kernel.expireDue() : await this.kernel.expireDue(now)
  }

  async markReplyFailed(approvalId: string, detail: string): Promise<ApprovalRecord> {
    return await this.kernel.markReplyFailed(approvalId, { detail })
  }
}
