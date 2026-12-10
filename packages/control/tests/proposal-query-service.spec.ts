import { describe, expect, it } from 'vitest'
import type { AgentRun, ProposalTaskLink, TaskProposal, WorkTask } from '@she/core'
import { ProposalQueryService, type ProposalQuerySource } from '../src/proposal-query-service.js'

function proposal(overrides: Partial<TaskProposal> & Pick<TaskProposal, 'proposalId' | 'title'>): TaskProposal {
  return {
    topicId: 'topic-1',
    motivation: 'test',
    goal: 'test goal',
    scope: 'test scope',
    acceptanceCriteria: [{ criterionId: 'ac-1', description: 'done', status: 'pending' }],
    expectedOutputs: [{ kind: 'answer', description: 'summary' }],
    plan: [{ step: 'work', assigneeAgentId: 'worker-1' }],
    risk: 'low',
    origin: 'agent',
    sourceTurnIds: ['turn-1'],
    planVersion: 1,
    planDigest: 'sha256:test',
    status: 'executing',
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  }
}

function task(overrides: Partial<WorkTask> & Pick<WorkTask, 'taskId' | 'title'>): WorkTask {
  return {
    topicId: 'topic-1',
    status: 'succeeded',
    createdFromTurnIds: ['turn-1'],
    approvedPlanVersion: 1,
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  }
}

function source(input: {
  proposals: readonly TaskProposal[]
  links: readonly ProposalTaskLink[]
  tasks: readonly WorkTask[]
  runs?: readonly AgentRun[]
}): ProposalQuerySource {
  return {
    listProposals: async () => input.proposals,
    listProposalLinks: async () => input.links,
    listWorkTasks: async () => input.tasks,
    listAgentRuns: async () => input.runs ?? [],
  }
}

const links: readonly ProposalTaskLink[] = [
  { proposalId: 'proposal-1', taskId: 'task-1', role: 'implements', createdAt: 1 },
  { proposalId: 'proposal-2', taskId: 'task-1', role: 'contributes', createdAt: 1 },
  { proposalId: 'proposal-1', taskId: 'task-2', role: 'contributes', createdAt: 1 },
]

const proposals = [
  proposal({ proposalId: 'proposal-1', title: 'Fix login', updatedAt: 5 }),
  proposal({ proposalId: 'proposal-2', title: 'Add regression coverage', updatedAt: 4 }),
  proposal({ proposalId: 'proposal-3', title: 'Deferred refactor', status: 'deferred', updatedAt: 3 }),
]

const tasks = [
  task({ taskId: 'task-1', title: 'Implement login fix', updatedAt: 6, resultSummary: 'Login fixed', artifactCount: 3 }),
  task({ taskId: 'task-2', title: 'Child verification', parentTaskId: 'task-1', status: 'running', updatedAt: 7 }),
]

describe('proposal query service', () => {
  it('lists proposals newest first and filters by status/query without hiding deferred proposals', async () => {
    const service = new ProposalQueryService(source({ proposals, links, tasks }))
    await expect(service.listProposals('topic-1')).resolves.toMatchObject([
      { proposalId: 'proposal-1' },
      { proposalId: 'proposal-2' },
      { proposalId: 'proposal-3', status: 'deferred' },
    ])
    await expect(service.listProposals('topic-1', { query: 'deferred', statuses: ['deferred'] })).resolves.toMatchObject([
      { proposalId: 'proposal-3' },
    ])
  })

  it('returns only root WorkTasks by default and aggregates every linked proposal', async () => {
    const service = new ProposalQueryService(source({ proposals, links, tasks }))
    const results = await service.listWorkTaskResults('topic-1')
    expect(results).toHaveLength(1)
    expect(results[0]?.task.taskId).toBe('task-1')
    expect(results[0]?.task.proposalLinks).toHaveLength(2)
    expect(results[0]?.task.resultSummary).toBe('Login fixed')
    expect(results[0]?.task.artifactCount).toBe(3)
    expect(results[0]?.proposalProgress).toHaveLength(2)
    expect(results[0]?.primaryProposalTitle).toBe('Fix login')

    const expanded = await service.listWorkTaskResults('topic-1', { includeChildTasks: true })
    expect(expanded.map(item => item.task.taskId)).toEqual(['task-2', 'task-1'])
  })

  it('filters WorkTasks by primary proposal title and maps AgentRun records separately', async () => {
    const run: AgentRun = {
      runId: 'run-1',
      sessionId: 'session-1',
      agentId: 'leader-1',
      taskId: 'task-1',
      status: 'succeeded',
      inputMessageId: 'message-1',
      outputMessageIds: ['message-2'],
      startedAt: 1,
      endedAt: 2,
    }
    const service = new ProposalQueryService(source({ proposals, links, tasks, runs: [run] }))
    await expect(service.listWorkTaskResults('topic-1', { query: 'regression' })).resolves.toMatchObject([
      { task: { taskId: 'task-1' } },
    ])
    await expect(service.listAgentRuns('task-1')).resolves.toMatchObject([
      { runId: 'run-1', taskId: 'task-1', status: 'succeeded' },
    ])
  })
})
