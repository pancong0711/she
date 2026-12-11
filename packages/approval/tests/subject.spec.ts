import { describe, expect, it } from 'vitest'
import { ApprovalKernel, InMemoryApprovalStore } from '../src/kernel.js'
import { approvalSubjectMatches, taskExecutionApprovalSubject } from '../src/subject.js'
import type { ApprovalRequest } from '../src/types.js'

describe('approval subjects', () => {
  it('maps a proposal plan snapshot to an immutable task_execution subject', () => {
    const subject = taskExecutionApprovalSubject({
      proposalId: 'proposal-1',
      planVersion: 2,
      planDigest: 'sha256:plan-v2',
    })
    expect(subject).toEqual({
      kind: 'task_proposal',
      id: 'proposal-1',
      version: 'plan-v2',
      digest: 'sha256:plan-v2',
    })
    expect(approvalSubjectMatches(subject, subject)).toBe(true)
    expect(approvalSubjectMatches(subject, { kind: 'task_proposal', id: 'proposal-1', version: 'plan-v3', digest: 'sha256:plan-v3' })).toBe(false)
  })

  it('invalidates approvals when the proposal plan version or digest changes', async () => {
    const kernel = new ApprovalKernel({ clock: () => 1_000, store: new InMemoryApprovalStore() })
    const source = { proposalId: 'proposal-1', planVersion: 1, planDigest: 'sha256:plan-v1' }
    const request: ApprovalRequest = {
      approvalId: 'approval-task-1',
      kind: 'task_execution',
      subject: taskExecutionApprovalSubject(source),
      summary: 'Approve plan v1',
      risk: 'medium',
      requestedBy: { kind: 'leader', id: 'leader-1', grantId: 'task-grant-1' },
      requestedAt: 1_000,
      options: [
        { optionId: 'approve', effect: 'approve', scope: 'once', label: 'Approve' },
        { optionId: 'reject', effect: 'reject', scope: 'once', label: 'Reject' },
      ],
      payload: { proposalId: source.proposalId },
    }
    await kernel.create(request)
    await expect(kernel.resolve('approval-task-1', {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
      expectedSubjectVersion: 'plan-v2',
      expectedSubjectDigest: 'sha256:plan-v2',
    })).rejects.toMatchObject({ code: 'conflict' })
    expect((await kernel.get('approval-task-1'))?.status).toBe('pending')
  })
})
