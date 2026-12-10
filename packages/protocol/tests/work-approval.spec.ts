import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  APPROVAL_WIRE_FIXTURES,
  WORK_WIRE_FIXTURES,
  type ApprovalRequestView,
  type ApprovalView,
  type PermissionApprovalPayloadView,
  type SessionMessageView,
  type TaskExecutionApprovalPayloadView,
  type TaskExecutionApprovalView,
} from '@she/protocol'

describe('approval wire contract', () => {
  it('exposes a task-execution approval bound to an immutable proposal version and digest', () => {
    const approval = APPROVAL_WIRE_FIXTURES.taskExecution
    expect(approval.request.kind).toBe('task_execution')
    expect(approval.request.subject).toMatchObject({
      kind: 'task_proposal',
      id: 'proposal-fixture-1',
      version: 'plan-v1',
    })
    expect(approval.request.subject.digest).toBeDefined()
    expect(approval.request.payload).toMatchObject({
      proposalId: 'proposal-fixture-1',
      planVersion: 1,
    })
    expect(approval.request.options.map(option => option.effect)).toEqual(['approve', 'reject', 'cancel'])
  })

  it('supports multiple approvals for the same proposal without changing the subject binding', () => {
    const first = APPROVAL_WIRE_FIXTURES.taskExecution
    const second: TaskExecutionApprovalView = {
      ...first,
      request: {
        ...first.request,
        approvalId: 'approval-task-execution-fixture-2',
        payload: { ...first.request.payload, workTaskIds: ['worktask-fixture-3'] },
      },
    }
    expect(second.request.subject.id).toBe(first.request.subject.id)
    expect(second.request.subject.digest).toBe(first.request.subject.digest)
    expect(second.request.payload.workTaskIds).not.toEqual(first.request.payload.workTaskIds)
  })

  it('keeps permission approvals distinct from task-execution approvals', () => {
    const permission = APPROVAL_WIRE_FIXTURES.permissionHighRisk
    expect(permission.request.kind).toBe('permission')
    expect(permission.request.risk).toBe('high')
    expect(permission.request.policy?.decision).toBe('ask')
    expect(permission.request.payload).toMatchObject({
      permissionId: 'permission-fixture-1',
      requestHash: 'request-hash-fixture-1',
      runtimeId: 'qwen-code-0',
    })
  })

  it('can be embedded in a session transcript message without mixing question fields', () => {
    const approval: ApprovalView = APPROVAL_WIRE_FIXTURES.taskExecution
    const message: SessionMessageView = {
      id: 'message-approval-fixture-1',
      sessionId: 'session-fixture-1',
      topicId: 'topic-fixture-1',
      role: 'approval',
      text: 'Approve TaskProposal plan v1',
      at: 1_700_000_000_000,
      approval,
    }
    expect(message.role).toBe('approval')
    expect(message.approval?.request.kind).toBe('task_execution')
    expect(message.interaction).toBeUndefined()
  })
})

describe('proposal and work-task wire fixtures', () => {
  it('represents split and merged proposal relations without deleting history', () => {
    expect(WORK_WIRE_FIXTURES.taskProposalSplitChild.splitFromProposalId)
      .toBe(WORK_WIRE_FIXTURES.taskProposalSplitParent.proposalId)
    expect(WORK_WIRE_FIXTURES.taskProposalSplitChild.parentProposalId)
      .toBe(WORK_WIRE_FIXTURES.taskProposalSplitParent.proposalId)
    expect(WORK_WIRE_FIXTURES.taskProposalMerged.mergedFromProposalIds).toHaveLength(2)
  })

  it('represents a WorkTask linked to a proposal and an AgentRun without a WorkTask', () => {
    expect(WORK_WIRE_FIXTURES.workTaskMultiProposal.proposalLinks).toHaveLength(1)
    expect(WORK_WIRE_FIXTURES.agentRunWithoutWorkTask.taskId).toBeUndefined()
    expect(WORK_WIRE_FIXTURES.proposalProgress.childProposals.completed).toBe(1)
  })

  it('keeps deferred proposals visible as proposal state rather than deleting them', () => {
    expect(WORK_WIRE_FIXTURES.taskProposalDeferred.status).toBe('deferred')
  })
})

describe('artifact delivery semantics', () => {
  it('allows a report artifact to be on-demand without becoming the chat answer', () => {
    const report = {
      kind: 'report' as const,
      final: false,
      delivery: 'on-demand' as const,
    }
    expect(report.final).toBe(false)
    expect(report.delivery).toBe('on-demand')
  })
})


describe('approval-line fixture compatibility', () => {
  function fixture(name: string): unknown {
    return JSON.parse(readFileSync(new URL(`../../approval/fixtures/${name}`, import.meta.url), 'utf8'))
  }

  it('consumes the approval line task_execution fixture without losing subject version/digest', () => {
    const request = fixture('approval-task-execution.json') as ApprovalRequestView<'task_execution', TaskExecutionApprovalPayloadView>
    expect(request.kind).toBe('task_execution')
    expect(request.subject).toEqual({
      kind: 'task_proposal',
      id: 'proposal-1',
      version: 'plan-v1',
      digest: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
    })
    expect(request.payload.proposalId).toBe('proposal-1')
    expect(request.payload.workTaskIds).toEqual(['worktask-1', 'worktask-2'])
  })

  it('consumes the approval line high-risk permission fixture', () => {
    const request = fixture('approval-permission-high-user.json') as ApprovalRequestView<'permission', PermissionApprovalPayloadView>
    expect(request.kind).toBe('permission')
    expect(request.risk).toBe('high')
    expect(request.payload.permissionId).toBe('perm-high-1')
    expect(request.payload.requestHash).toBe('hash-high-1')
    expect(request.payload.action.kind).toBe('network')
  })
})
