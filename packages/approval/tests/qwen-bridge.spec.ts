import { describe, expect, it } from 'vitest'
import { ApprovalKernel, InMemoryApprovalStore } from '../src/kernel.js'
import { QwenPermissionApprovalBridge } from '../src/qwen-bridge.js'

const options = [
  { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
]

function permissionInput(command: string, requestId = 'permission-1') {
  return {
    requestId,
    toolCall: { title: 'Bash', kind: 'execute', rawInput: { command } },
    options,
  }
}

function setup() {
  const calls: Array<{ url: string; body: unknown }> = []
  const kernel = new ApprovalKernel({ clock: () => 1_000, store: new InMemoryApprovalStore() })
  const bridge = new QwenPermissionApprovalBridge({
    kernel,
    baseUrl: 'http://127.0.0.1:4170',
    now: () => 1_000,
    defaultExpiresInMs: 60_000,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) })
      return new Response('{}', { status: 200 })
    },
  })
  return { bridge, kernel, calls }
}

describe('QwenPermissionApprovalBridge', () => {
  it('auto-approves a safe command through the session-aware runtime', async () => {
    const { bridge, kernel, calls } = setup()
    const handled = await bridge.handlePermission(permissionInput('ls -la'), {
      runtimeSessionId: 'qwen-session-1',
      agentId: 'worker-1',
      agentSessionId: 'she-session-1',
      workspaceRoots: ['/workspace'],
      taskId: 'task-1',
      topicId: 'topic-1',
    })
    expect(handled.outcome).toBe('auto_approved')
    expect(handled.record.request.context).toEqual({ taskId: 'task-1', topicId: 'topic-1' })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('http://127.0.0.1:4170/session/qwen-session-1/permission/permission-1')
    expect(calls[0]?.body).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
    expect((await kernel.get(handled.record.request.approvalId))?.status).toBe('approved')
  })

  it('keeps ask decisions pending and resolves them later through the same session', async () => {
    const { bridge, calls } = setup()
    const handled = await bridge.handlePermission(permissionInput('some-custom-command', 'permission-2'), {
      runtimeSessionId: 'qwen-session-2',
      agentId: 'worker-1',
      agentSessionId: 'she-session-1',
      workspaceRoots: ['/workspace'],
    })
    expect(handled.outcome).toBe('pending')
    expect(calls).toHaveLength(0)

    const resolved = await bridge.resolvePending({
      runtimeSessionId: 'qwen-session-2',
      approvalId: handled.record.request.approvalId,
      decision: 'approve',
      resolvedBy: { kind: 'user', id: 'owner-1' },
      optionId: 'allow-once',
      reason: 'reviewed',
    })
    expect(resolved.status).toBe('approved')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toContain('/session/qwen-session-2/permission/permission-2')
  })

  it('rejects an empty runtime session id', async () => {
    const { bridge } = setup()
    await expect(bridge.handlePermission(permissionInput('ls'), {
      runtimeSessionId: ' ',
      agentId: 'worker-1',
      agentSessionId: 'she-session-1',
    })).rejects.toThrow()
  })
})
