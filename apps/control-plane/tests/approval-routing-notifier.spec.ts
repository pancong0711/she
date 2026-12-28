import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentSessionRepository,
  InMemoryCommunicationRepository,
  InMemoryEventStore,
  SequentialIdGenerator,
  SystemClock,
} from '@she/control'
import type { ApprovalRequest, PermissionApprovalPayload } from '@she/approval'
import { queueCoordinatorApprovalNotice } from '../src/approval-routing-notifier.js'

function approvalRequest(): ApprovalRequest<'permission', PermissionApprovalPayload> {
  return {
    approvalId: 'approval-1',
    kind: 'permission',
    subject: { kind: 'permission', id: 'permission-1', version: 'hash-1' },
    context: {
      taskId: 'task-1',
      topicId: 'topic-1',
      teamGroupId: 'team-1',
      delegatedByAgentId: 'coordinator-1',
    },
    summary: 'Permission request: Bash',
    risk: 'medium',
    requestedBy: { kind: 'system', id: 'codex' },
    requestedAt: 1,
    expiresAt: 100,
    options: [
      { optionId: 'allow', effect: 'approve', scope: 'once', label: 'Allow' },
      { optionId: 'deny', effect: 'reject', scope: 'once', label: 'Deny' },
    ],
    payload: {
      permissionId: 'permission-1',
      requestHash: 'hash-1',
      agentId: 'worker-1',
      agentSessionId: 'worker-session-1',
      runtimeId: 'codex',
      toolName: 'Bash',
      action: { kind: 'shell', toolName: 'Bash', command: 'some-custom-command' },
      actionPreview: 'some-custom-command',
    },
    routing: {
      target: 'coordinator',
      reason: 'approval_grant_matched',
      coordinatorAgentId: 'coordinator-1',
      grantId: 'grant-1',
    },
  }
}

describe('queueCoordinatorApprovalNotice', () => {
  it('queues one durable inbox control message for the current Coordinator session', async () => {
    const communications = new InMemoryCommunicationRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const events = new InMemoryEventStore()
    await sessions.save({
      id: 'coordinator-session-1',
      topicId: 'topic-1',
      agentId: 'coordinator-1',
      adapterId: 'fake',
      workspaceKey: 'workspace',
      externalSessionId: 'external-1',
      state: 'idle',
      createdAt: 1,
      updatedAt: 2,
    })
    const deps = {
      communications,
      sessions,
      events,
      ids: new SequentialIdGenerator(),
      clock: new SystemClock(),
    }
    const queued = await queueCoordinatorApprovalNotice(deps, {
      task: { id: 'task-1', topicId: 'topic-1', createdByAgentSessionId: 'coordinator-session-1' },
      approvalId: 'approval-1',
      request: approvalRequest(),
      autoResolved: false,
    })
    expect(queued).toBe(true)
    const rows = await communications.list({ recipientAgentId: 'coordinator-1', limit: 10 })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      kind: 'system.notice',
      deliveryClass: 'inbox',
      state: 'queued',
      priority: 'high',
      recipient: { agentId: 'coordinator-1', sessionId: 'coordinator-session-1' },
      payload: { type: 'text' },
    })
    const payload = rows[0]?.payload
    expect(payload?.type).toBe('text')
    if (payload?.type === 'text') {
      expect(payload.text.length).toBeLessThanOrEqual(300)
      expect(payload.text).toContain('Decide via team_decide_permission')
      expect(payload.text).toContain('do not ask the Owner while the Team ApprovalGrant is valid')
    }
    const second = await queueCoordinatorApprovalNotice(deps, {
      task: { id: 'task-1', topicId: 'topic-1', createdByAgentSessionId: 'coordinator-session-1' },
      approvalId: 'approval-1',
      request: approvalRequest(),
      autoResolved: false,
    })
    expect(second).toBe(false)
    expect(await communications.list({ recipientAgentId: 'coordinator-1', limit: 10 })).toHaveLength(1)
  })

  it('does not queue for Owner-routed or auto-resolved approvals', async () => {
    const deps = {
      communications: new InMemoryCommunicationRepository(),
      sessions: new InMemoryAgentSessionRepository(),
      events: new InMemoryEventStore(),
      ids: new SequentialIdGenerator(),
      clock: new SystemClock(),
    }
    expect(await queueCoordinatorApprovalNotice(deps, {
      task: { id: 'task-1', topicId: 'topic-1' },
      approvalId: 'approval-1',
      request: { ...approvalRequest(), routing: { target: 'owner', reason: 'no_approval_grant' } },
      autoResolved: false,
    })).toBe(false)
    expect(await queueCoordinatorApprovalNotice(deps, {
      task: { id: 'task-1', topicId: 'topic-1' },
      approvalId: 'approval-1',
      request: approvalRequest(),
      autoResolved: true,
    })).toBe(false)
  })

  it('resolves the Coordinator Team session without matching task.topicId', async () => {
    const communications = new InMemoryCommunicationRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const events = new InMemoryEventStore()
    await sessions.save({
      id: 'coordinator-team-session',
      topicId: 'different-topic',
      agentId: 'coordinator-1',
      adapterId: 'fake',
      workspaceKey: 'workspace',
      state: 'idle',
      metadata: { teamGroupId: 'team-1' },
      createdAt: 3,
      updatedAt: 4,
    })
    const deps = {
      communications,
      sessions,
      events,
      ids: new SequentialIdGenerator(),
      clock: new SystemClock(),
      resolveTeamSession: async (teamGroupId: string, agentId: string) =>
        teamGroupId === 'team-1' && agentId === 'coordinator-1' ? 'coordinator-team-session' : undefined,
    }
    const queued = await queueCoordinatorApprovalNotice(deps, {
      task: { id: 'task-1', topicId: 'topic-1' },
      approvalId: 'approval-1',
      request: approvalRequest(),
      autoResolved: false,
    })
    expect(queued).toBe(true)
    const rows = await communications.list({ recipientAgentId: 'coordinator-1', limit: 10 })
    expect(rows[0]).toMatchObject({
      recipient: { agentId: 'coordinator-1', sessionId: 'coordinator-team-session' },
      correlation: { topicId: 'topic-1' },
    })
  })
})
