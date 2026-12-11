import { describe, expect, it } from 'vitest'
import { PERMISSION_APPROVAL_FIXTURE, TASK_EXECUTION_APPROVAL_FIXTURE } from '@she/protocol'
import { approvalMatchesQuery, upsertApprovalInbox } from '../src/approval-inbox.js'

describe('approval inbox live updates', () => {
  it('filters by kind, status and routing context', () => {
    expect(approvalMatchesQuery(PERMISSION_APPROVAL_FIXTURE, { kind: 'permission', status: 'pending' })).toBe(true)
    expect(approvalMatchesQuery(PERMISSION_APPROVAL_FIXTURE, { kind: 'task_execution' })).toBe(false)
    expect(approvalMatchesQuery(PERMISSION_APPROVAL_FIXTURE, { topicId: 'topic-fixture-1' })).toBe(true)
    expect(approvalMatchesQuery(PERMISSION_APPROVAL_FIXTURE, { taskId: 'other-task' })).toBe(false)
  })

  it('upserts new approvals newest first', () => {
    const newer = {
      ...TASK_EXECUTION_APPROVAL_FIXTURE,
      request: {
        ...TASK_EXECUTION_APPROVAL_FIXTURE.request,
        requestedAt: TASK_EXECUTION_APPROVAL_FIXTURE.request.requestedAt + 1,
      },
    }
    const next = upsertApprovalInbox([PERMISSION_APPROVAL_FIXTURE], newer, {})
    expect(next.map(item => item.request.approvalId)).toEqual([
      newer.request.approvalId,
      PERMISSION_APPROVAL_FIXTURE.request.approvalId,
    ])
  })

  it('removes an approval when a live status transition no longer matches the filter', () => {
    const approved = {
      ...TASK_EXECUTION_APPROVAL_FIXTURE,
      status: 'approved' as const,
      updatedAt: TASK_EXECUTION_APPROVAL_FIXTURE.updatedAt + 1,
    }
    const next = upsertApprovalInbox([TASK_EXECUTION_APPROVAL_FIXTURE], approved, { status: 'pending' })
    expect(next).toEqual([])
  })
})
