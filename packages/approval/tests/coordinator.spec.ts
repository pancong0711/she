import { describe, expect, it } from 'vitest'
import { PermissionApprovalCoordinator, type PermissionApprovalRuntime } from '../src/coordinator.js'
import { ApprovalKernel, InMemoryApprovalStore } from '../src/kernel.js'
import type { QwenPermissionRequestInput } from '../src/qwen.js'

const options = [
  { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
]

function request(command: string | undefined, rawOptions = options): QwenPermissionRequestInput {
  return {
    requestId: `perm-${Math.random().toString(36).slice(2)}`,
    toolCall: {
      title: 'Bash',
      kind: 'execute',
      ...(command === undefined ? {} : { rawInput: { command } }),
    },
    options: rawOptions,
  }
}

function setup(runtime?: PermissionApprovalRuntime) {
  const replies: Array<{ approvalId: string; permissionId: string; optionId: string }> = []
  const kernel = new ApprovalKernel({ clock: () => 1_000, store: new InMemoryApprovalStore() })
  const coordinator = new PermissionApprovalCoordinator({
    kernel,
    runtime: runtime ?? {
      replyPermission: async input => { replies.push(input) },
    },
    now: () => 1_000,
    defaultExpiresInMs: 60_000,
  })
  return { coordinator, kernel, replies }
}

describe('PermissionApprovalCoordinator', () => {
  it('auto-approves a safe command and replies with the matching option', async () => {
    const { coordinator, replies } = setup()
    const handled = await coordinator.handleQwenPermission(request('ls -la'), {
      agentId: 'worker-1',
      agentSessionId: 'session-1',
      workspaceRoots: ['/workspace'],
    })
    expect(handled.outcome).toBe('auto_approved')
    expect(handled.record.status).toBe('approved')
    expect(replies).toHaveLength(1)
    expect(replies[0]).toMatchObject({ optionId: 'allow-once' })
  })

  it('auto-denies a critical command and replies with the reject option', async () => {
    const { coordinator, replies } = setup()
    const handled = await coordinator.handleQwenPermission(request('sudo rm -rf /'), {
      agentId: 'worker-1',
      agentSessionId: 'session-1',
      workspaceRoots: ['/workspace'],
    })
    expect(handled.outcome).toBe('auto_denied')
    expect(handled.record.status).toBe('denied')
    expect(replies[0]).toMatchObject({ optionId: 'reject-once' })
  })

  it('keeps ask decisions pending and replies only after resolution', async () => {
    const { coordinator, kernel, replies } = setup()
    const handled = await coordinator.handleQwenPermission(request('some-custom-command'), {
      agentId: 'worker-1',
      agentSessionId: 'session-1',
      workspaceRoots: ['/workspace'],
    })
    expect(handled.outcome).toBe('pending')
    expect(handled.record.status).toBe('pending')
    expect(replies).toHaveLength(0)
    const resolved = await coordinator.resolvePending({
      approvalId: handled.record.request.approvalId,
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
    })
    expect(resolved.status).toBe('approved')
    expect(replies).toHaveLength(1)
    expect((await kernel.get(handled.record.request.approvalId))?.status).toBe('approved')
  })

  it('fails closed when policy cannot map to an upstream option', async () => {
    const { coordinator, replies } = setup()
    const handled = await coordinator.handleQwenPermission(request('ls -la', [
      { optionId: 'opaque', name: 'Continue', kind: 'unknown_option' },
    ]), {
      agentId: 'worker-1',
      agentSessionId: 'session-1',
      workspaceRoots: ['/workspace'],
    })
    expect(handled.outcome).toBe('policy_unenforceable')
    expect(handled.record.status).toBe('cancelled')
    expect(replies).toHaveLength(0)
  })

  it('marks reply failures without pretending success', async () => {
    const { coordinator } = setup({
      replyPermission: async () => { throw new Error('runtime unavailable') },
    })
    const handled = await coordinator.handleQwenPermission(request('ls -la'), {
      agentId: 'worker-1',
      agentSessionId: 'session-1',
      workspaceRoots: ['/workspace'],
    })
    expect(handled.outcome).toBe('reply_failed')
    expect(handled.record.status).toBe('reply_failed')
    expect(handled.record.resolution?.decision).toBe('approve')
  })

  it('rejects permission requests without any reply options', async () => {
    const { coordinator } = setup()
    await expect(coordinator.handleQwenPermission(request('ls -la', []), {
      agentId: 'worker-1',
      agentSessionId: 'session-1',
      workspaceRoots: ['/workspace'],
    })).rejects.toMatchObject({ code: 'policy_unenforceable' })
  })
})
