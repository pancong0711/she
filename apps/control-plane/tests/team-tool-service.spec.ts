import { describe, expect, it } from 'vitest'
import { ApprovalDecisionAuthorizer, ApprovalKernel, ApprovalService, InMemoryApprovalGrantStore, InMemoryApprovalStore } from '@she/approval'
import {
  InMemoryAgentGroupRepository,
  InMemoryAgentSessionRepository,
  InMemoryArtifactRepository,
  InMemoryCommunicationRepository,
  InMemoryConversationBindingRepository,
  InMemoryEventStore,
  InMemoryLeaseRepository,
  InMemoryTaskRepository,
  InMemoryTaskRequestStore,
  InMemoryTeamFederationLinkRepository,
  InMemoryTopicRepository,
  SequentialIdGenerator,
  TaskService,
  TopicManagementService,
  approvalRecordToView,
} from '@she/control'
import type { AgentInstanceView, TeamToolActorContext } from '@she/protocol'
import { PERMISSION_APPROVAL_FIXTURE } from '@she/protocol'
import { CoordinationService } from '../src/coordination-service.js'
import { FederationService } from '../src/federation-service.js'
import { TaskLifecycleService } from '../src/task-lifecycle-service.js'
import { TaskSubmissionService } from '../src/task-submission-service.js'
import { TeamToolService } from '../src/team-tool-service.js'

const secretary: AgentInstanceView = {
  id: 'secretary-a', displayName: 'Secretary A', kind: 'dsh', adapterId: 'dsh', runtime: 'sandbox',
  sandboxName: 'sbx-secretary-a', health: 'healthy', enabled: true, agentRole: 'secretary', capabilities: ['agent.prompt'],
}
const secretaryB: AgentInstanceView = {
  id: 'secretary-b', displayName: 'Secretary B', kind: 'dsh', adapterId: 'dsh', runtime: 'sandbox',
  sandboxName: 'sbx-secretary-b', health: 'healthy', enabled: true, agentRole: 'secretary', capabilities: ['agent.prompt'],
}
const workerA: AgentInstanceView = {
  id: 'worker-a', displayName: 'Worker A', kind: 'qoder', adapterId: 'qoder', runtime: 'sandbox',
  sandboxName: 'sbx-worker-a', health: 'healthy', enabled: true, agentRole: 'worker', capabilities: ['agent.prompt'],
}
const workerB: AgentInstanceView = {
  id: 'worker-b', displayName: 'Worker B', kind: 'qoder', adapterId: 'qoder', runtime: 'sandbox',
  sandboxName: 'sbx-worker-b', health: 'healthy', enabled: true, agentRole: 'worker', capabilities: ['agent.prompt'],
}
const workerOffline: AgentInstanceView = {
  id: 'worker-offline', displayName: 'Worker Offline', kind: 'qoder', adapterId: 'qoder', runtime: 'sandbox',
  sandboxName: 'sbx-worker-offline', health: 'healthy', enabled: true, agentRole: 'worker', capabilities: ['agent.prompt'],
}

function actor(
  agentId: string,
  requestId: string,
  extra: { readonly taskId?: string; readonly topicId?: string } = {},
): TeamToolActorContext {
  return {
    requestId,
    agentId,
    sessionId: `session-${agentId}`,
    promptId: `prompt-${requestId}`,
    ...extra,
  }
}

