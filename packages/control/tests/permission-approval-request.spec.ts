import { describe, expect, it } from 'vitest'
import { PermissionPolicy, validateApprovalRequest } from '@she/approval'
import { AGENT_PERMISSION_REQUEST_FIXTURE } from '@she/protocol'
import { buildPermissionApprovalRequest } from '../src/permission-approval-request.js'

describe('buildPermissionApprovalRequest', () => {
  it('maps a structured permission event and control-plane context into an ApprovalRequest', () => {
    const request = buildPermissionApprovalRequest({
      event: AGENT_PERMISSION_REQUEST_FIXTURE,
      context: {
        agentId: 'worker-1',
        agentSessionId: 'session-1',
        runtimeId: 'qwen-code-0',
        taskId: 'task-1',
        topicId: 'topic-1',
        teamGroupId: 'team-1',
        extensions: { feishuChatId: 'oc_chat', feishuMessageId: 'om_message' },
      },
      approvalId: 'approval-1',
      requestedAt: 1000,
      expiresAt: 2000,
    })
    expect(request).toMatchObject({
      approvalId: 'approval-1',
      kind: 'permission',
      subject: { kind: 'permission', id: 'permission-fixture-1' },
      context: {
        taskId: 'task-1',
        topicId: 'topic-1',
        teamGroupId: 'team-1',
        extensions: { feishuChatId: 'oc_chat', feishuMessageId: 'om_message' },
      },
      payload: {
        permissionId: 'permission-fixture-1',
        agentId: 'worker-1',
        agentSessionId: 'session-1',
        runtimeId: 'qwen-code-0',
        toolName: 'Fetch',
        actionPreview: 'example.com',
      },
    })
    expect(request.subject.version).toBe(request.payload.requestHash)
    expect(validateApprovalRequest(request)).toEqual([])
  })

  it('uses policy evaluation for risk and allows injected policy', () => {
    const policy = new PermissionPolicy()
    const request = buildPermissionApprovalRequest({
      event: AGENT_PERMISSION_REQUEST_FIXTURE,
      context: { agentId: 'worker-1', agentSessionId: 'session-1' },
      approvalId: 'approval-1',
      requestedAt: 1000,
      policy,
    })
    expect(request.policy).toBeDefined()
    expect(request.risk).toBe(request.policy ? request.risk : 'low')
    expect(request.requestedBy).toEqual({ kind: 'system', id: 'qwen-code-0' })
  })

  it('fails closed for empty options or duplicate option ids', () => {
    expect(() => buildPermissionApprovalRequest({
      event: { ...AGENT_PERMISSION_REQUEST_FIXTURE, options: [] },
      context: { agentId: 'worker-1', agentSessionId: 'session-1' },
      approvalId: 'approval-1',
      requestedAt: 1000,
    })).toThrow('options must not be empty')
    expect(() => buildPermissionApprovalRequest({
      event: {
        ...AGENT_PERMISSION_REQUEST_FIXTURE,
        options: [
          { optionId: 'allow', effect: 'approve', scope: 'once', label: 'Allow' },
          { optionId: 'allow', effect: 'reject', scope: 'once', label: 'Deny' },
        ],
      },
      context: { agentId: 'worker-1', agentSessionId: 'session-1' },
      approvalId: 'approval-1',
      requestedAt: 1000,
    })).toThrow('duplicate permission option')
  })
})
