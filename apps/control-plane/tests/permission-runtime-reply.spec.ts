import { describe, expect, it } from 'vitest'
import type { ApprovalRecord } from '@she/approval'
import type { AgentAdapter } from '@she/agent-sdk'
import type { AgentSession } from '@she/core'
import { replyPermissionCancellationToRuntime, replyPermissionToRuntime } from '../src/permission-runtime-reply.js'

const approval: ApprovalRecord = {
  request: {
    approvalId: 'approval-1',
    kind: 'permission',
    subject: { kind: 'permission', id: 'permission-1', version: 'hash-1' },
    summary: 'Allow network',
    risk: 'high',
    requestedBy: { kind: 'system', id: 'qwen-code-0' },
    requestedAt: 1,
    options: [
      { optionId: 'allow', effect: 'approve', scope: 'once', label: 'Allow' },
      { optionId: 'deny', effect: 'reject', scope: 'once', label: 'Deny' },
    ],
    payload: {
      permissionId: 'permission-1',
      requestHash: 'hash-1',
      agentId: 'agent-1',
      agentSessionId: 'session-1',
      runtimeId: 'qwen-code-0',
      toolName: 'Fetch',
      action: { kind: 'network', toolName: 'Fetch' },
      actionPreview: 'example.com',
    },
  },
  status: 'approved',
  updatedAt: 2,
  resolution: {
    approvalId: 'approval-1',
    decision: 'approve',
    optionId: 'allow',
    resolvedBy: { kind: 'user', id: 'owner-1' },
    resolvedAt: 2,
  },
}

function session(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: 'session-1',
    topicId: 'topic-1',
    agentId: 'agent-1',
    adapterId: 'qwen-code',
    workspaceKey: 'default',
    externalSessionId: 'external-session-1',
    state: 'busy',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

describe('replyPermissionToRuntime', () => {
  it('maps SHE agent session to the external runtime session and replies with the selected option', async () => {
    const calls: Array<{ sessionId: string; interactionId: string; answer: unknown }> = []
    const agent = {
      replyInteraction: async (sessionId: string, interactionId: string, answer: unknown) => {
        calls.push({ sessionId, interactionId, answer })
      },
    } as unknown as AgentAdapter
    const target = await replyPermissionToRuntime(approval, {
      sessions: { get: async () => session() },
      resolveAgent: async () => ({ agent }),
    })
    expect(target).toMatchObject({ permissionId: 'permission-1', optionId: 'allow' })
    expect(calls).toEqual([{
      sessionId: 'external-session-1',
      interactionId: 'permission-1',
      answer: { optionId: 'allow' },
    }])
  })

  it('fails closed when the session is missing, mismatched or has no external id', async () => {
    const agent = { replyInteraction: async () => undefined } as unknown as AgentAdapter
    const deps = {
      sessions: { get: async () => undefined },
      resolveAgent: async () => ({ agent }),
    }
    await expect(replyPermissionToRuntime(approval, deps)).rejects.toThrow('agent session not found')

    await expect(replyPermissionToRuntime(approval, {
      sessions: { get: async () => session({ agentId: 'other' }) },
      resolveAgent: async () => ({ agent }),
    })).rejects.toThrow('agent mismatch')

    await expect(replyPermissionToRuntime(approval, {
      sessions: { get: async () => session({ externalSessionId: undefined }) },
      resolveAgent: async () => ({ agent }),
    })).rejects.toThrow('no external session id')
  })

  it('rejects task_execution approvals because they have no runtime reply target', async () => {
    await expect(replyPermissionToRuntime({
      request: { ...approval.request, kind: 'task_execution', subject: { kind: 'task_proposal', id: 'proposal-1', version: 'plan-v1', digest: 'sha256:x' }, payload: { proposalId: 'proposal-1' } },
      status: 'approved',
      updatedAt: 2,
    }, {
      sessions: { get: async () => session() },
      resolveAgent: async () => ({ agent: { } as AgentAdapter }),
    })).rejects.toThrow('no runtime permission reply target')
  })

  it('replies cancel/reject when a pending permission approval expires', async () => {
    const calls: Array<{ sessionId: string; interactionId: string; answer: unknown }> = []
    const agent = {
      replyInteraction: async (sessionId: string, interactionId: string, answer: unknown) => {
        calls.push({ sessionId, interactionId, answer })
      },
    } as unknown as AgentAdapter
    const expired: ApprovalRecord = {
      ...approval,
      status: 'expired',
      updatedAt: 3,
      resolution: undefined,
    }
    delete (expired as { resolution?: unknown }).resolution
    const target = await replyPermissionCancellationToRuntime(expired, {
      sessions: { get: async () => session() },
      resolveAgent: async () => ({ agent }),
    })
    expect(target).toMatchObject({ permissionId: 'permission-1', optionId: 'deny', decision: 'reject' })
    expect(calls).toEqual([{
      sessionId: 'external-session-1',
      interactionId: 'permission-1',
      answer: { optionId: 'deny' },
    }])
  })

})
