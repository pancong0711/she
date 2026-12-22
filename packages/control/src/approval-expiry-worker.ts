/** Periodically expires pending approvals and reopens their task proposals. */

import type { ApprovalRecord, ApprovalService } from '@she/approval'
import type { Clock, TaskProposal, TaskProposalRepository } from '@she/core'
import type { TaskExecutionApprovalPayload } from './task-execution-approval.js'

export interface ApprovalExpiryWorkerOptions {
  readonly approvals: Pick<ApprovalService, 'expireDue'>
  readonly proposals: TaskProposalRepository
  readonly clock: Clock
  readonly pollIntervalMs: number
  readonly onResult?: (result: ApprovalExpiryRunResult) => void
  /**
   * Optional side effect for each expired approval, e.g. replying reject/cancel
   * to the owning agent runtime so a permission prompt is released.
   */
  readonly onExpired?: (record: ApprovalRecord) => Promise<void> | void
}

export interface ApprovalExpiryRunResult {
  readonly expired: readonly ApprovalRecord[]
  readonly proposalsReopened: number
  readonly repliesFailed: number
}

function proposalIdOf(record: ApprovalRecord): string | undefined {
  if (record.request.kind !== 'task_execution') return undefined
  const payload = record.request.payload as Partial<TaskExecutionApprovalPayload>
  const proposalId = payload.proposalId?.trim()
  return proposalId === undefined || proposalId === '' ? undefined : proposalId
}

/**
 * Expiry is owned by the shared Approval Kernel. This worker adds the task-line
 * compensation: a task_execution approval that expires while its proposal is
 * still proposed returns the proposal to draft and clears the stale pointer.
 */
export class ApprovalExpiryWorker {
  private timer: ReturnType<typeof setInterval> | undefined
  private lastRunAt: number | undefined
  private expiredTotal = 0
  private proposalsReopenedTotal = 0
  private repliesFailedTotal = 0
  private lastError: string | undefined

  constructor(private readonly options: ApprovalExpiryWorkerOptions) {
    if (!Number.isInteger(options.pollIntervalMs) || options.pollIntervalMs < 10) {
      throw new Error('approval expiry pollIntervalMs must be at least 10ms')
    }
  }

  start(): void {
    if (this.timer !== undefined) return
    this.timer = setInterval(() => {
      void this.runOnce().catch(() => undefined)
    }, this.options.pollIntervalMs)
    this.timer.unref()
  }

  stop(): void {
    if (this.timer === undefined) return
    clearInterval(this.timer)
    this.timer = undefined
  }

  status(): {
    readonly running: boolean
    readonly lastRunAt?: number
    readonly expiredTotal: number
    readonly proposalsReopenedTotal: number
    readonly repliesFailedTotal: number
    readonly lastError?: string
  } {
    return {
      running: this.timer !== undefined,
      ...(this.lastRunAt === undefined ? {} : { lastRunAt: this.lastRunAt }),
      expiredTotal: this.expiredTotal,
      proposalsReopenedTotal: this.proposalsReopenedTotal,
      repliesFailedTotal: this.repliesFailedTotal,
      ...(this.lastError === undefined ? {} : { lastError: this.lastError }),
    }
  }

  async runOnce(): Promise<ApprovalExpiryRunResult> {
    try {
      const expired = await this.options.approvals.expireDue(this.options.clock.now())
      let proposalsReopened = 0
      let repliesFailed = 0
      for (const record of expired) {
        if (this.options.onExpired !== undefined) {
          try {
            await this.options.onExpired(record)
          } catch (error) {
            repliesFailed += 1
            this.lastError = error instanceof Error ? error.message : String(error)
          }
        }
        const proposalId = proposalIdOf(record)
        if (proposalId === undefined) continue
        const proposal = await this.options.proposals.get(proposalId)
        if (proposal === undefined) continue
        // Only undo the proposal state that this exact approval still owns.
        if (proposal.status !== 'proposed' || proposal.approvalId !== record.request.approvalId) continue
        const { approvalId: _approvalId, workTaskMaterialization: _materialization, ...withoutPointers } = proposal
        const next: TaskProposal = {
          ...withoutPointers,
          status: 'draft',
          updatedAt: this.options.clock.now(),
        }
        await this.options.proposals.save(next)
        proposalsReopened += 1
      }
      this.lastRunAt = this.options.clock.now()
      this.expiredTotal += expired.length
      this.proposalsReopenedTotal += proposalsReopened
      this.repliesFailedTotal += repliesFailed
      if (repliesFailed === 0) this.lastError = undefined
      const result = { expired, proposalsReopened, repliesFailed }
      this.options.onResult?.(result)
      return result
    } catch (cause) {
      this.lastError = cause instanceof Error ? cause.message : String(cause)
      throw cause
    }
  }
}
