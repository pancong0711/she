import { describe, expect, it } from 'vitest'
import { computeProposalPlanDigest, type TaskProposal } from '@she/core'
import {
  InMemoryProposalTaskLinkRepository,
  InMemoryWorkTaskRepository,
  SequentialIdGenerator,
  WorkTaskService,
  WorkTaskServiceError,
} from '../src/index.js'

function proposal(status: TaskProposal['status'] = 'approved'): TaskProposal {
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
    origin: 'user',
    sourceSessionId: 'session-1',
    sourceTurnIds: ['turn-1'],
    planVersion: 1,
    planDigest: 'placeholder',
    status,
    createdAt: 1,
    updatedAt: 2,
  }
  return { ...base, planDigest: computeProposalPlanDigest(base) }
}

function setup() {
  const workTasks = new InMemoryWorkTaskRepository()
  const links = new InMemoryProposalTaskLinkRepository()
  return {
    workTasks,
    links,
    service: new WorkTaskService({
      workTasks,
      links,
      clock: { now: () => 100 },
      ids: new SequentialIdGenerator(),
    }),
  }
}

describe('WorkTaskService', () => {
  it('materializes approved proposals into WorkTasks and many-to-many links idempotently', async () => {
    const { service, workTasks, links } = setup()
    const first = await service.materializeFromProposal(proposal(), { workTaskIds: ['worktask-1', 'worktask-2'] })
    expect(first.tasks).toHaveLength(2)
    expect(first.links).toHaveLength(2)
    const second = await service.materializeFromProposal(proposal(), { workTaskIds: ['worktask-1', 'worktask-2'] })
    expect(second.tasks.map(task => task.taskId)).toEqual(['worktask-1', 'worktask-2'])
    expect(await workTasks.get('worktask-1')).toMatchObject({ approvedPlanVersion: 1, status: 'approved' })
    expect(await links.listByProposal('proposal-1')).toHaveLength(2)
  })

  it('supports a WorkTask contributing to multiple proposals', async () => {
    const { service, links } = setup()
    await service.materializeFromProposal(proposal(), { workTaskIds: ['worktask-shared'], role: 'contributes' })
    await service.materializeFromProposal({ ...proposal(), proposalId: 'proposal-2' }, { workTaskIds: ['worktask-shared'], role: 'contributes' })
    expect(await links.listByTask('worktask-shared')).toHaveLength(2)
  })

  it('records execution status and result-list projection fields', async () => {
    const { service, workTasks } = setup()
    await service.materializeFromProposal(proposal(), { workTaskIds: ['worktask-result'] })
    const queued = await service.markExecutionSubmitted('worktask-result', 'agent-task-1')
    expect(queued).toMatchObject({ status: 'queued', executionTaskId: 'agent-task-1' })
    const updated = await service.recordResult('worktask-result', {
      status: 'succeeded',
      resultSummary: 'Login fixed',
      artifactCount: 2,
    })
    expect(updated).toMatchObject({ status: 'succeeded', resultSummary: 'Login fixed', artifactCount: 2, updatedAt: 100 })
    expect(await workTasks.get('worktask-result')).toMatchObject({ resultSummary: 'Login fixed' })
    await expect(service.recordResult('missing', { status: 'failed' })).rejects.toBeInstanceOf(WorkTaskServiceError)
    await expect(service.recordResult('worktask-result', {})).rejects.toBeInstanceOf(WorkTaskServiceError)
  })

  it('uses Workspace/Team/TaskTree as the reuse boundary and carries them into WorkTasks', async () => {
    const { service, workTasks, links } = setup()
    const first = await service.materializeFromProposal({
      ...proposal(),
      proposalId: 'proposal-scope-1',
      topicId: 'topic-1',
      workspaceId: 'workspace-1',
      teamGroupId: 'team-1',
      parentTaskId: 'task-parent-1',
      rootTaskId: 'task-root-1',
    }, { workTaskIds: ['worktask-scope'] })
    expect(first.tasks[0]).toMatchObject({
      workspaceId: 'workspace-1',
      teamGroupId: 'team-1',
      parentTaskId: 'task-parent-1',
      rootTaskId: 'task-root-1',
    })

    // Same Workspace/Team/Tree in a different Topic label reuses the task.
    const second = await service.materializeFromProposal({
      ...proposal(),
      proposalId: 'proposal-scope-2',
      topicId: 'topic-2',
      workspaceId: 'workspace-1',
      teamGroupId: 'team-1',
      parentTaskId: 'task-parent-1',
      rootTaskId: 'task-root-1',
    }, { workTaskIds: ['worktask-scope'], role: 'contributes' })
    expect(second.tasks).toHaveLength(1)
    expect(await links.listByTask('worktask-scope')).toHaveLength(2)

    await expect(service.materializeFromProposal({
      ...proposal(),
      proposalId: 'proposal-scope-3',
      topicId: 'topic-1',
      workspaceId: 'workspace-2',
    }, { workTaskIds: ['worktask-scope'] })).rejects.toBeInstanceOf(WorkTaskServiceError)
    await expect(service.materializeFromProposal({
      ...proposal(),
      proposalId: 'proposal-scope-4',
      topicId: 'topic-1',
      workspaceId: 'workspace-1',
      teamGroupId: 'team-2',
    }, { workTaskIds: ['worktask-scope'] })).rejects.toBeInstanceOf(WorkTaskServiceError)
  })

  it('rejects unapproved proposals and cross-topic task reuse', async () => {
    const { service } = setup()
    await expect(service.materializeFromProposal(proposal('draft'))).rejects.toBeInstanceOf(WorkTaskServiceError)
    await service.materializeFromProposal(proposal(), { workTaskIds: ['worktask-1'] })
    await expect(service.materializeFromProposal({ ...proposal(), topicId: 'topic-2' }, { workTaskIds: ['worktask-1'] }))
      .rejects.toBeInstanceOf(WorkTaskServiceError)
  })
})
