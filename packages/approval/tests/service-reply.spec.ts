import { describe, expect, it } from 'vitest'
import { ApprovalKernel, InMemoryApprovalStore } from '../src/kernel.js'
import { permissionReplyTarget } from '../src/permission-reply.js'
import { ApprovalService } from '../src/service.js'
import type { ApprovalRequest } from '../src/types.js'

function request(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    approvalId: 'approval-1',
    kind: 'permission',
    subject: { kind: 'permission', id: 'perm-1', version: 'hash-1' },
    context: { taskId: 'task-1' },
    summary: 'Run a tool',
    risk: 'medium',
    requestedBy: { kind: 'system', id: 'qwen-code-0' },
    requestedAt: 1_000,
    options: [
      { optionId: 'allow-once', effect: 'approve', scope: 'once', label: 'Allow once' },
      { optionId: 'reject-once', effect: 'reject', scope: 'once', label: 'Reject' },
    ],
    payload: {
      permissionId: 'perm-1',
      requestHash: 'hash-1',
      agentId: 'worker-1',
      agentSessionId: 'session-1',
      runtimeId: 'qwen-code-0',
      toolName: 'Bash',
      action: { kind: 'shell', toolName: 'Bash', command: 'ls' },
      actionPreview: 'ls',
    },
    ...overrides,
  }
}

function setup() {
  const kernel = new ApprovalKernel({ clock: () => 2_000, store: new InMemoryApprovalStore() })
  return { service: new ApprovalService({ kernel }), kernel }
}

describe('ApprovalService reply handling', () => {
  it('delivers the selected option after resolving', async () => {
    const { service } = setup()
    await service.create(request())
    const delivered: string[] = []
    const result = await service.resolveWithReply('approval-1', {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
    }, async record => {
      delivered.push(record.resolution?.optionId ?? '')
    })
    expect(result.replied).toBe(true)
    expect(result.record.status).toBe('approved')
    expect(delivered).toEqual(['allow-once'])
    expect(permissionReplyTarget(result.record)).toEqual({
      approvalId: 'approval-1',
      agentSessionId: 'session-1',
      agentId: 'worker-1',
      runtimeId: 'qwen-code-0',
      permissionId: 'perm-1',
      optionId: 'allow-once',
      decision: 'approve',
    })
  })

  it('notifies the control-path observer after resolution and before runtime reply', async () => {
    const kernel = new ApprovalKernel({ clock: () => 2_000, store: new InMemoryApprovalStore() })
    const order: string[] = []
    const service = new ApprovalService({
      kernel,
      onSettled: (record, outcome) => {
        order.push(`${outcome}:${record.status}`)
      },
    })
    await service.create(request())
    await service.resolveWithReply('approval-1', {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
    }, async () => { order.push('reply') })
    expect(order).toEqual(['resolved:approved', 'reply'])
  })

  it('does not expose a runtime reply target for task execution approvals', async () => {
    const { service } = setup()
    await service.create(request({
      kind: 'task_execution',
      subject: { kind: 'task_proposal', id: 'proposal-1', version: 'plan-v1', digest: 'sha256:p1' },
      payload: { proposalId: 'proposal-1' },
    }))
    const result = await service.resolveWithReply('approval-1', {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
    }, async () => undefined)
    expect(permissionReplyTarget(result.record)).toBeUndefined()
  })

  it('marks reply_failed when runtime delivery fails', async () => {
    const { service } = setup()
    await service.create(request())
    const result = await service.resolveWithReply('approval-1', {
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
    }, async () => { throw new Error('runtime unavailable') })
    expect(result.replied).toBe(false)
    expect(result.error).toBe('runtime unavailable')
    expect(result.record.status).toBe('reply_failed')
    expect(result.record.resolution?.decision).toBe('approve')
  })

  it('rejects with the reject option and delivers it', async () => {
    const { service } = setup()
    await service.create(request())
    const delivered: string[] = []
    const result = await service.rejectWithReply('approval-1', {
      by: { kind: 'user', id: 'owner-1' },
      reason: 'not needed',
    }, async record => {
      delivered.push(record.resolution?.optionId ?? '')
    })
    expect(result.replied).toBe(true)
    expect(result.record.status).toBe('denied')
    expect(delivered).toEqual(['reject-once'])
  })

  it('cancels without claiming delivery when no reject/cancel option exists', async () => {
    const { service } = setup()
    await service.create(request({
      options: [{ optionId: 'allow-only', effect: 'approve', scope: 'once', label: 'Allow' }],
    }))
    const result = await service.rejectWithReply('approval-1', {
      by: { kind: 'system', id: 'task-runner' },
      reason: 'task cancelled',
    }, async () => { throw new Error('should not be called') })
    expect(result.replied).toBe(false)
    expect(result.record.status).toBe('cancelled')
  })
})
