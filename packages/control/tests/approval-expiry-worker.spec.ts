import { describe, expect, it } from 'vitest'
import {
  ApprovalKernel,
  ApprovalService,
  InMemoryApprovalStore,
  type ApprovalRecord,
  type ApprovalRequest,
} from '@she/approval'
import { computeProposalPlanDigest, type TaskProposal } from '@she/core'
import {
  ApprovalExpiryWorker,
  InMemoryTaskProposalRepository,
  SequentialIdGenerator,
  TaskProposalApprovalService,
} from '../src/index.js'

class FixedClock {
  constructor(private value: number) {}
  now(): number { return this.value }
  advance(ms: number): void { this.value += ms }
}

function proposal(overrides: Partial<TaskProposal> = {}): TaskProposal {
  const base: TaskProposal = {
    proposalId: 'proposal-expiry-1',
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
    ...overrides,
  }
  return { ...base, planDigest: computeProposalPlanDigest(base) }
}

async function setup() {
  const clock = new FixedClock(1_000)
  const approvals = new ApprovalService({
    kernel: new ApprovalKernel({ clock: () => clock.now(), store: new InMemoryApprovalStore() }),
  })
  const proposals = new InMemoryTaskProposalRepository()
  const proposalApprovals = new TaskProposalApprovalService({
    approvals,
    proposals,
    clock,
    ids: new SequentialIdGenerator(),
  })
  const worker = new ApprovalExpiryWorker({
    approvals,
    proposals,
    clock,
    pollIntervalMs: 100,
  })
  const input = proposal()
  await proposals.save(input)
  const requested = await proposalApprovals.requestExecution(input.proposalId, {
    requestedBy: { kind: 'user', id: 'owner-1' },
    expiresAt: 1_500,
  })
  return { clock, approvals, proposals, worker, proposalId: input.proposalId, approvalId: requested.approval.request.approvalId }
}

describe('ApprovalExpiryWorker', () => {
  it('expires a due approval and returns its proposal to draft', async () => {
    const { clock, approvals, proposals, worker, proposalId, approvalId } = await setup()
    clock.advance(500)
    const result = await worker.runOnce()
    expect(result.expired.map(record => record.request.approvalId)).toEqual([approvalId])
    expect(result.proposalsReopened).toBe(1)
    expect((await approvals.get(approvalId))?.status).toBe('expired')
    expect(await proposals.get(proposalId)).toMatchObject({ status: 'draft' })
    expect((await proposals.get(proposalId))?.approvalId).toBeUndefined()

    const second = await worker.runOnce()
    expect(second.expired).toEqual([])
    expect(second.proposalsReopened).toBe(0)
  })

  it('leaves a proposal alone when another approval pointer currently owns it', async () => {
    const { clock, proposals, worker, proposalId } = await setup()
    const current = await proposals.get(proposalId)
    await proposals.save({ ...current!, approvalId: 'approval-newer' })
    clock.advance(500)
    const result = await worker.runOnce()
    expect(result.proposalsReopened).toBe(0)
    expect(await proposals.get(proposalId)).toMatchObject({ status: 'proposed', approvalId: 'approval-newer' })
  })

  it('invokes onExpired for expired permission approvals and records reply failures', async () => {
    const clock = new FixedClock(1_000)
    const approvals = new ApprovalService({
      kernel: new ApprovalKernel({ clock: () => clock.now(), store: new InMemoryApprovalStore() }),
    })
    const proposals = new InMemoryTaskProposalRepository()
    const request: ApprovalRequest<'permission', { permissionId: string }> = {
      approvalId: 'approval-permission-expired',
      kind: 'permission',
      subject: { kind: 'permission', id: 'permission-expired', version: 'hash-expired' },
      summary: 'Permission request: Bash',
      risk: 'medium',
      requestedBy: { kind: 'system', id: 'codex' },
      requestedAt: 1_000,
      expiresAt: 1_500,
      options: [
        { optionId: 'allow', effect: 'approve', scope: 'once', label: 'Allow' },
        { optionId: 'deny', effect: 'reject', scope: 'once', label: 'Deny' },
      ],
      payload: {
        permissionId: 'permission-expired',
        requestHash: 'hash-expired',
        agentId: 'worker-1',
        agentSessionId: 'session-1',
        runtimeId: 'codex',
        toolName: 'Bash',
        action: { kind: 'shell', toolName: 'Bash', command: 'some-custom-command' },
        actionPreview: 'some-custom-command',
      },
    }
    await approvals.create(request)
    const expiredIds: string[] = []
    const worker = new ApprovalExpiryWorker({
      approvals,
      proposals,
      clock,
      pollIntervalMs: 100,
      onExpired: record => { expiredIds.push(record.request.approvalId) },
    })
    clock.advance(500)
    const result = await worker.runOnce()
    expect(result.expired.map(record => record.request.approvalId)).toEqual(['approval-permission-expired'])
    expect(result.repliesFailed).toBe(0)
    expect(expiredIds).toEqual(['approval-permission-expired'])

    // A second expired permission whose runtime reply fails is counted without
    // aborting the expiry pass.
    await approvals.create({ ...request, approvalId: 'approval-permission-expired-2', expiresAt: 2_000, subject: { ...request.subject, id: 'permission-expired-2' } })
    const failing = new ApprovalExpiryWorker({
      approvals,
      proposals,
      clock,
      pollIntervalMs: 100,
      onExpired: () => { throw new Error('runtime unavailable') },
    })
    clock.advance(500)
    const failed = await failing.runOnce()
    expect(failed.repliesFailed).toBe(1)
    expect(failing.status().lastError).toContain('runtime unavailable')
  })

})
