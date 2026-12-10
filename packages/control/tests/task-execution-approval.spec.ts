import { describe, expect, it } from 'vitest'
import { ApprovalKernel, InMemoryApprovalStore } from '@she/approval'
import { computeProposalPlanDigest, type TaskProposal } from '@she/core'
import {
  TaskExecutionApprovalMappingError,
  buildTaskExecutionApprovalRequest,
  isTaskExecutionApprovalCurrent,
} from '../src/task-execution-approval.js'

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
    status: 'proposed',
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  }
  return { ...base, planDigest: computeProposalPlanDigest(base) }
}

describe('task execution approval mapping', () => {
  it('maps a proposal revision to a task_execution ApprovalRequest', () => {
    const input = proposal()
    const request = buildTaskExecutionApprovalRequest({
      proposal: input,
      approvalId: 'approval-1',
      requestedBy: { kind: 'leader', id: 'leader-1', grantId: 'grant-1' },
      requestedAt: 100,
      expiresAt: 200,
      workTaskIds: ['worktask-1', 'worktask-2'],
      taskId: 'worktask-1',
      teamGroupId: 'team-1',
      extensions: { feishuChatId: 'oc_chat', feishuMessageId: 'om_message' },
    })
    expect(request).toMatchObject({
      approvalId: 'approval-1',
      kind: 'task_execution',
      subject: {
        kind: 'task_proposal',
        id: 'proposal-1',
        version: 'plan-v1',
        digest: input.planDigest,
      },
      risk: 'medium',
      context: { topicId: 'topic-1', taskId: 'worktask-1', teamGroupId: 'team-1' },
      payload: {
        proposalId: 'proposal-1',
        planVersion: 1,
        planDigest: input.planDigest,
        goalSummary: 'Restore login',
        workTaskIds: ['worktask-1', 'worktask-2'],
      },
    })
    expect(request.options.map(option => option.effect)).toEqual(['approve', 'reject', 'cancel'])
  })

  it('fails closed when the stored planDigest is stale', () => {
    const input = proposal()
    expect(() => buildTaskExecutionApprovalRequest({
      proposal: { ...input, goal: 'Changed after digest' },
      approvalId: 'approval-1',
      requestedBy: { kind: 'user', id: 'owner-1' },
      requestedAt: 100,
    })).toThrow(TaskExecutionApprovalMappingError)
  })

  it('invalidates an approval when the proposal plan changes', () => {
    const first = proposal()
    const request = buildTaskExecutionApprovalRequest({
      proposal: first,
      approvalId: 'approval-1',
      requestedBy: { kind: 'user', id: 'owner-1' },
      requestedAt: 100,
    })
    expect(isTaskExecutionApprovalCurrent(first, request)).toBe(true)
    const revised = proposal({ planVersion: 2, plan: [{ step: 'Rewrite auth guard', assigneeAgentId: 'worker-2' }] })
    expect(isTaskExecutionApprovalCurrent(revised, request)).toBe(false)
  })

  it('can be persisted and resolved through the shared Approval Kernel with subject guards', async () => {
    const input = proposal()
    const request = buildTaskExecutionApprovalRequest({
      proposal: input,
      approvalId: 'approval-kernel-1',
      requestedBy: { kind: 'user', id: 'owner-1' },
      requestedAt: 100,
    })
    const kernel = new ApprovalKernel({
      clock: () => 150,
      store: new InMemoryApprovalStore(),
    })
    await kernel.create(request)
    const record = await kernel.resolve(request.approvalId, {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
      expectedSubjectVersion: request.subject.version,
      expectedSubjectDigest: request.subject.digest,
    })
    expect(record.status).toBe('approved')
  })
})
