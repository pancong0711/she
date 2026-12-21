import { describe, expect, it } from 'vitest'
import { ApprovalKernel, ApprovalService, InMemoryApprovalStore, PermissionPolicy } from '@she/approval'
import { buildGenericAcpPermissionEvent } from '@she/agent-runtime'
import { InMemoryEventStore, PermissionApprovalService, SequentialIdGenerator } from '@she/control'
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

  it('persists approval.requested for a generic ACP permission-request event', async () => {
    const { events, approvals } = await setup()
    const service = new PermissionApprovalService({
      approvals,
      clock: { now: () => 1000 },
      ids: new SequentialIdGenerator(),
      policy: new PermissionPolicy(),
    })
    const event = buildGenericAcpPermissionEvent({
      sessionId: 'runtime-session-1',
      interactionId: 'permission-acp-1',
      toolCall: {
        toolCallId: 'tool-1',
        name: 'Bash',
        title: 'python script.py',
        kind: 'execute',
        rawInput: { command: 'python script.py' },
      },
      options: [
        { optionId: 'allow-once', name: 'Yes', kind: 'allow_once' },
        { optionId: 'reject', name: 'No', kind: 'reject_once' },
      ],
      params: {},
    }, 'Claude')
    const result = await service.handlePermissionRequest({
      event,
      context: {
        agentId: 'sandbox-claude',
        agentSessionId: 'she-session-1',
        runtimeId: 'claude-code',
        taskId: 'task-1',
        topicId: 'topic-1',
      },
      reply: { replyPermission: async () => undefined },
      expiresAt: 2000,
    })
    expect(result.autoResolved).toBe(false)
    expect(result.approval.status).toBe('pending')
    const page = await events.readAfter(null)
    expect(page.events.map(item => item.event.type)).toEqual([
      'approval.requested',
      'approval.evaluated',
    ])
    expect(page.events[0]?.event).toMatchObject({
      aggregateType: 'approval',
      payload: {
        approvalId: result.approval.request.approvalId,
        kind: 'permission',
        taskId: 'task-1',
        topicId: 'topic-1',
        approval: {
          status: 'pending',
          request: {
            payload: {
              toolName: 'Bash',
              actionPreview: 'python script.py',
            },
          },
        },
      },
    })
  })
})
