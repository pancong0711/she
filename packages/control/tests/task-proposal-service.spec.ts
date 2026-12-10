import { describe, expect, it } from 'vitest'
import { computeProposalPlanDigest } from '@she/core'
import { InMemoryTaskProposalRepository, SequentialIdGenerator, TaskProposalService } from '../src/index.js'

describe('TaskProposalService', () => {
  it('creates a draft proposal with a computed immutable plan digest', async () => {
    const proposals = new InMemoryTaskProposalRepository()
    const service = new TaskProposalService({
      proposals,
      clock: { now: () => 100 },
      ids: new SequentialIdGenerator(),
    })
    const proposal = await service.create({
      topicId: 'topic-1',
      title: 'Fix login',
      motivation: 'Login is broken',
      goal: 'Restore login',
      scope: 'Workspace auth changes',
      acceptanceCriteria: [{ criterionId: 'ac-1', description: 'Login test passes' }],
      expectedOutputs: [{ kind: 'answer', description: 'Fix summary' }],
      plan: [{ step: 'Patch auth guard', assigneeAgentId: 'worker-1' }],
      risk: 'medium',
      createdByAgentId: 'leader-1',
      sourceTurnIds: ['turn-1'],
    })
    expect(proposal.status).toBe('draft')
    expect(proposal.origin).toBe('agent')
    expect(proposal.planVersion).toBe(1)
    expect(proposal.planDigest).toBe(computeProposalPlanDigest(proposal))
    await expect(service.get(proposal.proposalId)).resolves.toEqual(proposal)
  })

  it('rejects empty required fields', async () => {
    const service = new TaskProposalService({
      proposals: new InMemoryTaskProposalRepository(),
      clock: { now: () => 100 },
      ids: new SequentialIdGenerator(),
    })
    await expect(service.create({
      topicId: 'topic-1',
      title: ' ',
      motivation: 'why',
      goal: 'goal',
      scope: 'scope',
      acceptanceCriteria: [],
      expectedOutputs: [],
      plan: [],
      risk: 'low',
    })).rejects.toMatchObject({ code: 'invalid_request' })
  })
})
