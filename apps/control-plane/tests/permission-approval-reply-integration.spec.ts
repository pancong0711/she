import { describe, expect, it } from 'vitest'
import { ApprovalKernel, ApprovalService, InMemoryApprovalStore } from '@she/approval'
import type { AgentAdapter } from '@she/agent-sdk'
import type { AgentSession } from '@she/core'
import { APPROVAL_WIRE_FIXTURES } from '@she/protocol'
import { approvalRecordToView } from '@she/control'
import { replyPermissionToRuntime } from '../src/permission-runtime-reply.js'

function session(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: 'agent-session-fixture-1',
    topicId: 'topic-fixture-1',
    agentId: 'worker-fixture-1',
    adapterId: 'qwen-code',
    workspaceKey: 'default',
    externalSessionId: 'qwen-external-session-1',
    state: 'busy',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

describe('permission approval runtime reply integration', () => {
  it('resolves through ApprovalService and replies to the runtime session', async () => {
    const calls: Array<{ sessionId: string; interactionId: string; answer: unknown }> = []
    const agent = {
      replyInteraction: async (sessionId: string, interactionId: string, answer: unknown) => {
        calls.push({ sessionId, interactionId, answer })
      },
    } as unknown as AgentAdapter
    const service = new ApprovalService({
      kernel: new ApprovalKernel({ clock: () => 1000, store: new InMemoryApprovalStore() }),
    })
    const created = await service.create(APPROVAL_WIRE_FIXTURES.permissionHighRisk.request as Parameters<ApprovalService['create']>[0])
    const result = await service.resolveWithReply(created.request.approvalId, {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
      expectedSubjectVersion: created.request.subject.version,
      ...(created.request.subject.digest === undefined ? {} : { expectedSubjectDigest: created.request.subject.digest }),
    }, async record => {
      await replyPermissionToRuntime(record, {
        sessions: { get: async () => session() },
        resolveAgent: async () => ({ agent }),
      })
    })
    expect(result.replied).toBe(true)
    expect(result.record.status).toBe('approved')
    expect(approvalRecordToView(result.record).status).toBe('approved')
    expect(calls).toEqual([{
      sessionId: 'qwen-external-session-1',
      interactionId: 'permission-fixture-1',
      answer: { optionId: 'allow' },
    }])
  })

  it('marks reply_failed instead of pretending the runtime received the decision', async () => {
    const agent = { replyInteraction: async () => undefined } as unknown as AgentAdapter
    const service = new ApprovalService({
      kernel: new ApprovalKernel({ clock: () => 1000, store: new InMemoryApprovalStore() }),
    })
    const created = await service.create(APPROVAL_WIRE_FIXTURES.permissionHighRisk.request as Parameters<ApprovalService['create']>[0])
    const result = await service.resolveWithReply(created.request.approvalId, {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
    }, async record => {
      await replyPermissionToRuntime(record, {
        sessions: { get: async () => undefined },
        resolveAgent: async () => ({ agent }),
      })
    })
    expect(result.replied).toBe(false)
    expect(result.error).toContain('agent session not found')
    expect(result.record.status).toBe('reply_failed')
    expect(result.record.resolution?.decision).toBe('approve')
  })
})
