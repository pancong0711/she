import { describe, expect, it } from 'vitest'
import {
  ApprovalError,
  ApprovalKernel,
  ApprovalService,
  InMemoryApprovalStore,
} from '@she/approval'
import { computeProposalPlanDigest, type TaskProposal } from '@she/core'
import {
  InMemoryTaskProposalRepository,
  SequentialIdGenerator,
  TaskExecutionApprovalMappingError,
  TaskProposalApprovalError,
  TaskProposalApprovalService,
} from '../src/index.js'

class FixedClock {
  constructor(private value: number) {}
  now(): number { return this.value }
  advance(ms: number): void { this.value += ms }
}

function proposal(overrides: Partial<TaskProposal> = {}): TaskProposal {
  const base: TaskProposal = {
    proposalId: 'proposal-1',
    topicId: 'topic-1',
    title: 'Fix login',
    motivation: 'Login is broken',
    goal: 'Restore login',
    scope: 'Workspace auth changes',
    acceptanceCriteria: [{ criterionId: 'ac-1', description: 'Login test passes', status: 'pending' }],
    expectedOutputs: [{ kind: 'answer', description: 'Fix summary' }],
    plan: [{ step: 'Patch auth guard', assigneeAgentId: 'worker-1' }],
    risk: 'medium',
    budget: { maxChildTasks: 2, maxTokens: 1000 },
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

function setup(onApproved?: (input: { proposal: TaskProposal; approval: import('@she/approval').ApprovalRecord }) => Promise<void>) {
  const clock = new FixedClock(100)
  const kernel = new ApprovalKernel({
    clock: () => clock.now(),
    store: new InMemoryApprovalStore(),
  })
  const approvals = new ApprovalService({ kernel })
  const proposals = new InMemoryTaskProposalRepository()
  const service = new TaskProposalApprovalService({
    approvals,
    proposals,
    clock,
    ids: new SequentialIdGenerator(),
    ...(onApproved === undefined ? {} : { onApproved }),
  })
  return { clock, kernel, approvals, proposals, service }
}

describe('TaskProposalApprovalService', () => {
  it('creates a pending task_execution approval and moves the proposal to proposed', async () => {
    const { proposals, service } = setup()
    const input = proposal()
    await proposals.save(input)
    const result = await service.requestExecution(input.proposalId, {
      requestedBy: { kind: 'user', id: 'owner-1' },
      taskId: 'worktask-1',
      teamGroupId: 'team-1',
      workTaskIds: ['worktask-1'],
    })
    expect(result.approval.status).toBe('pending')
    expect(result.approval.request.kind).toBe('task_execution')
    expect(result.approval.request.context).toEqual({
      topicId: 'topic-1',
      taskId: 'worktask-1',
      teamGroupId: 'team-1',
    })
    expect(result.proposal.status).toBe('proposed')
    expect(result.proposal.approvalId).toBe(result.approval.request.approvalId)
  })

  it('deduplicates pending approvals for the same proposal revision', async () => {
    const { approvals, proposals, service } = setup()
    const input = proposal()
    await proposals.save(input)
    const first = await service.requestExecution(input.proposalId, {
      requestedBy: { kind: 'user', id: 'owner-1' },
      approvalId: 'approval-a',
    })
    const second = await service.requestExecution(input.proposalId, {
      requestedBy: { kind: 'user', id: 'owner-1' },
      approvalId: 'approval-b',
    })
    expect(second.approval.request.approvalId).toBe(first.approval.request.approvalId)
    expect(await approvals.listPending('task_execution')).toHaveLength(1)
  })

  it('resolves approval and advances the proposal status', async () => {
    const { proposals, service } = setup()
    const input = proposal()
    await proposals.save(input)
    const requested = await service.requestExecution(input.proposalId, {
      requestedBy: { kind: 'user', id: 'owner-1' },
    })
    const resolved = await service.resolveExecution(requested.approval.request.approvalId, {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
    })
    expect(resolved.approval.status).toBe('approved')
    expect(resolved.proposal.status).toBe('approved')
  })

  it('fails closed when the proposal changed after the approval was requested', async () => {
    const { clock, proposals, service } = setup()
    const input = proposal()
    await proposals.save(input)
    const requested = await service.requestExecution(input.proposalId, {
      requestedBy: { kind: 'user', id: 'owner-1' },
    })
    clock.advance(10)
    const changedWithoutDigest = { ...input, goal: 'Different approved scope', updatedAt: clock.now() }
    await proposals.save(changedWithoutDigest)
    await expect(service.resolveExecution(requested.approval.request.approvalId, {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
    })).rejects.toBeInstanceOf(TaskExecutionApprovalMappingError)

    const changedWithDigest = { ...changedWithoutDigest, planDigest: computeProposalPlanDigest(changedWithoutDigest) }
    await proposals.save(changedWithDigest)
    await expect(service.resolveExecution(requested.approval.request.approvalId, {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
    })).rejects.toBeInstanceOf(ApprovalError)
  })

  it('invokes the idempotent onApproved side effect after approval', async () => {
    const clock = new FixedClock(100)
    const kernel = new ApprovalKernel({ clock: () => clock.now(), store: new InMemoryApprovalStore() })
    const approvals = new ApprovalService({ kernel })
    const proposals = new InMemoryTaskProposalRepository()
    const approved: string[] = []
    const service = new TaskProposalApprovalService({
      approvals,
      proposals,
      clock,
      ids: new SequentialIdGenerator(),
      onApproved: async ({ proposal }) => { approved.push(proposal.proposalId) },
    })
    const input = proposal()
    await proposals.save(input)
    const requested = await service.requestExecution(input.proposalId, {
      requestedBy: { kind: 'user', id: 'owner-1' },
      workTaskIds: ['worktask-1'],
    })
    await service.resolveExecution(requested.approval.request.approvalId, {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
    })
    expect(approved).toEqual([input.proposalId])
  })

  it('records durable pending and succeeded materialization state', async () => {
    let observedMaterializationStatus = ''
    const { proposals, service } = setup(async ({ proposal }) => {
      observedMaterializationStatus = proposal.workTaskMaterialization?.status ?? ''
    })
    const input = proposal()
    await proposals.save(input)
    const requested = await service.requestExecution(input.proposalId, {
      requestedBy: { kind: 'user', id: 'owner-1' },
      workTaskIds: ['worktask-1'],
    })
    const resolved = await service.resolveExecution(requested.approval.request.approvalId, {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
    })
    expect(observedMaterializationStatus).toBe('pending')
    expect(resolved.proposal.workTaskMaterialization).toMatchObject({
      approvalId: requested.approval.request.approvalId,
      workTaskIds: ['worktask-1'],
      status: 'succeeded',
      attempts: 1,
    })
  })

  it('records a failed materialization and retries it idempotently', async () => {
    let fail = true
    const { proposals, service } = setup(async () => {
      if (fail) throw new Error('work task store unavailable')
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

    const failed = await proposals.get(input.proposalId)
    expect(failed?.status).toBe('approved')
    expect(failed?.workTaskMaterialization).toMatchObject({
      status: 'failed',
      attempts: 1,
      lastError: 'work task store unavailable',
    })

    fail = false
    const retried = await service.retryMaterialization(input.proposalId)
    expect(retried.proposal.workTaskMaterialization).toMatchObject({
      status: 'succeeded',
      attempts: 2,
    })
    expect(retried.approval.status).toBe('approved')
  })

  it('auto-approves a leader request when a TaskExecutionGrant decision allows it', async () => {
    let consumed = 0
    const clock = new FixedClock(100)
    const kernel = new ApprovalKernel({ clock: () => clock.now(), store: new InMemoryApprovalStore() })
    const approvals = new ApprovalService({ kernel })
    const proposals = new InMemoryTaskProposalRepository()
    const service = new TaskProposalApprovalService({
      approvals,
      proposals,
      clock,
      ids: new SequentialIdGenerator(),
      autoApprove: async () => ({
        allowed: true,
        grantId: 'teg-1',
        consume: async () => { consumed += 1 },
      }),
    })
    const input = proposal()
    await proposals.save(input)
    const result = await service.requestExecution(input.proposalId, {
      requestedBy: { kind: 'leader', id: 'leader-1', grantId: 'teg-1' },
      workTaskIds: ['worktask-auto'],
    })
    expect(result.approval.status).toBe('approved')
    expect(result.approval.resolution?.resolvedBy).toEqual({ kind: 'leader', id: 'leader-1', grantId: 'teg-1' })
    expect(result.proposal.status).toBe('approved')
    expect(consumed).toBe(1)
  })

  it('cancels a pending approval and clears the current proposal approval pointer', async () => {
    const { proposals, service } = setup()
    const input = proposal()
    await proposals.save(input)
    const requested = await service.requestExecution(input.proposalId, {
      requestedBy: { kind: 'user', id: 'owner-1' },
    })
    const cancelled = await service.cancelExecution(
      requested.approval.request.approvalId,
      { kind: 'user', id: 'owner-1' },
      'withdraw for revision',
    )
    expect(cancelled.approval.status).toBe('cancelled')
    expect(cancelled.proposal.status).toBe('draft')
    expect(cancelled.proposal.approvalId).toBeUndefined()
  })

  it('rejects non-requestable proposal states and missing proposals', async () => {
    const { proposals, service } = setup()
    await proposals.save(proposal({ status: 'completed' }))
    await expect(service.requestExecution('proposal-1', {
      requestedBy: { kind: 'user', id: 'owner-1' },
    })).rejects.toBeInstanceOf(TaskProposalApprovalError)
    await expect(service.requestExecution('missing', {
      requestedBy: { kind: 'user', id: 'owner-1' },
    })).rejects.toBeInstanceOf(TaskProposalApprovalError)
  })

  it('inherits the proposal TeamGroup scope into the approval routing context', async () => {
    const { proposals, service } = setup()
    const input = proposal({ workspaceId: 'workspace-1', teamGroupId: 'team-proposal-1' })
    await proposals.save(input)
    const result = await service.requestExecution(input.proposalId, {
      requestedBy: { kind: 'user', id: 'owner-1' },
    })
    expect(result.approval.request.context).toMatchObject({
      topicId: 'topic-1',
      teamGroupId: 'team-proposal-1',
    })
  })

  it('deduplicates concurrent execution requests for the same proposal', async () => {
    const clock = new FixedClock(100)
    const kernel = new ApprovalKernel({ clock: () => clock.now(), store: new InMemoryApprovalStore() })
    const approvals = new ApprovalService({ kernel })
    const proposals = new InMemoryTaskProposalRepository()
    const service = new TaskProposalApprovalService({
      approvals,
      proposals,
      clock,
      ids: new SequentialIdGenerator(),
    })
    const input = proposal()
    await proposals.save(input)
    const [left, right] = await Promise.all([
      service.requestExecution(input.proposalId, { requestedBy: { kind: 'user', id: 'owner-1' }, workTaskIds: ['w1'] }),
      service.requestExecution(input.proposalId, { requestedBy: { kind: 'user', id: 'owner-1' }, workTaskIds: ['w1'] }),
    ])
    expect(left.approval.request.approvalId).toBe(right.approval.request.approvalId)
    expect(await approvals.list({ kind: 'task_execution', status: 'pending' })).toHaveLength(1)
  })


  it('deduplicates execution requests from independent service instances via durable approval conflict recovery', async () => {
    const clock = new FixedClock(100)
    const kernel = new ApprovalKernel({ clock: () => clock.now(), store: new InMemoryApprovalStore() })
    const approvals = new ApprovalService({ kernel })
    const proposals = new InMemoryTaskProposalRepository()
    const makeService = () => new TaskProposalApprovalService({
      approvals, proposals, clock, ids: new SequentialIdGenerator(),
    })
    const input = proposal()
    await proposals.save(input)
    const [left, right] = await Promise.all([
      makeService().requestExecution(input.proposalId, { requestedBy: { kind: 'user', id: 'owner-1' }, workTaskIds: ['w1'] }),
      makeService().requestExecution(input.proposalId, { requestedBy: { kind: 'user', id: 'owner-1' }, workTaskIds: ['w1'] }),
    ])
    expect(left.approval.request.approvalId).toBe(right.approval.request.approvalId)
    expect(await approvals.list({ kind: 'task_execution', status: 'pending' })).toHaveLength(1)
  })

})
