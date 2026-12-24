/** Cumulative host-side runtime recovery and cancellation counters. */

import type { RuntimeMetricsView } from '@she/protocol'

export interface RuntimeLockSnapshot {
  readonly activeSessionLocks: number
  readonly activeAgentSlots: number
}

export interface CancellationSettlement {
  readonly alreadyTerminal: boolean
  readonly affectedTaskIds: readonly string[]
}

export class RuntimeMetrics {
  private readonly now: () => number
  private cancellationRequests = 0
  private cancellationPersisted = 0
  private cancellationIdempotent = 0
  private cancellationFailed = 0
  private cancellationGraceExpired = 0
  private forcedTurnReleases = 0
  private waitTimeouts = 0
  private orphanLeaseRecoveries = 0
  private expiredLeaseRecoveries = 0
  private runtimeRestarts = 0
  private runtimeRestartRecoveries = 0
  private readonly recoveringSessions = new Set<string>()

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  recordCancellationRequest(): void {
    this.cancellationRequests += 1
  }

  recordCancellationSettled(outcome: CancellationSettlement): void {
    const affected = outcome.affectedTaskIds.filter(id => id.trim() !== '').length
    if (affected > 0) {
      this.cancellationPersisted += affected
      return
    }
    this.cancellationIdempotent += 1
  }

  recordCancellationFailure(): void {
    this.cancellationFailed += 1
  }

  recordCancellationGraceExpired(): void {
    this.cancellationGraceExpired += 1
  }

  recordForcedTurnRelease(): void {
    this.forcedTurnReleases += 1
  }

  recordWaitTimeout(): void {
    this.waitTimeouts += 1
  }

  recordLeaseRecovery(kind: 'orphaned' | 'expired', count = 1): void {
    const safe = Math.max(0, Math.trunc(count))
    if (safe === 0) return
    if (kind === 'orphaned') this.orphanLeaseRecoveries += safe
    else this.expiredLeaseRecoveries += safe
  }

  /** One in-flight turn was fenced because the sidecar generation changed. */
  recordRuntimeRestart(sessionId?: string): void {
    this.runtimeRestarts += 1
    const key = sessionId?.trim()
    if (key !== undefined && key !== '') this.recoveringSessions.add(key)
  }

  /** A later turn on the same session completed, proving host state recovered. */
  recordTurnCompleted(sessionId?: string): void {
    const key = sessionId?.trim()
    if (key === undefined || key === '') return
    if (!this.recoveringSessions.delete(key)) return
    this.runtimeRestartRecoveries += 1
  }

  snapshot(locks: RuntimeLockSnapshot): RuntimeMetricsView {
    const totalRequests = this.cancellationRequests
    const successRate = totalRequests === 0
      ? null
      : Math.max(0, totalRequests - this.cancellationFailed) / totalRequests
    return {
      schema: 1,
      generatedAt: this.now(),
      activeSessionLocks: Math.max(0, Math.trunc(locks.activeSessionLocks)),
      activeAgentSlots: Math.max(0, Math.trunc(locks.activeAgentSlots)),
      cancellationRequests: totalRequests,
      cancellationPersisted: this.cancellationPersisted,
      cancellationIdempotent: this.cancellationIdempotent,
      cancellationFailed: this.cancellationFailed,
      cancellationSuccessRate: successRate,
      cancellationGraceExpired: this.cancellationGraceExpired,
      forcedTurnReleases: this.forcedTurnReleases,
      waitTimeouts: this.waitTimeouts,
      orphanLeaseRecoveries: this.orphanLeaseRecoveries,
      expiredLeaseRecoveries: this.expiredLeaseRecoveries,
      runtimeRestarts: this.runtimeRestarts,
      runtimeRestartRecoveries: this.runtimeRestartRecoveries,
      recoveringSessions: this.recoveringSessions.size,
    }
  }
}
