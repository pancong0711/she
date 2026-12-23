import { describe, expect, it } from 'vitest'
import { ApprovalKernel, ApprovalService, InMemoryApprovalStore } from '@she/approval'
import { computeProposalPlanDigest, type TaskExecutionGrant, type TaskProposal } from '@she/core'
import {
  InMemoryTaskExecutionGrantStore,
  InMemoryTaskProposalRepository,
  SequentialIdGenerator,
  TaskExecutionGrantService,
  TaskProposalApprovalService,
  checkTaskExecutionGrant,
} from '../src/index.js'

class FixedClock {
  constructor(private value: number) {}
  now(): number { return this.value }
}

function proposal(overrides: Partial<TaskProposal> = {}): TaskProposal {
  const base: TaskProposal = {
    proposalId: 'proposal-1',
    topicId: 'topic-1',
    title: 'Fix login',
    motivation: 'broken',
    goal: 'restore login',
    scope: 'auth',
    acceptanceCriteria: [{ criterionId: 'ac-1', description: 'tests', status: 'pending' }],
    expectedOutputs: [{ kind: 'answer', description: 'summary' }],
    plan: [{ step: 'patch' }],
    risk: 'medium',
    budget: { maxCost: 5, maxChildTasks: 2, maxDelegationDepth: 1 },
    origin: 'agent',
    sourceTurnIds: [],
    planVersion: 1,
    planDigest: 'placeholder',
    status: 'draft',
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  }
  return { ...base, planDigest: computeProposalPlanDigest(base) }
}

function grant(overrides: Partial<TaskExecutionGrant> = {}): TaskExecutionGrant {
  return {
    grantId: 'teg-1',
    granteeAgentId: 'leader-1',
    topicId: 'topic-1',
    allowedRisk: 'medium',
    maxBudget: 10,
    maxChildTasks: 3,
    maxDelegationDepth: 2,
    maxUses: 2,
    usedCount: 0,
    expiresAt: 10_000,
    createdBy: 'user-1',
    createdAt: 1_000,
    ...overrides,
  }
}