async function setup(limits?: { readonly maxMessagesPerMinute?: number; readonly maxTextBytes?: number; readonly maxWorkers?: number }) {
  const groups = new InMemoryAgentGroupRepository()
  const sessions = new InMemoryAgentSessionRepository()
  const communications = new InMemoryCommunicationRepository()
  const federationLinks = new InMemoryTeamFederationLinkRepository()
  const events = new InMemoryEventStore()
  const ids = new SequentialIdGenerator()
  const topics = new InMemoryTopicRepository()
  const tasks = new InMemoryTaskRepository()
  const artifacts = new InMemoryArtifactRepository()
  const requests = new InMemoryTaskRequestStore()
  const leases = new InMemoryLeaseRepository()
  const bindings = new InMemoryConversationBindingRepository()
  let now = 1_000
  await topics.save({
    id: 'topic-alpha', conversationKey: 'pwa:team-alpha', displayNo: '1', title: 'Team Alpha',
    workspaceKey: 'workspace', status: 'active', activeTaskId: null,
    createdAt: 1_000, updatedAt: 1_000, lastActiveAt: 1_000,
  })
  const agents = new Map([secretary, secretaryB, workerA, workerB, workerOffline].map(agent => [agent.id, agent]))
  await groups.save({
    id: 'team-alpha', schema: 1, name: 'Team Alpha', kind: 'team', scope: { kind: 'owner' },
    visibility: 'private', capabilities: ['coordination.notice'], enabled: true, topicId: 'topic-alpha',
    createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
  })
  for (const [index, agentId] of [secretary.id, workerA.id, workerB.id, workerOffline.id].entries()) {
    await groups.saveMember({ groupId: 'team-alpha', agentId, enabled: true, addedBy: 'owner', addedAt: 1_001 + index })
    if (agentId === workerOffline.id) continue
    await sessions.save({
      id: `session-${agentId}`, topicId: 'topic-alpha', agentId, adapterId: 'fake', workspaceKey: 'workspace',
      externalSessionId: `external-${agentId}`, state: 'idle', createdAt: 1_000, updatedAt: 1_000,
    })
  }
  const coordinations = new CoordinationService({
    clock: { now: () => now },
    ids,
    groups,
    sessions,
    communications,
    events,
    getAgent: async agentId => agents.get(agentId),
  })
  const federation = new FederationService({
    clock: { now: () => now },
    ids,
    groups,
    links: federationLinks,
    sessions,
    communications,
    events,
    getAgent: async agentId => agents.get(agentId),
  })
  const commands = new TaskService({ clock: { now: () => now }, ids, topics, tasks, artifacts, requests, events })
  const topicManagement = new TopicManagementService({
    clock: { now: () => now }, ids, topics, tasks, bindings, sessions, events,
  })
  const taskSubmission = new TaskSubmissionService({
    commands,
    topics,
    tasks,
    sessions,
    topicManagement,
    getAgent: async agentId => agents.get(agentId),
    now: () => now,
    communications,
    ids,
    events,
  })
  const taskLifecycle = new TaskLifecycleService({
    commands,
    taskSubmission,
    topics,
    tasks,
    sessions,
    artifacts,
    leases,
    requests,
    events,
    communications,
    ids,
    clock: { now: () => now },
  })
  const approvals = new ApprovalService({
    kernel: new ApprovalKernel({ clock: () => now, store: new InMemoryApprovalStore() }),
  })
  const approvalGrants = new InMemoryApprovalGrantStore()
  const approvalAuthorizer = new ApprovalDecisionAuthorizer({ grants: approvalGrants, clock: { now: () => now } })
  let repliedPermission = 0
  const service = new TeamToolService({
    clock: { now: () => now },
    ids,
    groups,
    sessions,
    communications,
    coordinations,
    federation,
    tasks,
    taskSubmission,
    taskLifecycle,
    events,
    getAgent: async agentId => agents.get(agentId),
    approvals,
    approvalGrants,
    approvalAuthorizer,
    resolvePermissionApproval: async input => {
      const record = await approvals.get(input.approvalId)
      if (record === undefined) throw new Error('missing approval')
      const result = await approvals.resolveWithReply(input.approvalId, {
        decision: input.decision,
        optionId: input.optionId,
        resolvedBy: input.principal,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
        expectedSubjectVersion: record.request.subject.version,
        ...(record.request.subject.digest === undefined ? {} : { expectedSubjectDigest: record.request.subject.digest }),
      }, async () => { repliedPermission += 1 })
      return approvalRecordToView(result.record)
    },
    ...(limits === undefined ? {} : { limits }),
  })
  return {
    service, groups, communications, events, tasks, taskSubmission, federation, federationLinks, sessions, topics, approvals, approvalGrants,
    repliedPermission: () => repliedPermission,
    advance: (ms: number) => { now += ms },
  }
}

