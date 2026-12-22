import { describe, expect, it } from 'vitest'
import { ApprovalKernel, ApprovalService, InMemoryApprovalStore } from '@she/approval'
import { APPROVAL_WIRE_FIXTURES } from '@she/protocol'
import { approvalRecordToView } from '../src/approval-view.js'

describe('approvalRecordToView', () => {
  it('projects a validated pending task_execution record into AnyApprovalView', async () => {
    const kernel = new ApprovalKernel({ clock: () => 1000, store: new InMemoryApprovalStore() })
    const service = new ApprovalService({ kernel })
    const record = await service.create(APPROVAL_WIRE_FIXTURES.taskExecution.request as Parameters<ApprovalService['create']>[0])
    const view = approvalRecordToView(record)
    expect(view.request.kind).toBe('task_execution')
    expect(view.request.context).toEqual({ topicId: 'topic-fixture-1' })
    expect(view.status).toBe('pending')
    expect(view.resolution).toBeUndefined()
  })

  it('projects resolved permission records with their resolution', async () => {
    const kernel = new ApprovalKernel({ clock: () => 1000, store: new InMemoryApprovalStore() })
    const service = new ApprovalService({ kernel })
    const record = await service.create(APPROVAL_WIRE_FIXTURES.permissionHighRisk.request as Parameters<ApprovalService['create']>[0])
    const resolved = await service.resolve(record.request.approvalId, {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
      expectedSubjectVersion: record.request.subject.version,
      expectedSubjectDigest: record.request.subject.digest,
    })
    const view = approvalRecordToView(resolved)
    expect(view.request.kind).toBe('permission')
    expect(view.status).toBe('approved')
    expect(view.resolution).toMatchObject({
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
    })
  })

  it('rejects inconsistent records before they reach the wire', async () => {
    const kernel = new ApprovalKernel({ clock: () => 1000, store: new InMemoryApprovalStore() })
    const service = new ApprovalService({ kernel })
    const record = await service.create(APPROVAL_WIRE_FIXTURES.permissionHighRisk.request as Parameters<ApprovalService['create']>[0])
    expect(() => approvalRecordToView({
      ...record,
      request: {
        ...record.request,
        subject: { ...record.request.subject, version: 'wrong-hash' },
      },
    })).toThrow()
  })

  it('projects durable routing decisions for PWA and connector guidance', async () => {
    const kernel = new ApprovalKernel({ clock: () => 1000, store: new InMemoryApprovalStore() })
    const service = new ApprovalService({ kernel })
    const fixture = APPROVAL_WIRE_FIXTURES.permissionHighRisk.request as Parameters<ApprovalService['create']>[0]
    const record = await service.create({
      ...fixture,
      routing: {
        target: 'owner',
        reason: 'risk_not_allowed',
        detail: 'Risk high exceeds grant maximum medium.',
      },
    })
    expect(approvalRecordToView(record).request.routing).toEqual({
      target: 'owner',
      reason: 'risk_not_allowed',
      detail: 'Risk high exceeds grant maximum medium.',
    })
  })

})
