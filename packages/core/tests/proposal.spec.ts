import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  computeProposalProgress,
  detectMaterialProposalChanges,
  type ProposalTaskLink,
  type TaskProposal,
  type WorkTask,
} from '../src/proposal.js'

function proposal(overrides: Partial<TaskProposal> = {}): TaskProposal {
  return {
    proposalId: 'proposal-1',
    topicId: 'topic-1',
    title: 'Fix login',
    motivation: 'Login is broken',
    goal: 'Restore login flow',
    scope: 'Workspace-only change',
    acceptanceCriteria: [
      { criterionId: 'ac-1', description: 'Login test passes', status: 'met' },
      { criterionId: 'ac-2', description: 'No auth regression', status: 'pending' },
    ],
    expectedOutputs: [{ kind: 'answer', description: 'Short result summary' }],
    plan: [{ step: 'Inspect auth flow', assigneeAgentId: 'worker-1' }],
    risk: 'low',
    budget: { maxChildTasks: 2, maxTokens: 1000 },
    origin: 'agent',
    sourceTurnIds: ['turn-1'],
    planVersion: 1,
    planDigest: 'sha256:one',
    status: 'executing',
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  }
}

function task(taskId: string, status: WorkTask['status']): WorkTask {
  return {
    taskId,
    topicId: 'topic-1',
    title: taskId,
    status,
    createdFromTurnIds: ['turn-1'],
    approvedPlanVersion: 1,
    createdAt: 1,
    updatedAt: 2,
  }
}

describe('proposal progress projection', () => {
  it('aggregates linked tasks and acceptance criteria without inventing a percentage', () => {
    const links: ProposalTaskLink[] = [
      { proposalId: 'proposal-1', taskId: 'task-1', role: 'implements', createdAt: 1 },
      { proposalId: 'proposal-1', taskId: 'task-2', role: 'contributes', createdAt: 1 },
      { proposalId: 'proposal-other', taskId: 'task-3', role: 'implements', createdAt: 1 },
    ]
    const progress = computeProposalProgress({
      proposal: proposal(),
      links,
      tasks: [task('task-1', 'succeeded'), task('task-2', 'running'), task('task-3', 'failed')],
      childProposals: [
        proposal({ proposalId: 'child-1', parentProposalId: 'proposal-1', status: 'completed' }),
        proposal({ proposalId: 'child-2', parentProposalId: 'proposal-1', status: 'deferred' }),
      ],
    })
    expect(progress.linkedTasks).toEqual({
      total: 2,
      running: 1,
      succeeded: 1,
      failed: 0,
      needsAttention: 0,
    })
    expect(progress.childProposals).toEqual({ total: 2, active: 0, completed: 1, deferred: 1 })
    expect(progress.acceptance).toEqual({ met: 1, total: 2 })
  })
})

describe('material plan change detection', () => {
  it('returns no changes for equivalent plans with a new internal step order', () => {
    const previous = proposal()
    const next = proposal({
      planVersion: 2,
      planDigest: 'sha256:two',
      plan: [{ step: 'Inspect auth flow and tests', assigneeAgentId: 'worker-1' }],
    })
    expect(detectMaterialProposalChanges(previous, next)).toEqual([])
  })

  it('detects goal, risk, budget and side-effect changes that require reapproval review', () => {
    const changes = detectMaterialProposalChanges(proposal(), proposal({
      goal: 'Rebuild the whole auth system',
      risk: 'high',
      budget: { maxChildTasks: 5, maxTokens: 2000 },
      sideEffects: ['deploy to production'],
      plan: [{ step: 'Rebuild auth', assigneeAgentId: 'worker-2' }],
    }))
    expect(changes.map(change => change.code)).toEqual([
      'goal_changed',
      'risk_increased',
      'assignee_set_changed',
      'side_effects_added',
      'budget_increased',
      'budget_increased',
    ])
  })
})


describe('shared proposal flow fixtures', () => {
  it('provides reusable proposal, work-task, link and agent-run cases', () => {
    const fixture = JSON.parse(readFileSync(new URL('../fixtures/proposal-flow-cases.json', import.meta.url), 'utf8')) as {
      proposals: TaskProposal[]
      workTasks: WorkTask[]
      proposalTaskLinks: ProposalTaskLink[]
      agentRuns: Array<{ runId: string; taskId?: string }>
    }
    expect(fixture.proposals.map(item => item.status)).toContain('deferred')
    expect(fixture.proposals.some(item => item.mergedFromProposalIds?.length === 2)).toBe(true)
    expect(fixture.proposals.some(item => item.splitFromProposalId !== undefined)).toBe(true)
    expect(fixture.proposalTaskLinks.every(link => link.proposalId !== '' && link.taskId !== '')).toBe(true)
    expect(fixture.agentRuns[0]?.taskId).toBeUndefined()

    const parent = fixture.proposals.find(item => item.proposalId === 'proposal-split-parent')
    expect(parent).toBeDefined()
    const progress = computeProposalProgress({
      proposal: parent!,
      links: fixture.proposalTaskLinks,
      tasks: fixture.workTasks,
      childProposals: fixture.proposals,
    })
    expect(progress.linkedTasks.total).toBe(1)
    expect(progress.linkedTasks.succeeded).toBe(1)
    expect(progress.childProposals.completed).toBe(1)
  })
})