describe('TeamToolService', () => {
  it('exposes team context and member capabilities scoped to the actor', async () => {
    const { service } = await setup()
    const context = await service.execute('team_context', actor(workerA.id, 'tool-context'), {}) as {
      self: { role: string }
      teams: readonly { teamId: string; role: string; memberCount: number; allowedActions: readonly string[] }[]
    }
    expect(context).toMatchObject({
      self: { role: 'worker' },
      teams: [{
        teamId: 'team-alpha',
        role: 'worker',
        memberCount: 4,
        allowedActions: expect.arrayContaining(['send_to_secretary', 'reply_message']),
      }],
    })
    const members = await service.execute('team_list_members', actor(secretary.id, 'tool-members'), { teamId: 'team-alpha' }) as {
      members: readonly { agentId: string; role: string; hasActiveSession: boolean }[]
    }
    expect(members.members).toHaveLength(4)
    expect(members.members.find(member => member.agentId === workerA.id)).toMatchObject({
      role: 'worker', hasActiveSession: true,
    })
  })

  it('sends Secretary to all workers and keeps per-recipient delivery results', async () => {
    const { service, communications } = await setup()
    const result = await service.execute('team_send_message', actor(secretary.id, 'tool-send-all'), {
      teamId: 'team-alpha',
      recipient: { kind: 'workers' },
      kind: 'coordination.request',
      text: 'Please prepare status updates.',
    }) as { messages: readonly { id: string; recipientAgentId: string }[]; skipped: readonly unknown[] }
    expect(result.messages.map(message => message.recipientAgentId).sort()).toEqual([workerA.id, workerB.id, workerOffline.id])
    expect(result.skipped).toEqual([])
    const stored = await communications.list({ recipientGroupId: 'team-alpha', limit: 10 })
    expect(stored).toHaveLength(3)
    expect(stored.find(message => message.recipient.agentId === workerOffline.id)).toMatchObject({ state: 'deferred' })
    expect(stored.every(message => message.correlation.threadId === 'coordination:tool-send-all')).toBe(true)
  })

  it('defers delivery instead of failing when a direct recipient has no active session', async () => {
    const { service } = await setup()
    const result = await service.execute('team_send_message', actor(secretary.id, 'tool-send-offline'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: workerOffline.id },
      kind: 'coordination.notice',
      text: 'Please report when online.',
    }) as { messages: readonly unknown[]; skipped: readonly { agentId: string; reason: string }[] }
    expect(result.skipped).toEqual([])
    expect(result.messages).toMatchObject([{ recipientAgentId: workerOffline.id, state: 'deferred' }])
  })

  it('enforces worker recipient boundaries and replies to the original sender thread', async () => {
    const { service, communications } = await setup()
    await expect(service.execute('team_send_message', actor(workerA.id, 'tool-worker-worker'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: workerB.id },
      kind: 'coordination.notice',
      text: 'not allowed',
    })).rejects.toMatchObject({ code: 'conflict' })
    await expect(service.execute('team_send_message', actor(workerA.id, 'tool-worker-all'), {
      teamId: 'team-alpha',
      recipient: { kind: 'workers' },
      kind: 'coordination.notice',
      text: 'not allowed',
    })).rejects.toMatchObject({ code: 'conflict' })

    const request = await service.execute('team_send_message', actor(secretary.id, 'tool-root-request'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: workerA.id },
      kind: 'coordination.request',
      text: 'Please report status.',
    }) as { messages: readonly { id: string }[] }
    const parentId = request.messages[0]!.id
    const reply = await service.execute('team_reply_message', actor(workerA.id, 'tool-reply'), {
      messageId: parentId,
      text: 'Status is green.',
    }) as { messages: readonly { id: string; threadId?: string; parentMessageId?: string; kind: string }[] }
    expect(reply.messages[0]).toMatchObject({
      threadId: 'coordination:tool-root-request',
      parentMessageId: parentId,
      kind: 'coordination.response',
    })
    expect((await communications.get(reply.messages[0]!.id))?.recipient.agentId).toBe(secretary.id)
  })

  it('limits reads to messages the actor sent or received', async () => {
    const { service } = await setup()
    const request = await service.execute('team_send_message', actor(secretary.id, 'tool-private-request'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: workerB.id },
      kind: 'coordination.notice',
      text: 'Only for Worker B.',
    }) as { messages: readonly { id: string }[] }
    const messageId = request.messages[0]!.id
    await expect(service.execute('team_get_message', actor(workerA.id, 'tool-private-get'), { messageId }))
      .rejects.toMatchObject({ code: 'conflict' })
    const inbox = await service.execute('team_list_messages', actor(workerB.id, 'tool-private-list'), {
      teamId: 'team-alpha', direction: 'inbox',
    }) as { messages: readonly { id: string }[] }
    expect(inbox.messages.map(message => message.id)).toContain(messageId)
    const detail = await service.execute('team_get_message', actor(workerB.id, 'tool-private-detail'), { messageId }) as { teamId: string; id: string }
    expect(detail).toMatchObject({ id: messageId, teamId: 'team-alpha' })
  })

  it('enforces text, fanout and per-minute message limits', async () => {
    const { service, advance } = await setup({ maxMessagesPerMinute: 2, maxTextBytes: 16, maxWorkers: 2 })
    await expect(service.execute('team_send_message', actor(secretary.id, 'tool-too-large'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: workerA.id },
      kind: 'coordination.notice',
      text: 'this message is definitely too large',
    })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.execute('team_send_message', actor(secretary.id, 'tool-too-many-workers'), {
      teamId: 'team-alpha',
      recipient: { kind: 'workers' },
      kind: 'coordination.notice',
      text: 'fanout',
    })).rejects.toMatchObject({ code: 'conflict' })

    await service.execute('team_send_message', actor(secretary.id, 'tool-rate-1'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: workerA.id },
      kind: 'coordination.notice',
      text: 'one',
    })
    await service.execute('team_send_message', actor(secretary.id, 'tool-rate-2'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: workerB.id },
      kind: 'coordination.notice',
      text: 'two',
    })
    await expect(service.execute('team_send_message', actor(secretary.id, 'tool-rate-3'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: workerA.id },
      kind: 'coordination.notice',
      text: 'three',
    })).rejects.toMatchObject({ code: 'conflict' })
    advance(60_001)
    await expect(service.execute('team_send_message', actor(secretary.id, 'tool-rate-4'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: workerA.id },
      kind: 'coordination.notice',
      text: 'four',
    })).resolves.toBeDefined()
  })

  it('delegates a child task from Secretary to a Team Worker with depth and ownership audit', async () => {
    const { service, tasks, communications, events } = await setup()
    const result = await service.execute('team_delegate_task', actor(secretary.id, 'tool-delegate'), {
      teamId: 'team-alpha',
      workerAgentId: workerA.id,
      request: 'Implement the migration.',
      title: 'Migration worker',
    }) as { task: { taskId: string; agentId?: string; teamGroupId?: string; delegationDepth?: number; parentTaskId?: string }; delegationDepth: number }
    expect(result).toMatchObject({
      delegationDepth: 1,
      task: {
        agentId: workerA.id,
        teamGroupId: 'team-alpha',
        delegationDepth: 1,
      },
    })
    const task = await tasks.get(result.task.taskId)
    expect(task).toMatchObject({
      agentId: workerA.id,
      teamGroupId: 'team-alpha',
      delegationDepth: 1,
      createdByAgentId: secretary.id,
      createdByAgentSessionId: `session-${secretary.id}`,
    })
    const assignment = (await communications.list({ recipientAgentId: workerA.id, limit: 10 }))
      .find(message => message.correlation.taskId === result.task.taskId)
    expect(assignment).toMatchObject({
      kind: 'task.assignment',
      sender: { role: 'secretary', agentId: secretary.id },
      recipient: { role: 'worker', agentId: workerA.id },
    })
    const audit = (await events.readAfter(null)).events.find(item =>
      item.event.type === 'team_tool.invoked'
      && typeof item.event.payload === 'object'
      && item.event.payload !== null
      && 'toolName' in item.event.payload
      && item.event.payload.toolName === 'team_delegate_task')
    expect(audit?.event.payload).toMatchObject({
      actorAgentId: secretary.id,
      teamId: 'team-alpha',
      taskIds: [result.task.taskId],
    })
    await expect(service.execute('team_delegate_task', actor(workerA.id, 'tool-worker-delegate'), {
      teamId: 'team-alpha',
      workerAgentId: workerB.id,
      request: 'worker must not delegate',
    })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('enforces delegation depth and allows only authorized task reads and cancellation', async () => {
    const { service, tasks, taskSubmission } = await setup()
    const root = await taskSubmission.submit({
      request: 'root secretary task',
      topicId: 'topic-alpha',
      agentId: secretary.id,
      sessionMode: 'new',
    })
    const rootTask = await tasks.get(root.task.taskId)
    expect(rootTask).toBeDefined()
    await tasks.save({
      ...rootTask!,
      teamGroupId: 'team-alpha',
      delegationDepth: 1,
    })
    await expect(service.execute('team_delegate_task', actor(secretary.id, 'tool-depth-2', {
      taskId: root.task.taskId,
      topicId: 'topic-alpha',
    }), {
      teamId: 'team-alpha',
      workerAgentId: workerA.id,
      request: 'must exceed depth',
    })).rejects.toMatchObject({ code: 'conflict' })

    const parent2 = await taskSubmission.submit({
      request: 'root secretary task two',
      topicId: 'topic-alpha',
      agentId: secretary.id,
      sessionMode: 'new',
    })
    const child = await service.execute('team_delegate_task', actor(secretary.id, 'tool-child', {
      taskId: parent2.task.taskId,
      topicId: 'topic-alpha',
    }), {
      teamId: 'team-alpha',
      workerAgentId: workerA.id,
      request: 'delegated child',
    }) as { task: { taskId: string } }
    const workerRead = await service.execute('team_get_task', actor(workerA.id, 'tool-worker-read'), {
      taskId: child.task.taskId,
    }) as { taskId: string; teamGroupId?: string }
    expect(workerRead).toMatchObject({ taskId: child.task.taskId, teamGroupId: 'team-alpha' })
    await expect(service.execute('team_get_task', actor(workerB.id, 'tool-other-read'), {
      taskId: child.task.taskId,
    })).rejects.toMatchObject({ code: 'conflict' })
    const result = await service.execute('team_read_result', actor(secretary.id, 'tool-result'), {
      taskId: child.task.taskId,
    }) as { task: { taskId: string }; reports: readonly unknown[]; artifacts: readonly unknown[] }
    expect(result.task.taskId).toBe(child.task.taskId)
    expect(result.reports).toEqual([])
    expect(result.artifacts).toEqual([])
    await expect(service.execute('team_cancel_child_task', actor(workerA.id, 'tool-worker-cancel'), {
      taskId: child.task.taskId,
    })).rejects.toMatchObject({ code: 'conflict' })
    const cancelled = await service.execute('team_cancel_child_task', actor(secretary.id, 'tool-cancel'), {
      taskId: child.task.taskId,
      reason: 'no longer needed',
    }) as { taskId: string; status: string }
    expect(cancelled).toMatchObject({ taskId: child.task.taskId, status: 'cancelled' })
  })

  it('supports Secretary federation send and automatic federated reply routing', async () => {
    const { service, groups, sessions, topics, federation } = await setup()
    await topics.save({
      id: 'topic-beta', conversationKey: 'pwa:team-beta', displayNo: '2', title: 'Team Beta',
      workspaceKey: 'workspace', status: 'active', activeTaskId: null,
      createdAt: 2_000, updatedAt: 2_000, lastActiveAt: 2_000,
    })
    await groups.save({
      id: 'team-beta', schema: 1, name: 'Team Beta', kind: 'team', scope: { kind: 'owner' },
      visibility: 'private', capabilities: [], enabled: true, topicId: 'topic-beta',
      createdBy: 'owner', createdAt: 2_000, updatedAt: 2_000,
    })
    await groups.saveMember({ groupId: 'team-beta', agentId: secretaryB.id, enabled: true, addedBy: 'owner', addedAt: 2_000 })
    await sessions.save({
      id: `session-${secretaryB.id}`, topicId: 'topic-beta', agentId: secretaryB.id, adapterId: 'fake',
      workspaceKey: 'workspace', externalSessionId: `external-${secretaryB.id}`, state: 'idle', createdAt: 2_000, updatedAt: 2_000,
    })
    await federation.createLink({ sourceGroupId: 'team-alpha', targetGroupId: 'team-beta' }, 'owner')
    await federation.createLink({ sourceGroupId: 'team-beta', targetGroupId: 'team-alpha' }, 'owner')

    const context = await service.execute('team_context', actor(secretary.id, 'tool-fed-context'), {}) as {
      teams: readonly { teamId: string; federationPeers: readonly { teamId: string; direction: string }[] }[]
    }
    expect(context.teams.find(team => team.teamId === 'team-alpha')?.federationPeers).toEqual([
      expect.objectContaining({ teamId: 'team-beta', direction: 'outbound' }),
      expect.objectContaining({ teamId: 'team-beta', direction: 'inbound' }),
    ])

    const sent = await service.execute('team_send_federated_message', actor(secretary.id, 'tool-fed-send'), {
      sourceTeamId: 'team-alpha',
      targetTeamId: 'team-beta',
      kind: 'coordination.request',
      text: 'Please review this.',
    }) as { message: { id: string; recipientAgentId: string; recipientGroupId: string; threadId: string } }
    expect(sent.message).toMatchObject({ recipientAgentId: secretaryB.id, recipientGroupId: 'team-beta' })

    const reply = await service.execute('team_reply_message', actor(secretaryB.id, 'tool-fed-reply'), {
      messageId: sent.message.id,
      text: 'Review complete.',
    }) as { messages: readonly { recipientAgentId: string; parentMessageId?: string; threadId?: string; kind: string }[] }
    expect(reply.messages[0]).toMatchObject({
      recipientAgentId: secretary.id,
      parentMessageId: sent.message.id,
      threadId: sent.message.threadId,
      kind: 'coordination.response',
    })
    await expect(service.execute('team_send_federated_message', actor(workerA.id, 'tool-fed-worker'), {
      sourceTeamId: 'team-alpha',
      targetTeamId: 'team-beta',
      kind: 'coordination.notice',
      text: 'worker cannot federate',
    })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('audits successful and failed tool calls without message bodies', async () => {
    const { service, events } = await setup()
    await service.execute('team_context', actor(secretary.id, 'tool-audit-ok'), {})
    await expect(service.execute('team_get_message', actor(workerA.id, 'tool-audit-fail'), { messageId: 'missing' }))
      .rejects.toMatchObject({ code: 'not_found' })
    const rows = (await events.readAfter(null)).events.filter(item => item.event.aggregateType === 'agent_group' || item.event.aggregateType === 'team_tool')
    expect(rows.map(item => item.event.type)).toEqual(expect.arrayContaining(['team_tool.invoked', 'team_tool.failed']))
    expect(JSON.stringify(rows.map(item => item.event.payload))).not.toContain('Only for Worker B.')
  })
})


describe('TeamToolService delegated permission approvals', () => {
  it('lists and decides a worker permission request through an ApprovalGrant', async () => {
    const { service, approvals, approvalGrants, repliedPermission } = await setup()
    await approvalGrants.save({
      grantId: 'grant-team-1',
      teamGroupId: 'team-alpha',
      granteeAgentId: secretary.id,
      scope: { toolKinds: ['network', 'fetch'], maxRisk: 'medium', allowNetwork: true },
      expiresAt: 60_000,
      createdBy: 'owner',
      createdAt: 1_000,
    })
    await approvals.create({
      ...PERMISSION_APPROVAL_FIXTURE.request,
      approvalId: 'approval-team-permission-1',
      risk: 'medium',
      requestedAt: 1_000,
      expiresAt: 60_000,
      context: { teamGroupId: 'team-alpha', delegatedByAgentId: secretary.id },
      payload: {
        ...PERMISSION_APPROVAL_FIXTURE.request.payload,
        agentId: workerA.id,
        agentSessionId: 'session-worker-a',
      },
    })

    const listed = await service.execute('team_list_pending_approvals', actor(secretary.id, 'tool-list-approvals'), {
      teamId: 'team-alpha',
    }) as { approvals: readonly { request: { approvalId: string } }[] }
    expect(listed.approvals.map(item => item.request.approvalId)).toEqual(['approval-team-permission-1'])

    const decided = await service.execute('team_decide_permission', actor(secretary.id, 'tool-decide-approval'), {
      teamId: 'team-alpha',
      approvalId: 'approval-team-permission-1',
      decision: 'approve',
    }) as { approval: { status: string; resolution?: { resolvedBy: { id: string; kind: string; grantId?: string } } } }
    expect(decided.approval.status).toBe('approved')
    expect(decided.approval.resolution?.resolvedBy).toMatchObject({ kind: 'leader', id: secretary.id, grantId: 'grant-team-1' })
    expect(repliedPermission()).toBe(1)
    await expect(service.execute('team_decide_permission', actor(secretary.id, 'tool-decide-again'), {
      teamId: 'team-alpha',
      approvalId: 'approval-team-permission-1',
      decision: 'approve',
    })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('selects a grant that covers the request instead of stopping at an unrelated grant', async () => {
    const { service, approvals, approvalGrants } = await setup()
    await approvalGrants.save({
      grantId: 'grant-a-shell-only', teamGroupId: 'team-alpha', granteeAgentId: secretary.id,
      scope: { toolKinds: ['shell'], maxRisk: 'medium' }, expiresAt: 60_000, createdBy: 'owner', createdAt: 1_000,
    })
    await approvalGrants.save({
      grantId: 'grant-z-network', teamGroupId: 'team-alpha', granteeAgentId: secretary.id,
      scope: { toolKinds: ['network'], maxRisk: 'medium', allowNetwork: true }, expiresAt: 60_000, createdBy: 'owner', createdAt: 1_000,
    })
    await approvals.create({
      ...PERMISSION_APPROVAL_FIXTURE.request,
      approvalId: 'approval-team-permission-grant-selection',
      risk: 'medium',
      requestedAt: 1_000,
      expiresAt: 60_000,
      context: { teamGroupId: 'team-alpha', delegatedByAgentId: secretary.id },
      payload: { ...PERMISSION_APPROVAL_FIXTURE.request.payload, agentId: workerA.id },
    })

    const decided = await service.execute('team_decide_permission', actor(secretary.id, 'tool-decide-grant-selection'), {
      teamId: 'team-alpha',
      approvalId: 'approval-team-permission-grant-selection',
      decision: 'approve',
    }) as { approval: { status: string; resolution?: { resolvedBy: { grantId?: string } } } }
    expect(decided.approval.status).toBe('approved')
    expect(decided.approval.resolution?.resolvedBy.grantId).toBe('grant-z-network')
  })

  it('releases a reserved grant use when approval resolution fails', async () => {
    const { service, approvals, approvalGrants, advance } = await setup()
    await approvalGrants.save({
      grantId: 'grant-expiring-approval', teamGroupId: 'team-alpha', granteeAgentId: secretary.id,
      scope: { toolKinds: ['network'], maxRisk: 'medium', allowNetwork: true }, maxUses: 2,
      expiresAt: 120_000, createdBy: 'owner', createdAt: 1_000,
    })
    await approvals.create({
      ...PERMISSION_APPROVAL_FIXTURE.request,
      approvalId: 'approval-team-permission-expired',
      risk: 'medium',
      requestedAt: 1_000,
      expiresAt: 60_000,
      context: { teamGroupId: 'team-alpha', delegatedByAgentId: secretary.id },
      payload: { ...PERMISSION_APPROVAL_FIXTURE.request.payload, agentId: workerA.id },
    })
    advance(60_001)

    await expect(service.execute('team_decide_permission', actor(secretary.id, 'tool-decide-expired'), {
      teamId: 'team-alpha',
      approvalId: 'approval-team-permission-expired',
      decision: 'approve',
    })).rejects.toMatchObject({ code: 'conflict' })
    await expect(approvalGrants.get('grant-expiring-approval')).resolves.toMatchObject({ usedCount: 0 })
  })

  it('rejects workers and approvals delegated to another secretary', async () => {
    const { service, approvals, approvalGrants } = await setup()
    await approvalGrants.save({
      grantId: 'grant-team-2', teamGroupId: 'team-alpha', granteeAgentId: secretary.id,
      scope: { toolKinds: ['network'], maxRisk: 'medium', allowNetwork: true }, expiresAt: 60_000, createdBy: 'owner',
    })
    await approvals.create({
      ...PERMISSION_APPROVAL_FIXTURE.request,
      approvalId: 'approval-team-permission-2',
      risk: 'medium',
      requestedAt: 1_000,
      expiresAt: 60_000,
      context: { teamGroupId: 'team-alpha', delegatedByAgentId: secretary.id },
      payload: { ...PERMISSION_APPROVAL_FIXTURE.request.payload, agentId: workerB.id },
    })
    await expect(service.execute('team_decide_permission', actor(workerA.id, 'tool-worker-decide'), {
      teamId: 'team-alpha', approvalId: 'approval-team-permission-2', decision: 'approve',
    })).rejects.toMatchObject({ code: 'conflict' })
    await expect(service.execute('team_decide_permission', actor(secretaryB.id, 'tool-other-secretary'), {
      teamId: 'team-alpha', approvalId: 'approval-team-permission-2', decision: 'approve',
    })).rejects.toMatchObject({ code: 'conflict' })
  })
})
