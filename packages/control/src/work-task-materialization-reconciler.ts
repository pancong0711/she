/** Bounded background recovery for approved proposals with incomplete WorkTask materialization. */

import type { Clock, TaskProposal, TaskProposalRepository } from '@she/core'
import type { TaskProposalApprovalService } from './task-proposal-approval-service.js'

export interface WorkTaskMaterializationReconcilerOptions {
  readonly proposals: Pick<TaskProposalRepository, 'listAll'>
  readonly approvals: Pick<TaskProposalApprovalService, 'retryMaterialization'>
  readonly clock: Clock
  /** Stop automatic retries after this many total attempts. */
  readonly maxAttempts?: number
  /** Delay after a failed attempt before the next automatic retry. */
  readonly retryDelayMs?: number
  /** A pending state older than this is assumed abandoned after a crash. */
  readonly pendingStaleMs?: number
}

export interface WorkTaskMaterializationReconcileError {
  readonly proposalId: string
  readonly message: string
}

export interface WorkTaskMaterializationReconcileResult {
  readonly scanned: number
  readonly attempted: number
  readonly succeeded: number
  readonly failed: number
  readonly deferred: number
  readonly exhausted: number
  readonly errors: readonly WorkTaskMaterializationReconcileError[]
}

const EMPTY_RESULT: WorkTaskMaterializationReconcileResult = {
  scanned: 0,
  attempted: 0,
  succeeded: 0,
  failed: 0,
  deferred: 0,
  exhausted: 0,
  errors: [],
}

function positiveInteger(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 1) throw new Error(`${field} must be a positive integer`)
  return value
}

function nonNegativeInteger(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 0) throw new Error(`${field} must be a non-negative integer`)
  return value
}

function isReconcilable(proposal: TaskProposal): boolean {
  const state = proposal.workTaskMaterialization
  if (proposal.status !== 'approved' || state === undefined) return false
  return state.status === 'pending' || state.status === 'failed'
}

/**
 * Scans durable proposal materialization intents and retries those that are due.
 * This is a compensation worker, not a second source of truth: all decisions and
 * state transitions still go through TaskProposalApprovalService.
 */
export class WorkTaskMaterializationReconciler {
  private readonly maxAttempts: number
  private readonly retryDelayMs: number
  private readonly pendingStaleMs: number
  private running = false

  constructor(private readonly options: WorkTaskMaterializationReconcilerOptions) {
    this.maxAttempts = positiveInteger(options.maxAttempts ?? 5, 'maxAttempts')
    this.retryDelayMs = nonNegativeInteger(options.retryDelayMs ?? 5_000, 'retryDelayMs')
    this.pendingStaleMs = nonNegativeInteger(options.pendingStaleMs ?? 60_000, 'pendingStaleMs')
  }

  async runOnce(): Promise<WorkTaskMaterializationReconcileResult> {
    if (this.running) return EMPTY_RESULT
    this.running = true
    try {
      const now = this.options.clock.now()
      const proposals = await this.options.proposals.listAll()
      let attempted = 0
      let succeeded = 0
      let failed = 0
      let deferred = 0
      let exhausted = 0
      const errors: WorkTaskMaterializationReconcileError[] = []

      for (const proposal of proposals) {
        if (!isReconcilable(proposal)) continue
        const state = proposal.workTaskMaterialization
        if (state === undefined) continue
        if (state.attempts >= this.maxAttempts) {
          exhausted += 1
          continue
        }
        const delay = state.status === 'pending' ? this.pendingStaleMs : this.retryDelayMs
        if (now - state.updatedAt < delay) {
          deferred += 1
          continue
        }
        attempted += 1
        try {
          const result = await this.options.approvals.retryMaterialization(proposal.proposalId)
          if (result.proposal.workTaskMaterialization?.status === 'succeeded') {
            succeeded += 1
          } else {
            failed += 1
            errors.push({
              proposalId: proposal.proposalId,
              message: `materialization ended in ${result.proposal.workTaskMaterialization?.status ?? 'unknown'} state`,
            })
          }
        } catch (cause) {
          failed += 1
          errors.push({
            proposalId: proposal.proposalId,
            message: (cause instanceof Error ? cause.message : String(cause)).slice(0, 1_000),
          })
        }
      }

      return {
        scanned: proposals.length,
        attempted,
        succeeded,
        failed,
        deferred,
        exhausted,
        errors,
      }
    } finally {
      this.running = false
    }
  }
}
