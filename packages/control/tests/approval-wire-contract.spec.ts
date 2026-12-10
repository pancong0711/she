import { describe, expect, it } from 'vitest'
import {
  assertApprovalRequestWireCompatible,
  validateApprovalRecordForWire,
  validateApprovalRequest,
  type ApprovalRecord,
  type ApprovalRequest,
} from '@she/approval'
import { APPROVAL_WIRE_FIXTURES } from '@she/protocol'

function taskRequest(): ApprovalRequest {
  return APPROVAL_WIRE_FIXTURES.taskExecution.request as ApprovalRequest
}

function permissionRequest(): ApprovalRequest {
  return APPROVAL_WIRE_FIXTURES.permissionHighRisk.request as ApprovalRequest
}

describe('cross-line approval wire contract', () => {
  it('accepts both task_execution and permission wire fixtures with routing context', () => {
    expect(validateApprovalRequest(taskRequest())).toEqual([])
    expect(validateApprovalRequest(permissionRequest())).toEqual([])
    expect(taskRequest().context).toEqual({ topicId: 'topic-fixture-1' })
    expect(permissionRequest().context).toEqual({
      taskId: 'worktask-fixture-1',
      topicId: 'topic-fixture-1',
    })
    expect(() => assertApprovalRequestWireCompatible(taskRequest())).not.toThrow()
    expect(() => assertApprovalRequestWireCompatible(permissionRequest())).not.toThrow()
  })

  it('rejects permission subject.version that does not match requestHash', () => {
    const request = permissionRequest()
    const issues = validateApprovalRequest({
      ...request,
      subject: { ...request.subject, version: 'different-request-hash' },
    })
    expect(issues.map(issue => issue.code)).toContain('subject_mismatch')
  })

  it('rejects a task_execution payload planDigest that disagrees with the subject digest', () => {
    const request = taskRequest()
    const payload = request.payload as { proposalId: string; planDigest?: string }
    const issues = validateApprovalRequest({
      ...request,
      payload: { ...payload, planDigest: `sha256:${'9'.repeat(64)}` },
    })
    expect(issues.map(issue => issue.code)).toContain('subject_mismatch')
  })

  it('validates approval lifecycle before transcript projection', () => {
    const pending: ApprovalRecord = {
      request: taskRequest(),
      status: 'pending',
      updatedAt: 1000,
    }
    expect(validateApprovalRecordForWire(pending)).toEqual([])

    const invalidPending: ApprovalRecord = {
      ...pending,
      resolution: {
        approvalId: pending.request.approvalId,
        decision: 'approve',
        optionId: 'approve',
        resolvedBy: { kind: 'user', id: 'owner-1' },
        resolvedAt: 1000,
      },
    }
    expect(validateApprovalRecordForWire(invalidPending).map(issue => issue.code)).toContain('invalid_status')

    const approvedWithReject: ApprovalRecord = {
      ...pending,
      status: 'approved',
      resolution: {
        approvalId: pending.request.approvalId,
        decision: 'reject',
        optionId: 'reject',
        resolvedBy: { kind: 'user', id: 'owner-1' },
        resolvedAt: 1000,
      },
    }
    expect(validateApprovalRecordForWire(approvedWithReject).map(issue => issue.code)).toContain('invalid_status')
  })
})
