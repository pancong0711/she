import { describe, expect, it } from 'vitest'
import {
  ApprovalKernel,
  ApprovalService,
  InMemoryApprovalStore,
  PermissionPolicy,
  type PermissionApprovalRuntime,
} from '@she/approval'
import type { AgentPermissionRequestEvent } from '@she/protocol'
import {
  PermissionApprovalService,
  SequentialIdGenerator,
} from '../src/index.js'

function permissionEvent(toolName: string, action: AgentPermissionRequestEvent['action']): AgentPermissionRequestEvent {
  return {
    kind: 'permission-request',
    requestId: `permission-${toolName}`,
    toolName,
    runtimeId: 'qwen-code-0',
    action,
    options: [
      { optionId: 'allow', effect: 'approve', scope: 'once', label: 'Allow' },
      { optionId: 'deny', effect: 'reject', scope: 'once', label: 'Deny' },
    ],
  }
}

function setup() {
  const kernel = new ApprovalKernel({ clock: () => 100, store: new InMemoryApprovalStore() })
  const approvals = new ApprovalService({ kernel })
  return {
    approvals,
    service: new PermissionApprovalService({
      approvals,
      clock: { now: () => 100 },
      ids: new SequentialIdGenerator(),
      policy: new PermissionPolicy(),
    }),
  }
}

function runtime(calls: Array<{ permissionId: string; optionId: string }>): PermissionApprovalRuntime {
  return {
    replyPermission: async input => {
      calls.push({ permissionId: input.permissionId, optionId: input.optionId })
    },
  }
}

describe('PermissionApprovalService', () => {
  it('auto-allows a safe read-only shell request and replies to the runtime', async () => {
    const { service } = setup()
    const calls: Array<{ permissionId: string; optionId: string }> = []
    const result = await service.handlePermissionRequest({
      event: permissionEvent('Bash', { kind: 'shell', toolName: 'Bash', command: 'ls' }),
      context: { agentId: 'worker-1', agentSessionId: 'session-1', taskId: 'task-1', topicId: 'topic-1' },
      reply: runtime(calls),
    })
    expect(result.autoResolved).toBe(true)
    expect(result.replied).toBe(true)
    expect(result.approval.status).toBe('approved')
    expect(calls).toEqual([{ permissionId: 'permission-Bash', optionId: 'allow' }])
  })

  it('auto-denies a critical command and replies with the reject option', async () => {
    const { service } = setup()
    const calls: Array<{ permissionId: string; optionId: string }> = []
    const result = await service.handlePermissionRequest({
      event: permissionEvent('Bash', { kind: 'shell', toolName: 'Bash', command: 'sudo rm -rf /' }),
      context: { agentId: 'worker-1', agentSessionId: 'session-1' },
      reply: runtime(calls),
    })
    expect(result.autoResolved).toBe(true)
    expect(result.replied).toBe(true)
    expect(result.approval.status).toBe('denied')
    expect(calls[0]?.optionId).toBe('deny')
  })

  it('leaves unknown/network requests pending for user approval without replying early', async () => {
    const { service } = setup()
    const calls: Array<{ permissionId: string; optionId: string }> = []
    const result = await service.handlePermissionRequest({
      event: permissionEvent('MysteryTool', { kind: 'unknown', toolName: 'MysteryTool' }),
      context: { agentId: 'worker-1', agentSessionId: 'session-1' },
      reply: runtime(calls),
    })
    expect(result.autoResolved).toBe(false)
    expect(result.approval.status).toBe('pending')
    expect(calls).toEqual([])
  })

  it('auto-allows trusted she_team MCP permission requests without user approval', async () => {
    const { service } = setup()
    const calls: Array<{ permissionId: string; optionId: string }> = []
    const result = await service.handlePermissionRequest({
      event: permissionEvent('MCP tool call approval', {
        kind: 'mcp-tool',
        toolName: 'mcp__she_team__team_context',
        mcpServer: 'she_team',
        mcpTool: 'team_context',
      }),
      context: { agentId: 'worker-1', agentSessionId: 'session-1' },
      reply: runtime(calls),
    })
    expect(result.autoResolved).toBe(true)
    expect(result.approval.status).toBe('approved')
    expect(result.request.policy).toMatchObject({ decision: 'allow', ruleId: 'permission.allow.team-mcp' })
    expect(result.request.routing).toMatchObject({ target: 'policy', reason: 'permission.allow.team-mcp' })
    expect(calls).toEqual([{ permissionId: 'permission-MCP tool call approval', optionId: 'allow' }])
  })

  it('persists coordinator/owner routing decisions supplied by the host', async () => {
    const kernel = new ApprovalKernel({ clock: () => 100, store: new InMemoryApprovalStore() })
    const approvals = new ApprovalService({ kernel })
    const service = new PermissionApprovalService({
      approvals,
      clock: { now: () => 100 },
      ids: new SequentialIdGenerator(),
      policy: new PermissionPolicy(),
      resolveRouting: () => ({
        target: 'coordinator',
        reason: 'approval_grant_matched',
        coordinatorAgentId: 'coordinator-1',
        grantId: 'grant-1',
      }),
    })
    const result = await service.handlePermissionRequest({
      event: permissionEvent('Bash', { kind: 'shell', toolName: 'Bash', command: 'some-custom-command' }),
      context: {
        agentId: 'worker-1',
        agentSessionId: 'session-1',
        teamGroupId: 'team-1',
        delegatedByAgentId: 'coordinator-1',
      },
      reply: runtime([]),
    })
    expect(result.autoResolved).toBe(false)
    expect(result.request.routing).toEqual({
      target: 'coordinator',
      reason: 'approval_grant_matched',
      coordinatorAgentId: 'coordinator-1',
      grantId: 'grant-1',
    })
    expect((await approvals.get(result.approval.request.approvalId))?.request.routing).toEqual(result.request.routing)
  })

})
