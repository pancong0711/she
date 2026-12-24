import { describe, expect, it } from 'vitest'
import { RuntimeMetrics } from '../src/runtime-metrics.js'

describe('RuntimeMetrics', () => {
  it('aggregates cancellation, wait, recovery and lock counters', () => {
    const metrics = new RuntimeMetrics(() => 1_700_000_000_000)

    metrics.recordCancellationRequest()
    metrics.recordCancellationSettled({ alreadyTerminal: false, affectedTaskIds: ['task-1', 'task-2'] })
    metrics.recordCancellationRequest()
    metrics.recordCancellationSettled({ alreadyTerminal: true, affectedTaskIds: [] })
    metrics.recordCancellationRequest()
    metrics.recordCancellationFailure()
    metrics.recordCancellationGraceExpired()
    metrics.recordForcedTurnRelease()
    metrics.recordWaitTimeout()
    metrics.recordLeaseRecovery('orphaned', 2)
    metrics.recordLeaseRecovery('expired', 1)
    metrics.recordRuntimeRestart('session-1')
    metrics.recordTurnCompleted('session-1')

    expect(metrics.snapshot({ activeSessionLocks: 2, activeAgentSlots: 1 })).toEqual({
      schema: 1,
      generatedAt: 1_700_000_000_000,
      activeSessionLocks: 2,
      activeAgentSlots: 1,
      cancellationRequests: 3,
      cancellationPersisted: 2,
      cancellationIdempotent: 1,
      cancellationFailed: 1,
      cancellationSuccessRate: 2 / 3,
      cancellationGraceExpired: 1,
      forcedTurnReleases: 1,
      waitTimeouts: 1,
      orphanLeaseRecoveries: 2,
      expiredLeaseRecoveries: 1,
      runtimeRestarts: 1,
      runtimeRestartRecoveries: 1,
      recoveringSessions: 0,
    })
  })

  it('keeps an unrecovered restart session pending and reports a null success rate before requests', () => {
    const metrics = new RuntimeMetrics(() => 42)
    expect(metrics.snapshot({ activeSessionLocks: 0, activeAgentSlots: 0 }).cancellationSuccessRate).toBeNull()
    metrics.recordRuntimeRestart('session-2')
    expect(metrics.snapshot({ activeSessionLocks: 0, activeAgentSlots: 0 }).recoveringSessions).toBe(1)
    metrics.recordTurnCompleted('other-session')
    expect(metrics.snapshot({ activeSessionLocks: 0, activeAgentSlots: 0 })).toMatchObject({
      runtimeRestarts: 1,
      runtimeRestartRecoveries: 0,
      recoveringSessions: 1,
    })
  })
})