describe('TaskExecutionGrant authorizer and service', () => {
  it('allows an in-scope proposal and denies risk/topic/budget/revocation/expiry', () => {
    const current = proposal()
    expect(checkTaskExecutionGrant({
      proposal: current,
      grant: grant(),
      leaderAgentId: 'leader-1',
      requestedWorkTaskIds: ['worktask-1'],
      now: 2_000,
    })).toEqual({ allowed: true, grantId: 'teg-1' })

    expect(checkTaskExecutionGrant({ proposal: { ...current, risk: 'high' }, grant: grant(), leaderAgentId: 'leader-1', now: 2_000 }))
      .toMatchObject({ allowed: false, code: 'risk_not_allowed' })
    expect(checkTaskExecutionGrant({ proposal: { ...current, topicId: 'topic-2' }, grant: grant(), leaderAgentId: 'leader-1', now: 2_000 }))
      .toMatchObject({ allowed: false, code: 'different_topic' })
    // Hard scopes replace the Topic label when present: same Workspace with a
    // different Topic label is allowed; a different Workspace/Team/Tree fails.
    expect(checkTaskExecutionGrant({
      proposal: { ...current, topicId: 'topic-2', workspaceId: 'workspace-1' },
      grant: grant({ workspaceId: 'workspace-1' }),
      leaderAgentId: 'leader-1',
      now: 2_000,
    })).toEqual({ allowed: true, grantId: 'teg-1' })
    expect(checkTaskExecutionGrant({
      proposal: { ...current, topicId: 'topic-1', workspaceId: 'workspace-2' },
      grant: grant({ workspaceId: 'workspace-1' }),
      leaderAgentId: 'leader-1',
      now: 2_000,
    })).toMatchObject({ allowed: false, code: 'different_workspace' })
    expect(checkTaskExecutionGrant({
      proposal: { ...current, workspaceId: 'workspace-1', teamGroupId: 'team-2' },
      grant: grant({ workspaceId: 'workspace-1', teamGroupId: 'team-1' }),
      leaderAgentId: 'leader-1',
      now: 2_000,
    })).toMatchObject({ allowed: false, code: 'different_team' })
    expect(checkTaskExecutionGrant({
      proposal: { ...current, workspaceId: 'workspace-1', rootTaskId: 'root-task-2' },
      grant: grant({ workspaceId: 'workspace-1', rootTaskId: 'root-task-1' }),
      leaderAgentId: 'leader-1',
      now: 2_000,
    })).toMatchObject({ allowed: false, code: 'different_task_tree' })
    expect(checkTaskExecutionGrant({ proposal: { ...current, budget: { maxCost: 20 } }, grant: grant(), leaderAgentId: 'leader-1', now: 2_000 }))
      .toMatchObject({ allowed: false, code: 'budget_not_allowed' })
    expect(checkTaskExecutionGrant({ proposal: current, grant: grant({ revokedAt: 1_500 }), leaderAgentId: 'leader-1', now: 2_000 }))
      .toMatchObject({ allowed: false, code: 'revoked' })
    expect(checkTaskExecutionGrant({ proposal: current, grant: grant({ expiresAt: 1_500 }), leaderAgentId: 'leader-1', now: 2_000 }))
      .toMatchObject({ allowed: false, code: 'expired' })
  })

  it('creates, filters, authorizes and consumes grants idempotently', async () => {
    const clock = new FixedClock(1_000)
    const grants = new InMemoryTaskExecutionGrantStore()
    const proposals = new InMemoryTaskProposalRepository()
    const audit: string[] = []
    const service = new TaskExecutionGrantService({
      grants, proposals, clock, ids: new SequentialIdGenerator(),
      onAudit: input => { audit.push(input.type) },
    })
    const current = proposal()
    await proposals.save(current)
    const created = await service.create({
      granteeAgentId: 'leader-1',
      topicId: 'topic-1',
      allowedRisk: 'medium',
      maxBudget: 10,
      maxChildTasks: 3,
      maxDelegationDepth: 2,
      maxUses: 1,
      expiresAt: 10_000,
    }, { kind: 'user', id: 'user-1' })
    expect(created).toMatchObject({ granteeAgentId: 'leader-1', usedCount: 0, createdBy: 'user-1' })
    await expect(service.list({ topicId: 'topic-1' })).resolves.toHaveLength(1)

    const authorized = await service.authorizeProposal({
      proposalId: current.proposalId,
      leader: { kind: 'leader', id: 'leader-1', grantId: created.grantId },
      requestedWorkTaskIds: ['worktask-1'],
    })
    if (!authorized.allowed) throw new Error('expected grant authorization')
    const consumed = await service.consume(authorized.grant, current.proposalId)
    expect(consumed).toMatchObject({ usedCount: 1, usedProposalIds: ['proposal-1'] })
    await expect(service.consume(consumed, current.proposalId)).resolves.toMatchObject({ usedCount: 1 })

    const revoked = await service.revoke(created.grantId, { kind: 'user', id: 'user-1' }, 'done')
    expect(revoked.revokedAt).toBe(1_000)
    await expect(service.list()).resolves.toEqual([])
    expect(audit).toEqual(['created', 'revoked'])
  })

  it('auto-approves a proposal through the real grant service and consumes one use', async () => {
    const clock = new FixedClock(1_000)
    const proposals = new InMemoryTaskProposalRepository()
    const grants = new InMemoryTaskExecutionGrantStore()
    const grantService = new TaskExecutionGrantService({ grants, proposals, clock, ids: new SequentialIdGenerator() })
    const created = await grantService.create({
      granteeAgentId: 'leader-1', topicId: 'topic-1', allowedRisk: 'medium', maxBudget: 10, maxUses: 1, expiresAt: 10_000,
    }, { kind: 'user', id: 'user-1' })
    const approvals = new ApprovalService({
      kernel: new ApprovalKernel({ clock: () => clock.now(), store: new InMemoryApprovalStore() }),
    })
    const approvalService = new TaskProposalApprovalService({
      approvals,
      proposals,
      clock,
      ids: new SequentialIdGenerator(),
      autoApprove: async ({ proposal, requestedBy, workTaskIds }) => {
        const decision = await grantService.authorizeProposal({
          proposalId: proposal.proposalId,
          leader: requestedBy,
          ...(workTaskIds === undefined ? {} : { requestedWorkTaskIds: workTaskIds }),
        })
        return decision.allowed
          ? { allowed: true, grantId: decision.grant.grantId, consume: async () => { await grantService.consume(decision.grant, proposal.proposalId) } }
          : { allowed: false, reason: decision.reason }
      },
    })
    await proposals.save(proposal())
    const result = await approvalService.requestExecution('proposal-1', {
      requestedBy: { kind: 'leader', id: 'leader-1', grantId: created.grantId },
      workTaskIds: ['worktask-1'],
    })
    expect(result.approval.status).toBe('approved')
    expect((await grants.get(created.grantId))?.usedCount).toBe(1)
  })

  it('rejects non-user grant management and out-of-scope auto approval', async () => {
    const clock = new FixedClock(1_000)
    const grants = new InMemoryTaskExecutionGrantStore()
    const proposals = new InMemoryTaskProposalRepository()
    const service = new TaskExecutionGrantService({ grants, proposals, clock, ids: new SequentialIdGenerator() })
    await proposals.save(proposal({ topicId: 'topic-2' }))
    await expect(service.create({
      granteeAgentId: 'leader-1', topicId: 'topic-1', allowedRisk: 'low', expiresAt: 10_000,
    }, { kind: 'leader', id: 'leader-1', grantId: 'x' })).rejects.toMatchObject({ code: 'forbidden' })
    await expect(service.authorizeProposal({
      proposalId: 'proposal-1',
      leader: { kind: 'leader', id: 'leader-1', grantId: 'x' },
    })).resolves.toMatchObject({ allowed: false, code: 'grant_denied' })
  })

  it('creates and lists Workspace/Team/TaskTree scoped grants without a Topic', async () => {
    const clock = new FixedClock(1_000)
    const grants = new InMemoryTaskExecutionGrantStore()
    const proposals = new InMemoryTaskProposalRepository()
    const service = new TaskExecutionGrantService({
      grants,
      proposals,
      clock,
      ids: new SequentialIdGenerator(),
      ensureUnfiledTopicId: async () => 'topic-system-unfiled',
    })
    const created = await service.create({
      granteeAgentId: 'leader-1',
      workspaceId: 'workspace-1',
      teamGroupId: 'team-1',
      rootTaskId: 'root-task-1',
      allowedRisk: 'medium',
      maxUses: 2,
      expiresAt: 10_000,
    }, { kind: 'user', id: 'user-1' })
    expect(created).toMatchObject({
      workspaceId: 'workspace-1',
      teamGroupId: 'team-1',
      rootTaskId: 'root-task-1',
    })
    expect(created.topicId).toBeUndefined()
    await expect(service.list({ workspaceId: 'workspace-1' })).resolves.toHaveLength(1)
    await expect(service.list({ teamGroupId: 'team-1' })).resolves.toHaveLength(1)
    await expect(service.list({ rootTaskId: 'root-task-1' })).resolves.toHaveLength(1)
    await expect(service.list({ topicId: 'topic-1' })).resolves.toEqual([])

    // A proposal in the same Workspace/Team/Tree but a different Topic label
    // is in scope and can be auto-approved.
    await proposals.save(proposal({
      topicId: 'topic-other',
      workspaceId: 'workspace-1',
      teamGroupId: 'team-1',
      rootTaskId: 'root-task-1',
    }))
    const authorized = await service.authorizeProposal({
      proposalId: 'proposal-1',
      leader: { kind: 'leader', id: 'leader-1', grantId: created.grantId },
    })
    expect(authorized).toMatchObject({ allowed: true, grant: { grantId: created.grantId } })
  })

  it('serializes concurrent grant consumption and never exceeds maxUses', async () => {
    const clock = new FixedClock(1_000)
    const grants = new InMemoryTaskExecutionGrantStore()
    const proposals = new InMemoryTaskProposalRepository()
    const service = new TaskExecutionGrantService({ grants, proposals, clock, ids: new SequentialIdGenerator() })
    const created = await service.create({
      granteeAgentId: 'leader-1',
      topicId: 'topic-1',
      allowedRisk: 'medium',
      maxUses: 1,
      expiresAt: 10_000,
    }, { kind: 'user', id: 'user-1' })
    const outcomes = await Promise.allSettled([
      service.consume(created, 'proposal-a'),
      service.consume(created, 'proposal-b'),
    ])
    expect(outcomes.filter(item => item.status === 'fulfilled')).toHaveLength(1)
    expect(outcomes.filter(item => item.status === 'rejected')).toHaveLength(1)
    expect(await grants.get(created.grantId)).toMatchObject({
      usedCount: 1,
      usedProposalIds: [outcomes[0]?.status === 'fulfilled' ? 'proposal-a' : 'proposal-b'],
    })
  })


  it('uses repository CAS so two service instances cannot exceed maxUses', async () => {
    const clock = new FixedClock(1_000)
    const grants = new InMemoryTaskExecutionGrantStore()
    const proposals = new InMemoryTaskProposalRepository()
    const first = new TaskExecutionGrantService({ grants, proposals, clock, ids: new SequentialIdGenerator() })
    const second = new TaskExecutionGrantService({ grants, proposals, clock, ids: new SequentialIdGenerator() })
    const created = await first.create({
      granteeAgentId: 'leader-1', topicId: 'topic-1', allowedRisk: 'medium', maxUses: 1, expiresAt: 10_000,
    }, { kind: 'user', id: 'user-1' })
    const outcomes = await Promise.allSettled([
      first.consume(created, 'proposal-a'),
      second.consume(created, 'proposal-b'),
    ])
    expect(outcomes.filter(item => item.status === 'fulfilled')).toHaveLength(1)
    expect(outcomes.filter(item => item.status === 'rejected')).toHaveLength(1)
    expect(await grants.get(created.grantId)).toMatchObject({ usedCount: 1 })
  })

})
