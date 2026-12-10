import { describe, expect, it } from 'vitest'
import {
  ApprovalKernel,
  ApprovalService,
  InMemoryApprovalStore,
} from '@she/approval'
import { computeProposalPlanDigest, type TaskProposal } from '@she/core'
import {
  InMemoryTaskProposalRepository,
  SequentialIdGenerator,
  TaskProposalApprovalService,
  WorkTaskMaterializationReconciler,
} from '../src/index.js'

class FixedClock {
  constructor(private value: number) {}
  now(): number { return this.value }
  advance(ms: number): void { this.value += ms }
}

function proposal(): TaskProposal {
  const base: TaskProposal = {
    proposalId: 'proposal-materialize-1',
    topicId: 'topic-1',
    title: 'Fix login',
    motivation: 'Login is broken',
    goal: 'Restore login',
    scope: 'Workspace auth changes',
    acceptanceCriteria: [{ criterionId: 'ac-1', description: 'Login test passes', status: 'pending' }],
    expectedOutputs: [{ kind: 'answer', description: 'Fix summary' }],
    plan: [{ step: 'Patch auth guard' }],
    risk: 'medium',
    origin: 'agent',
    sourceTurnIds: ['turn-1'],
    planVersion: 1,
    planDigest: 'placeholder',
    status: 'draft',
    createdAt: 1,
    updatedAt: 2,
  }
  return { ...base, planDigest: computeProposalPlanDigest(base) }
}

async function setup(fail: () => boolean, maxAttempts = 5) {
  const clock = new FixedClock(100)
  const kernel = new ApprovalKernel({ clock: () => clock.now(), store: new InMemoryApprovalStore() })
  const approvals = new ApprovalService({ kernel })
  const proposals = new InMemoryTaskProposalRepository()
  const service = new TaskProposalApprovalService({
    approvals,
    proposals,
    clock,
    ids: new SequentialIdGenerator(),
    onApproved: async () => {
      if (fail()) throw new Error('work task store unavailable')
    },
  })
  const input = proposal()
  await proposals.save(input)
  const requested = await service.requestExecution(input.proposalId, {
    requestedBy: { kind: 'user', id: 'owner-1' },
    workTaskIds: ['worktask-1'],
  })
  await expect(service.resolveExecution(requested.approval.request.approvalId, {
    decision: 'approve',
    resolvedBy: { kind: 'user', id: 'owner-1' },
  })).rejects.toMatchObject({ code: 'materialization_failed' })
  const reconciler = new WorkTaskMaterializationReconciler({
    proposals,
    approvals: service,
    clock,
    maxAttempts,
    retryDelayMs: 5_000,
    pendingStaleMs: 60_000,
  })
  return { clock, proposals, service, reconciler, proposalId: input.proposalId }
}

describe('WorkTaskMaterializationReconciler', () => {
  it('defers failed intents until the retry delay, then repairs them', async () => {
    let fail = true
    const { clock, proposals, reconciler, proposalId } = await setup(() => fail)
    const before = await reconciler.runOnce()
    expect(before).toMatchObject({ attempted: 0, deferred: 1 })
    expect((await proposals.get(proposalId))?.workTaskMaterialization?.attempts).toBe(1)

    clock.advance(5_000)
    fail = false
    const after = await reconciler.runOnce()
    expect(after).toMatchObject({ attempted: 1, succeeded: 1, failed: 0 })
    expect((await proposals.get(proposalId))?.workTaskMaterialization).toMatchObject({
      status: 'succeeded',
      attempts: 2,
    })
  })

  it('stops automatic retries once maxAttempts is reached', async () => {
    const { clock, proposals, reconciler, proposalId } = await setup(() => true, 2)
    clock.advance(5_000)
    const second = await reconciler.runOnce()
    expect(second).toMatchObject({ attempted: 1, failed: 1 })
    expect((await proposals.get(proposalId))?.workTaskMaterialization?.attempts).toBe(2)

    clock.advance(5_000)
    const exhausted = await reconciler.runOnce()
    expect(exhausted).toMatchObject({ attempted: 0, exhausted: 1 })
    expect((await proposals.get(proposalId))?.workTaskMaterialization?.attempts).toBe(2)
  })
})
