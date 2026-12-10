import { describe, expect, it } from 'vitest'
import { callbackPermissionApprovalRuntime } from '../src/callback-runtime.js'
import { PermissionApprovalCoordinator } from '../src/coordinator.js'
import { ApprovalKernel, InMemoryApprovalStore } from '../src/kernel.js'

describe('callbackPermissionApprovalRuntime', () => {
  it('lets a host own the runtime reply path for auto-approved permissions', async () => {
    const replies: Array<{ approvalId: string; permissionId: string; optionId: string }> = []
    const kernel = new ApprovalKernel({ clock: () => 1_000, store: new InMemoryApprovalStore() })
    const coordinator = new PermissionApprovalCoordinator({
      kernel,
      runtime: callbackPermissionApprovalRuntime(async input => { replies.push(input) }),
      now: () => 1_000,
    })
    const handled = await coordinator.handleQwenPermission({
      requestId: 'permission-1',
      toolCall: { title: 'Bash', kind: 'execute', rawInput: { command: 'ls -la' } },
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
    }, {
      agentId: 'worker-1',
      agentSessionId: 'session-1',
      workspaceRoots: ['/workspace'],
    })
    expect(handled.outcome).toBe('auto_approved')
    expect(replies).toEqual([{
      approvalId: 'qwen:permission-1',
      permissionId: 'permission-1',
      optionId: 'allow-once',
    }])
  })
})
