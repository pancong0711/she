import { describe, expect, it } from 'vitest'
import { ApprovalKernel, ApprovalService, InMemoryApprovalStore } from '@she/approval'
import { InMemoryEventStore, SequentialIdGenerator } from '@she/control'
import { APPROVAL_WIRE_FIXTURES } from '@she/protocol'
import { createApprovalEventSink } from '../src/approval-event-sink.js'

async function setup() {
  const events = new InMemoryEventStore()
  const ids = new SequentialIdGenerator()
  const store = new InMemoryApprovalStore()
  const sink = createApprovalEventSink({
    events,
    ids,
    getApproval: async approvalId => await store.get(approvalId),
  })
  const kernel = new ApprovalKernel({ clock: () => 1000, store, onEvent: sink })
  const approvals = new ApprovalService({ kernel })
  return { events, approvals }
}

describe('approval event sink', () => {
  it('persists approval.requested and approval.resolved domain events', async () => {
    const { events, approvals } = await setup()
    const created = await approvals.create(APPROVAL_WIRE_FIXTURES.taskExecution.request as Parameters<ApprovalService['create']>[0])
    await approvals.resolve(created.request.approvalId, {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
      expectedSubjectVersion: created.request.subject.version,
      ...(created.request.subject.digest === undefined ? {} : { expectedSubjectDigest: created.request.subject.digest }),
    })
    const page = await events.readAfter(null)
    expect(page.events.map(item => item.event.type)).toEqual([
      'approval.requested',
      'approval.resolved',
    ])
    expect(page.events[0]?.event).toMatchObject({
      aggregateType: 'approval',
      payload: {
        approvalId: created.request.approvalId,
        kind: 'task_execution',
        topicId: 'topic-fixture-1',
        approval: { status: 'pending' },
      },
    })
  })

  it('persists reply_failed after a runtime reply failure', async () => {
    const { events, approvals } = await setup()
    const created = await approvals.create(APPROVAL_WIRE_FIXTURES.permissionHighRisk.request as Parameters<ApprovalService['create']>[0])
    const result = await approvals.resolveWithReply(created.request.approvalId, {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
    }, async () => {
      throw new Error('runtime reply failed')
    })
    expect(result.replied).toBe(false)
    const page = await events.readAfter(null)
    expect(page.events.map(item => item.event.type)).toEqual([
      'approval.requested',
      'approval.evaluated',
      'approval.resolved',
      'approval.reply_failed',
    ])
    expect(page.events.at(-1)?.event).toMatchObject({
      payload: { approval: { status: 'reply_failed' } },
    })
  })
})
