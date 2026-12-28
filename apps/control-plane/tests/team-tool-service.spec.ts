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
  InMemoryTaskWaitRepository,
  InMemoryTeamFederationLinkRepository,
  InMemoryTeamLeadGrantRepository,
  InMemoryTopicRepository,
  SequentialIdGenerator,
  TaskQueue,
  TaskService,
  TopicManagementService,
  approvalRecordToView,
} from '@she/control'
import type { AgentInstanceView, GroupBackupJobView, GroupBackupPreviewView, SharedWorkspaceView, TeamToolActorContext } from '@she/protocol'
import { PERMISSION_APPROVAL_FIXTURE } from '@she/protocol'
import { CoordinationService } from '../src/coordination-service.js'
import { FederationService } from '../src/federation-service.js'
import { TaskLifecycleService } from '../src/task-lifecycle-service.js'
import { TaskSubmissionService } from '../src/task-submission-service.js'
import { TaskWaitService } from '../src/task-wait-service.js'
import { TeamToolService, type TeamToolSharedWorkspaceAccess } from '../src/team-tool-service.js'
import { TeamLeadGrantService } from '../src/team-lead-grant-service.js'
import { personalSharedMountPath, personalTaskDirAtMountPath } from '../src/agent-shared-folder-service.js'

const secretary: AgentInstanceView = {
  id: 'secretary-a', displayName: 'Secretary A', kind: 'dsh', adapterId: 'dsh', runtime: 'sandbox',
  sandboxName: 'sbx-secretary-a', health: 'healthy', enabled: true, agentRole: 'secretary', capabilities: ['agent.prompt'],
}
const secretaryB: AgentInstanceView = {
  id: 'secretary-b', displayName: 'Secretary B', kind: 'dsh', adapterId: 'dsh', runtime: 'sandbox',
  sandboxName: 'sbx-secretary-b', health: 'healthy', enabled: true, agentRole: 'secretary', capabilities: ['agent.prompt'],
}
// Coordinator-capable deployment, but not the current Team Coordinator.
// This deliberately keeps legacy agentRole='worker' to prove permission no
// longer derives from static role metadata.
const workerA: AgentInstanceView = {
  id: 'worker-a', displayName: 'Worker A', kind: 'qoder', adapterId: 'qoder', runtime: 'sandbox',
  sandboxName: 'sbx-worker-a', health: 'healthy', enabled: true, agentRole: 'worker', capabilities: ['agent.prompt'],
  capabilityProfile: {
    canExecute: true, canBeEntry: true, canCoordinate: true, teamTools: 'full',
    teamToolsPolicy: 'coordinator', source: 'probe',
  },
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
  extra: { readonly taskId?: string; readonly topicId?: string; readonly workspaceId?: string } = {},
): TeamToolActorContext {
  return {
    requestId,
    agentId,
    sessionId: `session-${agentId}`,
    promptId: `prompt-${requestId}`,
    ...extra,
  }
}

async function setup(
  limits?: { readonly maxMessagesPerMinute?: number; readonly maxTextBytes?: number; readonly maxWorkers?: number },
  groupBackup?: import('../src/team-tool-service.js').TeamToolGroupBackupHandlers,
  aliases?: ReadonlyMap<string, string>,
  sharedWorkspaces?: TeamToolSharedWorkspaceAccess,
) {
  const groups = new InMemoryAgentGroupRepository()
  const sessions = new InMemoryAgentSessionRepository()
  const communications = new InMemoryCommunicationRepository()
  const federationLinks = new InMemoryTeamFederationLinkRepository()
  const teamLeadGrants = new InMemoryTeamLeadGrantRepository()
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
    id: 'topic-alpha', title: 'Team Alpha',
    status: 'active',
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
  const teamLeadGrantService = new TeamLeadGrantService({
    grants: teamLeadGrants,
    groups,
    tasks,
    getAgent: async agentId => agents.get(agentId),
    clock: { now: () => now },
    ids,
    events,
  })
  await teamLeadGrantService.create({
    scope: { kind: 'team', teamGroupId: 'team-alpha' },
    leaderAgentId: secretary.id,
  }, 'owner')
  const federation = new FederationService({
    clock: { now: () => now },
    ids,
    groups,
    links: federationLinks,
    sessions,
    communications,
    events,
    getAgent: async agentId => agents.get(agentId),
    teamLeadGrants: teamLeadGrantService,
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
    teamSessionMetadata: input => input.teamGroupId === undefined ? undefined : { teamGroupId: input.teamGroupId },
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
  const taskWaitService = new TaskWaitService({
    waits: new InMemoryTaskWaitRepository(),
    tasks,
    commands,
    events,
    ids,
    clock: { now: () => now },
  })
  const publishedArtifacts: Array<{
    readonly taskId: string
    readonly agentId: string
    readonly files: readonly { readonly fromOutbox: string; readonly as?: string }[]
    readonly caption?: string
    readonly delivery?: 'auto' | 'inline' | 'on-demand'
  }> = []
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
    taskWaits: taskWaitService,
    teamLeadGrants: teamLeadGrantService,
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
    ...(groupBackup === undefined ? {} : { groupBackup }),
    ...(aliases === undefined ? {} : { agentAliasMap: async () => aliases }),
    ...(sharedWorkspaces === undefined ? {} : { sharedWorkspaces }),
    publishTaskArtifact: async input => {
      publishedArtifacts.push(input)
      return {
        taskId: input.taskId,
        artifacts: input.files.map((file, index) => ({
          id: `artifact-${String(index + 1)}`,
          taskId: input.taskId,
          fileName: file.as ?? file.fromOutbox.split('/').pop() ?? 'artifact.bin',
          bytes: 42,
          sha256: 'b'.repeat(64),
          delivery: input.delivery ?? 'auto',
          final: (input.delivery ?? 'auto') !== 'on-demand',
        })),
      }
    },
  })
  return {
    service, groups, communications, events, tasks, requests, taskSubmission, taskWaitService, federation, federationLinks, sessions, topics,
    teamLeadGrantService, approvals, approvalGrants, publishedArtifacts,
    artifacts, leases, ids,
    repliedPermission: () => repliedPermission,
    advance: (ms: number) => { now += ms },
  }
}

describe('TeamToolService', () => {
  it('exposes team context and member capabilities scoped to the actor', async () => {
    const { service } = await setup()
    const context = await service.execute('team_context', actor(workerA.id, 'tool-context'), {}) as {
      self: { role: string }
      teams: readonly { teamId: string; role: string; memberCount?: number; allowedActions: readonly string[]; federationPeers: readonly unknown[] }[]
    }
    expect(context).toMatchObject({
      self: { role: 'worker' },
      teams: [{
        teamId: 'team-alpha',
        role: 'worker',
        allowedActions: expect.arrayContaining(['send_to_secretary', 'reply_message']),
      }],
    })
    // Worker context must not disclose member count or federation peers.
    expect(context.teams[0]?.memberCount).toBeUndefined()
    expect(context.teams[0]?.federationPeers).toEqual([])
    const members = await service.execute('team_list_members', actor(secretary.id, 'tool-members'), { teamId: 'team-alpha' }) as {
      members: readonly {
        agentId: string
        role: string
        hasActiveSession: boolean
        hasTeamTopicSession: boolean
        busy: boolean
      }[]
    }
    expect(members.members).toHaveLength(4)
    expect(members.members.find(member => member.agentId === workerA.id)).toMatchObject({
      role: 'worker', hasActiveSession: true, hasTeamTopicSession: true, busy: false,
    })
    expect(members.members.find(member => member.agentId === workerOffline.id)).toMatchObject({
      role: 'worker', hasActiveSession: false, hasTeamTopicSession: false, busy: false,
    })
  })

  it('exposes aliases to the Coordinator and resolves alias targets for messages and delegation', async () => {
    const aliases = new Map([
      [secretary.id, 'lead'],
      [workerA.id, 'coder'],
    ])
    const { service, tasks } = await setup(undefined, undefined, aliases)
    const context = await service.execute('team_context', actor(secretary.id, 'tool-alias-context'), {}) as {
      self: { alias?: string }
    }
    expect(context.self.alias).toBe('lead')
    const members = await service.execute('team_list_members', actor(secretary.id, 'tool-alias-members'), {
      teamId: 'team-alpha',
    }) as { members: readonly { agentId: string; alias?: string }[] }
    expect(members.members.find(member => member.agentId === workerA.id)).toMatchObject({ alias: 'coder' })
    expect(members.members.find(member => member.agentId === workerB.id)?.alias).toBeUndefined()

    const sent = await service.execute('team_send_message', actor(secretary.id, 'tool-alias-send'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: 'coder' },
      kind: 'coordination.notice',
      text: 'Please pick this up.',
    }) as { messages: readonly { recipientAgentId: string }[] }
    expect(sent.messages[0]?.recipientAgentId).toBe(workerA.id)

    const delegated = await service.execute('team_delegate_task', actor(secretary.id, 'tool-alias-delegate'), {
      teamId: 'team-alpha',
      workerAgentId: 'coder',
      request: 'Implement via alias.',
    }) as { task: { taskId: string; agentId?: string } }
    expect(delegated.task.agentId).toBe(workerA.id)
    expect((await tasks.get(delegated.task.taskId))?.agentId).toBe(workerA.id)

    await expect(service.execute('team_send_message', actor(secretary.id, 'tool-alias-outside'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: 'missing-alias' },
      kind: 'coordination.notice',
      text: 'unknown',
    })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('sends Secretary to all workers and keeps per-recipient delivery results', async () => {
    const { service, communications } = await setup()
    const result = await service.execute('team_send_message', actor(secretary.id, 'tool-send-all'), {
      teamId: 'team-alpha',
      recipient: { kind: 'workers' },
      kind: 'coordination.request',
      text: 'Please prepare status updates.',
    }) as { messages: readonly { id: string; recipientAgentId: string }[]; skipped: readonly unknown[] }
    expect(result.messages.map(message => message.recipientAgentId).sort()).toEqual([workerA.id, workerB.id])
    expect(result.skipped).toMatchObject([{
      agentId: workerOffline.id,
      reason: expect.stringContaining('no_active_team_session'),
    }])
    const stored = await communications.list({ recipientGroupId: 'team-alpha', limit: 10 })
    expect(stored).toHaveLength(2)
    expect(stored.find(message => message.recipient.agentId === workerOffline.id)).toBeUndefined()
    expect(stored.every(message => message.correlation.threadId === 'coordination:tool-send-all')).toBe(true)
  })

  it('composes task/title/shared-path pointer messages without inline body text', async () => {
    const { service, communications } = await setup()
    const sent = await service.execute('team_send_message', actor(secretary.id, 'tool-pointer-send'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: workerA.id },
      kind: 'coordination.notice',
      taskId: 'task-9',
      title: '核对共享输入',
      paths: [
        '/shared/agent-secretary-shared/tasks/task-9/brief.md',
        '/shared/agent-secretary-shared/tasks/task-9/inputs/spec.md',
      ],
    }) as { messages: readonly { id: string }[] }
    expect(sent.messages).toHaveLength(1)
    const stored = await communications.get(sent.messages[0]!.id)
    expect(stored?.payload).toEqual({
      type: 'text',
      text: [
        'task: task-9 · 核对共享输入',
        'paths:',
        '- /shared/agent-secretary-shared/tasks/task-9/brief.md',
        '- /shared/agent-secretary-shared/tasks/task-9/inputs/spec.md',
      ].join('\n'),
    })
    await expect(service.execute('team_send_message', actor(secretary.id, 'tool-pointer-send-bad'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: workerA.id },
      kind: 'coordination.notice',
      paths: ['/etc/passwd'],
    })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('returns an explicit skipped reason when a direct recipient has no active Team session', async () => {
    const { service } = await setup()
    const result = await service.execute('team_send_message', actor(secretary.id, 'tool-send-offline'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: workerOffline.id },
      kind: 'coordination.notice',
      text: 'Please report when online.',
    }) as { messages: readonly unknown[]; skipped: readonly { agentId: string; reason: string }[] }
    expect(result.messages).toEqual([])
    expect(result.skipped).toMatchObject([{
      agentId: workerOffline.id,
      reason: expect.stringContaining('team_delegate_task'),
    }])
  })

  it('requires team_delegate_task to activate a Worker Team session before direct messaging', async () => {
    const { service, sessions } = await setup()
    const direct = await service.execute('team_send_message', actor(secretary.id, 'tool-offline-first'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: workerOffline.id },
      kind: 'coordination.notice',
      text: 'Please report when online.',
    }) as { messages: readonly unknown[]; skipped: readonly { agentId: string; reason: string }[] }
    expect(direct.messages).toEqual([])
    expect(direct.skipped).toMatchObject([{
      agentId: workerOffline.id,
      reason: expect.stringContaining('team_delegate_task'),
    }])
    const before = await service.execute('team_list_members', actor(secretary.id, 'tool-offline-members-before'), {
      teamId: 'team-alpha',
    }) as { members: readonly { agentId: string; hasActiveSession: boolean; hasTeamTopicSession: boolean; busy: boolean }[] }
    expect(before.members.find(member => member.agentId === workerOffline.id)).toMatchObject({
      hasActiveSession: false,
      hasTeamTopicSession: false,
      busy: false,
    })

    await service.execute('team_delegate_task', actor(secretary.id, 'tool-offline-delegate'), {
      teamId: 'team-alpha',
      workerAgentId: workerOffline.id,
      request: 'Activate the worker and complete work.',
    })
    const activatedSessions = await sessions.listByAgent(workerOffline.id)
    expect(activatedSessions).toHaveLength(1)
    expect(activatedSessions[0]).toMatchObject({ topicId: 'topic-alpha', state: 'idle' })
    const after = await service.execute('team_list_members', actor(secretary.id, 'tool-offline-members-after'), {
      teamId: 'team-alpha',
    }) as { members: readonly { agentId: string; hasActiveSession: boolean; hasTeamTopicSession: boolean; busy: boolean }[] }
    expect(after.members.find(member => member.agentId === workerOffline.id)).toMatchObject({
      hasActiveSession: true,
      hasTeamTopicSession: true,
      busy: false,
    })

    const sent = await service.execute('team_send_message', actor(secretary.id, 'tool-offline-after-delegate'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: workerOffline.id },
      kind: 'coordination.notice',
      text: 'Now you can receive this.',
    }) as { messages: readonly unknown[]; skipped: readonly unknown[] }
    expect(sent.skipped).toEqual([])
    expect(sent.messages).toHaveLength(1)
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

  it('supports after cursor and unreadOnly reads, and persists wake/reply semantics', async () => {
    const { service, communications } = await setup()
    const request = await service.execute('team_send_message', actor(secretary.id, 'tool-cursor-request'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: workerA.id },
      kind: 'coordination.request',
      text: 'Please report cursor state.',
    }) as { messages: readonly { id: string; wake?: boolean; replyExpected?: boolean }[] }
    const firstId = request.messages[0]!.id
    expect(request.messages[0]).toMatchObject({ wake: true, replyExpected: true })

    const reply = await service.execute('team_reply_message', actor(workerA.id, 'tool-cursor-reply'), {
      messageId: firstId,
      text: 'Cursor reply body.',
    }) as { messages: readonly { id: string; wake?: boolean; replyExpected?: boolean }[] }
    const secondId = reply.messages[0]!.id
    expect(reply.messages[0]).toMatchObject({ wake: true, replyExpected: false })

    const notice = await service.execute('team_send_message', actor(secretary.id, 'tool-cursor-notice'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: workerA.id },
      kind: 'coordination.notice',
      text: 'Passive notice.',
    }) as { messages: readonly { id: string; wake?: boolean; replyExpected?: boolean }[] }
    const thirdId = notice.messages[0]!.id
    expect(notice.messages[0]).toMatchObject({ wake: false, replyExpected: false })

    // Mark the first message acknowledged to prove unreadOnly excludes it.
    const first = await communications.get(firstId)
    await communications.save({ ...first!, state: 'acked', ackedAt: 1_000 })

    const unread = await service.execute('team_list_messages', actor(workerA.id, 'tool-cursor-unread'), {
      teamId: 'team-alpha',
      direction: 'all',
      unreadOnly: true,
    }) as { messages: readonly { id: string }[]; unreadCount?: number }
    expect(unread.messages.map(message => message.id)).not.toContain(firstId)
    expect(unread.messages.map(message => message.id)).toEqual(expect.arrayContaining([secondId, thirdId]))
    expect(unread.unreadCount).toBe(2)

    const page = await service.execute('team_list_messages', actor(workerA.id, 'tool-cursor-after'), {
      teamId: 'team-alpha',
      direction: 'all',
      after: firstId,
      limit: 1,
    }) as { messages: readonly { id: string }[]; nextCursor?: string; hasMore?: boolean }
    expect(page.messages.map(message => message.id)).toEqual([secondId])
    expect(page.nextCursor).toBe(secondId)
    expect(page.hasMore).toBe(true)
  })

  it('publishes user-facing artifacts from the current task without a Team recipient', async () => {
    const { service, publishedArtifacts, events } = await setup()
    const result = await service.execute(
      'task_publish_artifact',
      actor(workerB.id, 'tool-publish-artifact', { taskId: 'task-user-1', topicId: 'topic-alpha' }),
      {
        files: [{ fromOutbox: 'dist/report.pdf', as: 'final.pdf' }],
        caption: 'Final report',
        delivery: 'inline',
      },
    ) as { taskId: string; artifacts: readonly { fileName: string; delivery: string; final: boolean }[] }
    expect(publishedArtifacts).toEqual([{
      taskId: 'task-user-1',
      agentId: workerB.id,
      files: [{ fromOutbox: 'dist/report.pdf', as: 'final.pdf' }],
      caption: 'Final report',
      delivery: 'inline',
    }])
    expect(result).toMatchObject({
      taskId: 'task-user-1',
      artifacts: [{ fileName: 'final.pdf', delivery: 'inline', final: true }],
    })
    await expect(service.execute(
      'task_publish_artifact',
      actor(workerB.id, 'tool-publish-no-task'),
      { files: [{ fromOutbox: 'report.pdf' }] },
    )).rejects.toThrow('requires an active task')
    await expect(service.execute(
      'task_publish_artifact',
      actor(workerB.id, 'tool-publish-escape', { taskId: 'task-user-1' }),
      { files: [{ fromOutbox: '../secret.txt' }] },
    )).rejects.toThrow('unsafe path segment')
    expect(publishedArtifacts).toHaveLength(1)
    const toolEvents = await events.listByAggregate('team_tool', 'tool-publish-artifact')
    expect(toolEvents[0]?.event).toMatchObject({
      type: 'team_tool.invoked',
      payload: { toolName: 'task_publish_artifact', actorAgentId: workerB.id, ok: true, taskIds: ['task-user-1'] },
    })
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

  it('lets a worker escalate a user-origin request to the coordinator and denies member listing', async () => {
    const { service, communications } = await setup()
    await expect(service.execute('team_list_members', actor(workerA.id, 'tool-worker-members'), { teamId: 'team-alpha' }))
      .rejects.toMatchObject({ code: 'conflict' })
    const result = await service.execute('team_escalate_to_coordinator', actor(workerA.id, 'tool-escalate'), {
      teamId: 'team-alpha',
      summary: 'User needs a project file and shell approval',
      text: 'Please provide the report template and approve the shell command.',
      needsOwner: true,
    }) as { message: { id: string; recipientAgentId: string; kind: string }; coordinatorAgentId: string; needsOwner: boolean }
    expect(result).toMatchObject({
      coordinatorAgentId: secretary.id,
      needsOwner: true,
      message: { recipientAgentId: secretary.id, kind: 'user.escalation' },
    })
    const stored = await communications.get(result.message.id)
    expect(stored?.payload).toMatchObject({ type: 'text' })
    if (stored?.payload.type === 'text') {
      expect(stored.payload.text).toContain('[SHE USER ESCALATION]')
      expect(stored.payload.text).toContain('needsOwner: true')
    }
    await expect(service.execute('team_escalate_to_coordinator', actor(secretary.id, 'tool-coordinator-escalate'), {
      teamId: 'team-alpha',
      summary: 'not allowed',
      text: 'coordinator cannot escalate to itself',
    })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('delegates a child task from Secretary to a Team Worker with depth and ownership audit', async () => {
    const { service, tasks, communications, events } = await setup()
    const result = await service.execute('team_delegate_task', actor(secretary.id, 'tool-delegate'), {
      teamId: 'team-alpha',
      workerAgentId: workerA.id,
      request: 'Implement the migration.',
      title: 'Migration worker',
    }) as {
      task: { taskId: string; seq: number; title?: string; agentId?: string; teamGroupId?: string; delegationDepth?: number; parentTaskId?: string }
      delegationDepth: number
      taskId: string
      title?: string
      seq?: number
      workerSharedPath: string
      resultPath: string
    }
    expect(result).toMatchObject({
      delegationDepth: 1,
      taskId: result.task.taskId,
      title: 'Migration worker',
      seq: result.task.seq,
      workerSharedPath: personalSharedMountPath(workerA.id),
      task: {
        agentId: workerA.id,
        teamGroupId: 'team-alpha',
        delegationDepth: 1,
      },
    })
    expect(result.resultPath).toContain(`/tasks/${result.taskId}/result.md`)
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


  it('accepts pointer-only delegation with task title and shared-folder paths', async () => {
    const { service, tasks, communications } = await setup()
    const coordinatorMount = personalSharedMountPath(secretary.id)
    const workerMount = personalSharedMountPath(workerA.id)
    const briefPath = `${coordinatorMount}/projects/workspace-1/tasks/t1/brief.md`
    const inputPath = `${coordinatorMount}/projects/workspace-1/tasks/t1/inputs/spec.md`
    const explicitResultPath = `${workerMount}/projects/workspace-1/tasks/t1/result.md`
    const delegated = await service.execute(
      'team_delegate_task',
      actor(secretary.id, 'tool-pointer-delegate', { workspaceId: 'workspace-1' }),
      {
        teamId: 'team-alpha',
        workerAgentId: workerA.id,
        title: '迁移脚本',
        briefPath,
        inputPaths: [inputPath],
        resultPath: explicitResultPath,
        request: '请按 brief 执行',
      },
    ) as { task: { taskId: string; title?: string; resultPath?: string }; resultPath: string; workerSharedPath: string }
    expect(await tasks.get(delegated.task.taskId)).toMatchObject({
      title: '迁移脚本',
      resultPath: explicitResultPath,
    })
    expect(delegated.resultPath).toBe(explicitResultPath)
    expect(delegated.workerSharedPath).toBe(workerMount)
    const assignment = (await communications.list({ recipientAgentId: workerA.id, limit: 20 }))
      .find(message => message.correlation.taskId === delegated.task.taskId)
    expect(assignment?.payload.type).toBe('text')
    const text = assignment?.payload.type === 'text' ? assignment.payload.text : ''
    expect(text).toContain('[SHE delegated task]')
    expect(text).toContain('title: 迁移脚本')
    expect(text).toContain(`brief: ${briefPath}`)
    expect(text).toContain(`- ${inputPath}`)
    expect(text).toContain(`result: ${explicitResultPath}`)
    expect(text).toContain('note: 请按 brief 执行')
    // Pointer mode does not require inline request text when briefPath is set.
    const minimal = await service.execute('team_delegate_task', actor(secretary.id, 'tool-pointer-minimal'), {
      teamId: 'team-alpha',
      workerAgentId: workerA.id,
      briefPath: `${coordinatorMount}/tasks/t2/brief.md`,
    }) as { task: { taskId: string }; resultPath: string }
    expect(minimal.resultPath).toBe(`${personalTaskDirAtMountPath(workerMount, minimal.task.taskId, undefined)}/result.md`)
    expect(minimal.task.taskId).toBeTruthy()
    const minimalAssignment = (await communications.list({ recipientAgentId: workerA.id, limit: 20 }))
      .find(message => message.correlation.taskId === minimal.task.taskId)
    const minimalText = minimalAssignment?.payload.type === 'text' ? minimalAssignment.payload.text : ''
    expect(minimalText).toContain('[SHE delegated task]')
    // The result path is supplied by Team context instead of repeated in the delegation body.
    expect(minimalText).not.toContain('write result.md under your own shared-folder task directory')
    await expect(service.execute('team_delegate_task', actor(secretary.id, 'tool-pointer-invalid'), {
      teamId: 'team-alpha',
      workerAgentId: workerA.id,
      briefPath: '/etc/passwd',
    })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(service.execute('team_delegate_task', actor(secretary.id, 'tool-pointer-long-note'), {
      teamId: 'team-alpha',
      workerAgentId: workerA.id,
      briefPath: '/shared/agent-secretary-shared/tasks/t3/brief.md',
      request: 'x'.repeat(301),
    })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('generates a child-scoped Worker resultPath and rejects cross-mount paths', async () => {
    const { service, tasks, taskSubmission } = await setup()
    const coordinatorMount = personalSharedMountPath(secretary.id)
    const workerMount = personalSharedMountPath(workerA.id)
    const parent = await taskSubmission.submit({
      topicId: 'topic-alpha',
      workspaceId: 'workspace-1',
      request: 'coordinate parent task',
      agentId: secretary.id,
    })
    const delegated = await service.execute(
      'team_delegate_task',
      actor(secretary.id, 'tool-default-result-path', { taskId: parent.task.taskId, workspaceId: 'workspace-1' }),
      {
        teamId: 'team-alpha',
        workerAgentId: workerA.id,
        request: 'write the child result',
      },
    ) as {
      taskId: string
      resultPath: string
      workerSharedPath: string
      title?: string
      parentTaskId?: string
    }
    expect(delegated.workerSharedPath).toBe(workerMount)
    expect(delegated.resultPath).toBe(`${personalTaskDirAtMountPath(workerMount, delegated.taskId, 'workspace-1')}/result.md`)
    expect(delegated.resultPath).not.toContain(parent.task.taskId)
    expect(delegated.parentTaskId).toBe(parent.task.taskId)
    expect(await tasks.get(delegated.taskId)).toMatchObject({
      title: 'write the child result',
      resultPath: delegated.resultPath,
      parentTaskId: parent.task.taskId,
    })

    await expect(service.execute(
      'team_delegate_task',
      actor(secretary.id, 'tool-coordinator-result-path'),
      {
        teamId: 'team-alpha',
        workerAgentId: workerA.id,
        request: 'bad coordinator path',
        resultPath: `${coordinatorMount}/tasks/child/result.md`,
      },
    )).rejects.toMatchObject({ code: 'invalid_request' })

    await expect(service.execute(
      'team_delegate_task',
      actor(secretary.id, 'tool-parent-task-result-path', { taskId: parent.task.taskId }),
      {
        teamId: 'team-alpha',
        workerAgentId: workerA.id,
        request: 'bad parent task path',
        resultPath: `${workerMount}/tasks/${parent.task.taskId}/result.md`,
      },
    )).rejects.toMatchObject({ code: 'invalid_request' })

    await expect(service.execute(
      'team_delegate_task',
      actor(secretary.id, 'tool-unmounted-brief-path'),
      {
        teamId: 'team-alpha',
        workerAgentId: workerA.id,
        request: 'bad brief path',
        briefPath: '/shared/not-my-resource/tasks/t1/brief.md',
      },
    )).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('inherits Workspace hard scope from the parent task or actor tool context', async () => {
    const { service, groups, tasks, taskSubmission } = await setup()
    const group = await groups.get('team-alpha')
    const groupWithoutTopic = { ...group! }
    delete (groupWithoutTopic as { topicId?: string }).topicId
    await groups.save(groupWithoutTopic)

    const fromActor = await service.execute(
      'team_delegate_task',
      actor(secretary.id, 'tool-workspace-actor', { workspaceId: 'workspace-actor' }),
      { teamId: 'team-alpha', workerAgentId: workerA.id, request: 'use actor workspace' },
    ) as { task: { taskId: string } }
    expect((await tasks.get(fromActor.task.taskId))?.workspaceId).toBe('workspace-actor')

    const parent = await taskSubmission.submit({
      request: 'coordinate in project workspace',
      topicId: 'topic-alpha',
      workspaceId: 'workspace-parent',
      agentId: secretary.id,
      sessionMode: 'new',
    })
    await tasks.save({
      ...(await tasks.get(parent.task.taskId))!,
      teamGroupId: 'team-alpha',
    })
    const fromParent = await service.execute(
      'team_delegate_task',
      actor(secretary.id, 'tool-workspace-parent', {
        taskId: parent.task.taskId,
        topicId: 'topic-alpha',
        workspaceId: 'workspace-other-actor',
      }),
      { teamId: 'team-alpha', workerAgentId: workerA.id, request: 'inherit parent workspace' },
    ) as { task: { taskId: string } }
    expect((await tasks.get(fromParent.task.taskId))?.workspaceId).toBe('workspace-parent')
  })

  it('delegates Worker tasks as personal-shared-folder writes so they do not hold the Workspace root lock', async () => {
    const {
      service, tasks, taskSubmission, topics, requests, events, artifacts, leases, ids,
    } = await setup()
    const root = await taskSubmission.submit({
      topicId: 'topic-alpha',
      workspaceId: 'workspace-team',
      request: 'coordinate project root work',
      agentId: secretary.id,
      sessionMode: 'new',
    })
    await tasks.save({ ...(await tasks.get(root.task.taskId))!, teamGroupId: 'team-alpha' })
    const competingRoot = await taskSubmission.submit({
      topicId: 'topic-alpha',
      workspaceId: 'workspace-team',
      request: 'another project root writer',
      agentId: secretaryB.id,
      sessionMode: 'new',
      workspaceWriteIntent: 'workspace-root',
    })
    const queue = new TaskQueue({
      clock: { now: () => 1_000 },
      ids,
      topics,
      tasks,
      artifacts,
      requests,
      events,
      leases,
    })
    expect((await queue.claimNext({ ownerId: 'dispatcher-root' }))?.task.id).toBe(root.task.taskId)

    const delegated = await service.execute('team_delegate_task', actor(secretary.id, 'tool-write-intent', {
      taskId: root.task.taskId,
      workspaceId: 'workspace-team',
    }), {
      teamId: 'team-alpha',
      workerAgentId: workerA.id,
      request: 'write result.md in your personal shared folder',
    }) as { task: { taskId: string; workspaceId?: string; workspaceWriteIntent?: string } }
    expect(delegated.task).toMatchObject({
      workspaceId: 'workspace-team',
      workspaceWriteIntent: 'personal-shared-folder',
    })
    expect(await tasks.get(delegated.task.taskId)).toMatchObject({
      workspaceId: 'workspace-team',
      workspaceWriteIntent: 'personal-shared-folder',
    })

    // The Workspace root task still holds the write lock, yet the Worker
    // personal-folder task can be claimed on its own AgentSession.
    const claimedWorker = await queue.claimNext({ ownerId: 'dispatcher-worker' })
    expect(claimedWorker?.task.id).toBe(delegated.task.taskId)
    expect(claimedWorker?.task.workspaceWriteIntent).toBe('personal-shared-folder')
    expect(await queue.claimNext({ ownerId: 'dispatcher-root-2' })).toBeUndefined()
    expect((await tasks.get(competingRoot.task.taskId))?.status).toBe('queued')

    // Releasing the root writer lets the queued workspace-root task proceed.
    await tasks.save({ ...(await tasks.get(root.task.taskId))!, status: 'failed' })
    expect((await queue.claimNext({ ownerId: 'dispatcher-root-3' }))?.task.id).toBe(competingRoot.task.taskId)
  })

  it('lets delegation override write intent only with the controlled enum', async () => {
    const { service, tasks } = await setup()
    const explicit = await service.execute('team_delegate_task', actor(secretary.id, 'tool-write-intent-root', {
      workspaceId: 'workspace-contract',
    }), {
      teamId: 'team-alpha',
      workerAgentId: workerA.id,
      request: 'intentional Workspace root write',
      workspaceWriteIntent: 'workspace-root',
    }) as { task: { taskId: string } }
    expect(await tasks.get(explicit.task.taskId)).toMatchObject({
      workspaceId: 'workspace-contract',
      workspaceWriteIntent: 'workspace-root',
    })

    const defaulted = await service.execute('team_delegate_task', actor(secretary.id, 'tool-write-intent-default', {
      workspaceId: 'workspace-contract',
    }), {
      teamId: 'team-alpha',
      workerAgentId: workerA.id,
      request: 'write result in personal shared folder',
    }) as { task: { taskId: string } }
    expect(await tasks.get(defaulted.task.taskId)).toMatchObject({
      workspaceId: 'workspace-contract',
      workspaceWriteIntent: 'personal-shared-folder',
    })

    await expect(service.execute('team_delegate_task', actor(secretary.id, 'tool-write-intent-invalid', {
      workspaceId: 'workspace-contract',
    }), {
      teamId: 'team-alpha',
      workerAgentId: workerA.id,
      request: 'invalid write intent',
      workspaceWriteIntent: 'read-only-ish',
    })).rejects.toMatchObject({
      code: 'invalid_request',
      message: expect.stringContaining('workspaceWriteIntent'),
    })
  })

  it('keeps the Topic label absent when delegation has neither parent nor TeamGroup Topic labels', async () => {
    const { service, groups, tasks, sessions } = await setup()
    const group = await groups.get('team-alpha')
    const groupWithoutTopic = { ...group! }
    delete (groupWithoutTopic as { topicId?: string }).topicId
    await groups.save(groupWithoutTopic)

    const delegated = await service.execute('team_delegate_task', actor(secretary.id, 'tool-unfiled-delegate'), {
      teamId: 'team-alpha',
      workerAgentId: workerA.id,
      request: 'start with no Topic label',
    }) as { task: { taskId: string; topicId?: string } }
    expect(delegated.task.topicId).toBeUndefined()
    expect((await tasks.get(delegated.task.taskId))?.topicId).toBeUndefined()
    expect((await tasks.get(delegated.task.taskId))?.teamGroupId).toBe('team-alpha')
    const workerSessions = await sessions.listByAgent(workerA.id)
    expect(workerSessions.some(session => session.metadata?.teamGroupId === 'team-alpha')).toBe(true)
  })
  it('delegates and uses Team tools when the TeamGroup has no Topic and the parent task uses another Topic', async () => {
    const { service, groups, tasks, sessions, taskSubmission } = await setup()
    const group = await groups.get('team-alpha')
    expect(group).toBeDefined()
    const groupWithoutTopic = { ...group! }
    delete (groupWithoutTopic as { topicId?: string }).topicId
    await groups.save(groupWithoutTopic)

    const parent = await taskSubmission.submit({
      request: 'coordinate cross-topic work',
      topicId: 'topic-alpha',
      agentId: secretary.id,
      sessionMode: 'new',
    })
    await tasks.save({
      ...(await tasks.get(parent.task.taskId))!,
      teamGroupId: 'team-alpha',
    })

    const delegated = await service.execute('team_delegate_task', actor(secretary.id, 'tool-cross-delegate', {
      taskId: parent.task.taskId,
      topicId: 'topic-other',
    }), {
      teamId: 'team-alpha',
      workerAgentId: workerA.id,
      request: 'work from the inherited project label',
    }) as { task: { taskId: string; topicId: string; teamGroupId?: string } }
    expect(delegated.task).toMatchObject({ topicId: 'topic-alpha', teamGroupId: 'team-alpha' })
    expect((await tasks.get(delegated.task.taskId))?.topicId).toBe('topic-alpha')

    const workerSessions = await sessions.listByAgent(workerA.id)
    expect(workerSessions.some(session => session.metadata?.teamGroupId === 'team-alpha')).toBe(true)
    expect((await sessions.get(`session-${secretary.id}`))?.metadata?.teamGroupId).toBe('team-alpha')

    // Team MCP calls are scoped by Team membership, not by the caller's Topic.
    await expect(service.execute('team_context', actor(secretary.id, 'tool-cross-context', {
      topicId: 'topic-other',
    }), {})).resolves.toBeTruthy()

    const members = await service.execute('team_list_members', actor(secretary.id, 'tool-cross-members'), {
      teamId: 'team-alpha',
    }) as { members: readonly { agentId: string; hasTeamSession: boolean; hasTeamTopicSession: boolean }[] }
    expect(members.members.find(member => member.agentId === workerA.id)).toMatchObject({
      hasTeamSession: true,
      hasTeamTopicSession: true,
    })
  })

  it('inherits parent task attachments when the Coordinator delegates to a Worker', async () => {
    const { service, tasks, taskSubmission, communications } = await setup()
    const attachments = [{
      id: 'att-00000000-0000-0000-0000-000000000020',
      fileName: 'source.pdf',
      mediaType: 'application/pdf',
      bytes: 256,
      sha256: 'f'.repeat(64),
      source: 'upload' as const,
    }]
    const parent = await taskSubmission.submit({
      request: 'analyze the attached source',
      topicId: 'topic-alpha',
      agentId: secretary.id,
      sessionMode: 'new',
      attachments,
    })
    await tasks.save({
      ...(await tasks.get(parent.task.taskId))!,
      teamGroupId: 'team-alpha',
    })
    const delegated = await service.execute('team_delegate_task', actor(secretary.id, 'tool-delegate-file', {
      taskId: parent.task.taskId,
      topicId: 'topic-alpha',
    }), {
      teamId: 'team-alpha',
      workerAgentId: workerA.id,
      request: 'read the attached source in your sandbox',
    }) as { task: { taskId: string; attachments?: typeof attachments } }
    expect(delegated.task.attachments).toEqual(attachments)
    expect((await tasks.get(delegated.task.taskId))?.attachments).toEqual(attachments)
    const assignment = (await communications.list({ recipientAgentId: workerA.id, limit: 20 }))
      .find(message => message.correlation.taskId === delegated.task.taskId)
    expect(assignment?.attachmentRefs).toEqual(attachments)
  })

  it('enforces delegation depth and allows only authorized task reads and cancellation', async () => {
    const { service, tasks, taskSubmission, events } = await setup()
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
    await events.append([
      {
        eventId: 'evt-child-tool-start', aggregateType: 'task', aggregateId: child.task.taskId,
        type: 'task.agent_event', occurredAt: 1_100,
        payload: {
          taskId: child.task.taskId,
          event: { kind: 'tool-call', toolCallId: 'call-child-1', toolName: 'Read', status: 'started', startedAt: 1_100 },
        },
      },
      {
        eventId: 'evt-child-tool-done', aggregateType: 'task', aggregateId: child.task.taskId,
        type: 'task.agent_event', occurredAt: 1_200,
        payload: {
          taskId: child.task.taskId,
          event: {
            kind: 'tool-call', toolCallId: 'call-child-1', toolName: 'Read', status: 'completed',
            startedAt: 1_100, endedAt: 1_200, durationMs: 100,
          },
        },
      },
    ])
    const result = await service.execute('team_read_result', actor(secretary.id, 'tool-result'), {
      taskId: child.task.taskId,
    }) as {
      task: { taskId: string }
      reports: readonly unknown[]
      artifacts: readonly unknown[]
      activity: { total: number; completed: number; byTool: readonly unknown[]; calls?: readonly unknown[] }
    }
    expect(result.task.taskId).toBe(child.task.taskId)
    expect(result.reports).toEqual([])
    expect(result.artifacts).toEqual([])
    expect(result.activity).toMatchObject({
      total: 1,
      completed: 1,
      byTool: [{ toolName: 'Read', count: 1, failed: 0, totalDurationMs: 100 }],
    })
    expect(result.activity.calls).toBeUndefined()
    const detailed = await service.execute('team_read_result', actor(secretary.id, 'tool-result-detail'), {
      taskId: child.task.taskId,
      includeActivity: true,
      activityLimit: 5,
    }) as { activity: { calls?: readonly unknown[] } }
    expect(detailed.activity.calls).toEqual([{
      toolCallId: 'call-child-1',
      toolName: 'Read',
      status: 'completed',
      startedAt: 1_100,
      endedAt: 1_200,
      durationMs: 100,
      eventCount: 2,
    }])
    await expect(service.execute('team_cancel_child_task', actor(workerA.id, 'tool-worker-cancel'), {
      taskId: child.task.taskId,
    })).rejects.toMatchObject({ code: 'conflict' })
    const cancelled = await service.execute('team_cancel_child_task', actor(secretary.id, 'tool-cancel'), {
      taskId: child.task.taskId,
      reason: 'no longer needed',
    }) as { taskId: string; status: string }
    expect(cancelled).toMatchObject({ taskId: child.task.taskId, status: 'cancelled' })
  })

  it('blocks on team_wait_for_task using a durable wait and returns the terminal child snapshot/pointer', async () => {
    const { service, tasks, taskSubmission, taskWaitService } = await setup()
    const parent = await taskSubmission.submit({
      request: 'root task waits for child',
      topicId: 'topic-alpha',
      agentId: secretary.id,
      sessionMode: 'new',
    })
    const parentTask = await tasks.get(parent.task.taskId)
    await tasks.save({ ...parentTask!, teamGroupId: 'team-alpha', delegationDepth: 0 })
    const child = await service.execute(
      'team_delegate_task',
      actor(secretary.id, 'tool-wait-delegate', { taskId: parent.task.taskId }),
      { teamId: 'team-alpha', workerAgentId: workerA.id, request: 'child result work' },
    ) as { task: { taskId: string; resultPath?: string } }
    const pending = service.execute(
      'team_wait_for_task',
      actor(secretary.id, 'tool-wait', { taskId: parent.task.taskId }),
      { taskId: child.task.taskId, timeoutMs: 5_000 },
    )
    await new Promise(resolvePromise => setTimeout(resolvePromise, 10))
    const childTask = await tasks.get(child.task.taskId)
    expect(childTask?.status).not.toBe('succeeded')
    await tasks.save({
      ...childTask!,
      status: 'succeeded',
      resultPath: child.task.resultPath ?? '/shared/worker-a/tasks/child/result.md',
      finishedAt: 2_000,
    })
    await taskWaitService.resolveChildWait(child.task.taskId, 'succeeded')
    const result = await pending as {
      task: { taskId: string; status: string; title?: string }
      timedOut: boolean
      waitId?: string
      resultPath?: string
    }
    expect(result).toMatchObject({
      timedOut: false,
      resultPath: child.task.resultPath ?? '/shared/worker-a/tasks/child/result.md',
      task: { taskId: child.task.taskId, status: 'succeeded', title: 'child result work' },
    })
    expect(result.waitId).toBeTruthy()
  })

  it('supports Secretary federation send and automatic federated reply routing', async () => {
    const { service, groups, sessions, topics, federation, teamLeadGrantService } = await setup()
    await topics.save({
      id: 'topic-beta', title: 'Team Beta',
      status: 'active',
      createdAt: 2_000, updatedAt: 2_000, lastActiveAt: 2_000,
    })
    await groups.save({
      id: 'team-beta', schema: 1, name: 'Team Beta', kind: 'team', scope: { kind: 'owner' },
      visibility: 'private', capabilities: [], enabled: true, topicId: 'topic-beta',
      createdBy: 'owner', createdAt: 2_000, updatedAt: 2_000,
    })
    await groups.saveMember({ groupId: 'team-beta', agentId: secretaryB.id, enabled: true, addedBy: 'owner', addedAt: 2_000 })
    await teamLeadGrantService.create({
      scope: { kind: 'team', teamGroupId: 'team-beta' },
      leaderAgentId: secretaryB.id,
    }, 'owner')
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

  it('does not let a Worker gain coordinator authority from task.coordinatorAgentId or task.agentId', async () => {
    const { service, tasks, taskSubmission } = await setup()
    const root = await taskSubmission.submit({
      request: 'worker-owned root task',
      topicId: 'topic-alpha',
      agentId: workerA.id,
      sessionMode: 'new',
    })
    const rootTask = await tasks.get(root.task.taskId)
    await tasks.save({
      ...rootTask!,
      teamGroupId: 'team-alpha',
      coordinatorAgentId: workerA.id,
    })
    await expect(service.execute('team_delegate_task', actor(workerA.id, 'tool-worker-task-lead', {
      taskId: root.task.taskId,
      topicId: 'topic-alpha',
    }), {
      teamId: 'team-alpha',
      workerAgentId: workerB.id,
      request: 'worker must not delegate',
    })).rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/current Team Coordinator/) })

    // The current Team Coordinator can still delegate, and audit metadata uses
    // the real Team Coordinator rather than the task's executor.
    const delegated = await service.execute('team_delegate_task', actor(secretary.id, 'tool-current-coordinator-delegate'), {
      teamId: 'team-alpha',
      workerAgentId: workerA.id,
      request: 'coordinator delegated work',
    }) as { task: { agentId?: string; coordinatorAgentId?: string } }
    expect(delegated.task).toMatchObject({
      agentId: workerA.id,
      coordinatorAgentId: secretary.id,
    })
  })

  it('switches Team Coordinator authority immediately without changing Agent registrations', async () => {
    const { service, groups, teamLeadGrantService } = await setup()
    await service.execute('team_list_members', actor(secretary.id, 'tool-members-before'), { teamId: 'team-alpha' })
    await teamLeadGrantService.setTeamCoordinator('team-alpha', workerA.id, 'owner')
    const group = await groups.get('team-alpha')
    expect(group?.coordinatorAgentId).toBe(workerA.id)
    await expect(service.execute('team_delegate_task', actor(secretary.id, 'tool-old-coordinator-delegate'), {
      teamId: 'team-alpha',
      workerAgentId: workerB.id,
      request: 'old coordinator must lose authority',
    })).rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/current Team Coordinator/) })
    await expect(service.execute('team_list_members', actor(workerA.id, 'tool-new-coordinator-members'), {
      teamId: 'team-alpha',
    })).resolves.toBeDefined()
  })

  it('enforces TeamLeadGrant permissions and delegation fanout/depth limits', async () => {
    const { service, groups, teamLeadGrantService, tasks, taskSubmission } = await setup()
    const group = await groups.get('team-alpha')
    // Replace the default all-permission grant with a restrictive one.
    const active = await teamLeadGrantService.activeTeamLead('team-alpha')
    expect(active).toBeDefined()
    await teamLeadGrantService.revoke(active!.id, 'owner')
    await groups.save({ ...group!, coordinatorAgentId: secretary.id })
    await teamLeadGrantService.create({
      scope: { kind: 'team', teamGroupId: 'team-alpha' },
      leaderAgentId: secretary.id,
      permissions: ['team.message_workers'],
      maxDelegationDepth: 1,
      maxFanout: 1,
    }, 'owner')
    await expect(service.execute('team_delegate_task', actor(secretary.id, 'tool-no-delegate-permission'), {
      teamId: 'team-alpha',
      workerAgentId: workerA.id,
      request: 'must fail because delegate permission was not granted',
    })).rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/team.delegate_task/) })

    // Restore delegate permission and check maxFanout=1.
    const restrictive = await teamLeadGrantService.activeTeamLead('team-alpha')
    await teamLeadGrantService.revoke(restrictive!.id, 'owner')
    await groups.save({ ...group!, coordinatorAgentId: secretary.id })
    await teamLeadGrantService.create({
      scope: { kind: 'team', teamGroupId: 'team-alpha' },
      leaderAgentId: secretary.id,
      permissions: ['team.delegate_task'],
      maxDelegationDepth: 1,
      maxFanout: 1,
    }, 'owner')
    const first = await service.execute('team_delegate_task', actor(secretary.id, 'tool-fanout-1'), {
      teamId: 'team-alpha',
      workerAgentId: workerA.id,
      request: 'first child',
    }) as { task: { taskId: string } }
    await expect(service.execute('team_delegate_task', actor(secretary.id, 'tool-fanout-2'), {
      teamId: 'team-alpha',
      workerAgentId: workerB.id,
      request: 'second child exceeds fanout',
    })).rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/fanout/) })

    // A parent task at depth 1 must not produce a depth-2 child under maxDepth=1.
    const parent = await taskSubmission.submit({
      request: 'parent task',
      topicId: 'topic-alpha',
      agentId: secretary.id,
      sessionMode: 'new',
    })
    const parentTask = await tasks.get(parent.task.taskId)
    await tasks.save({ ...parentTask!, teamGroupId: 'team-alpha', delegationDepth: 1 })
    await expect(service.execute('team_delegate_task', actor(secretary.id, 'tool-depth-2', {
      taskId: parent.task.taskId,
      topicId: 'topic-alpha',
    }), {
      teamId: 'team-alpha',
      workerAgentId: workerB.id,
      request: 'depth 2 should fail',
    })).rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/delegation depth/) })
    expect(first.task.taskId).toBeTypeOf('string')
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
  it('delegates group backup tools to the shared backup handlers', async () => {
    const preview: GroupBackupPreviewView = {
      previewId: 'preview-1', schema: 1, groupId: 'team-alpha', generatedAt: 1_000,
      sources: [], fileCount: 0, totalBytes: 0, warnings: [], scopeDigest: 'a'.repeat(64),
    }
    const job: GroupBackupJobView = {
      id: 'job-1', schema: 1, groupId: 'team-alpha',
      requestedBy: { kind: 'agent', id: secretary.id, channel: 'agent' },
      mode: 'full', state: 'queued',
      progress: { filesTotal: 0, filesDone: 0, bytesTotal: 0, bytesUploaded: 0 },
      createdAt: 1_000,
    }
    const calls: string[] = []
    const { service } = await setup(undefined, {
      async preview(groupId, actor) {
        calls.push(`preview:${groupId}:${actor.id}`)
        return preview
      },
      async start(groupId, input, actor) {
        calls.push(`start:${groupId}:${input.previewId}:${actor.id}`)
        return job
      },
      async list(groupId) {
        calls.push(`list:${groupId}`)
        return [job]
      },
      async get(groupId, jobId) {
        calls.push(`get:${groupId}:${jobId}`)
        return job
      },
      async requestRestore(groupId, input, actor) {
        calls.push(`restore:${groupId}:${input.snapshotId}:${actor.id}`)
        return {
          id: 'restore-1', schema: 1, groupId, snapshotId: input.snapshotId,
          requestedBy: { kind: 'agent', id: actor.id, channel: 'agent' },
          mode: input.mode ?? 'restore-to-new-path', state: 'pending_approval', createdAt: 1_000, updatedAt: 1_000,
        }
      },
    })
    expect(await service.execute('team_backup_preview', actor(secretary.id, 'tool-backup-preview'), { teamId: 'team-alpha' })).toEqual(preview)
    expect(await service.execute('team_backup_run', actor(secretary.id, 'tool-backup-run'), {
      teamId: 'team-alpha', previewId: 'preview-1', scopeDigest: 'a'.repeat(64),
    })).toEqual(job)
    expect(await service.execute('team_backup_list', actor(secretary.id, 'tool-backup-list'), { teamId: 'team-alpha' })).toEqual([job])
    expect(await service.execute('team_backup_status', actor(secretary.id, 'tool-backup-status'), { teamId: 'team-alpha', jobId: 'job-1' })).toEqual(job)
    expect(await service.execute('team_restore_request', actor(secretary.id, 'tool-restore-request'), { teamId: 'team-alpha', snapshotId: 'snap-1' })).toMatchObject({ state: 'pending_approval', snapshotId: 'snap-1' })
    expect(calls).toEqual([
      `preview:team-alpha:${secretary.id}`,
      `start:team-alpha:preview-1:${secretary.id}`,
      'list:team-alpha',
      'get:team-alpha:job-1',
      `restore:team-alpha:snap-1:${secretary.id}`,
    ])
    await expect(service.execute('team_backup_preview', actor(workerA.id, 'tool-backup-worker'), { teamId: 'team-alpha' })).rejects.toThrow('only the current leader/secretary')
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

  it('resolves recipient.kind=coordinator at call time after a Coordinator switch', async () => {
    const { service, teamLeadGrantService, communications } = await setup()
    await teamLeadGrantService.setTeamCoordinator('team-alpha', workerA.id, 'owner')
    const sent = await service.execute('team_send_message', actor(workerB.id, 'tool-send-coordinator-kind'), {
      teamId: 'team-alpha',
      recipient: { kind: 'coordinator' },
      kind: 'coordination.notice',
      text: 'hello current coordinator',
    }) as { messages: readonly { id: string; recipientAgentId: string }[] }
    expect(sent.messages).toMatchObject([{ recipientAgentId: workerA.id }])
    expect((await communications.get(sent.messages[0]!.id))?.recipient.agentId).toBe(workerA.id)

    // A Coordinator cannot address itself through the coordinator alias.
    await expect(service.execute('team_send_message', actor(workerA.id, 'tool-self-coordinator'), {
      teamId: 'team-alpha',
      recipient: { kind: 'coordinator' },
      kind: 'coordination.notice',
      text: 'self',
    })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('rejects replies to an old Coordinator thread after a Coordinator switch', async () => {
    const { service, teamLeadGrantService } = await setup()
    const request = await service.execute('team_send_message', actor(secretary.id, 'tool-old-coordinator-request'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: workerB.id },
      kind: 'coordination.request',
      text: 'old coordinator request',
    }) as { messages: readonly { id: string }[] }
    await teamLeadGrantService.setTeamCoordinator('team-alpha', workerA.id, 'owner')
    await expect(service.execute('team_reply_message', actor(workerB.id, 'tool-reply-old-coordinator'), {
      messageId: request.messages[0]!.id,
      text: 'reply after switch',
    })).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringMatching(/Coordinator changed since message/),
    })
  })

  it('lists team-scoped shared workspaces and lets only the Coordinator grant or revoke access', async () => {
    const teamShared: SharedWorkspaceView = {
      id: 'team-shared',
      name: 'Team Shared',
      ownerAgentId: secretary.id,
      mountPath: '/shared/team-shared',
      createdAt: 1,
      updatedAt: 1,
      bindings: [{ agentId: secretary.id, sandboxName: secretary.sandboxName!, mode: 'rw', sandboxStatus: 'stopped' }],
    }
    const foreignShared: SharedWorkspaceView = {
      id: 'foreign-shared',
      name: 'Foreign Shared',
      ownerAgentId: 'outsider',
      mountPath: '/shared/foreign-shared',
      createdAt: 1,
      updatedAt: 1,
      bindings: [{ agentId: 'outsider', sandboxName: 'sbx-outsider', mode: 'rw', sandboxStatus: 'stopped' }],
    }
    const ownerlessForeign: SharedWorkspaceView = {
      id: 'ownerless-foreign',
      name: 'Ownerless Foreign',
      mountPath: '/shared/ownerless-foreign',
      createdAt: 1,
      updatedAt: 1,
      bindings: [{ agentId: 'outsider', sandboxName: 'sbx-outsider', mode: 'ro', sandboxStatus: 'stopped' }],
    }
    const grants: Array<{ readonly resourceId: string; readonly agentId: string; readonly mode: string; readonly rebind: boolean }> = []
    const revokes: Array<{ readonly resourceId: string; readonly agentId: string; readonly rebind?: boolean }> = []
    const sharedWorkspaces: TeamToolSharedWorkspaceAccess = {
      list: async () => [teamShared, foreignShared, ownerlessForeign],
      bind: async (resourceId, agentId, input) => {
        grants.push({ resourceId, agentId, mode: input.mode, rebind: input.rebind === true })
        return {
          ...teamShared,
          bindings: [
            ...teamShared.bindings,
            { agentId, sandboxName: 'sbx-worker-b', mode: input.mode, sandboxStatus: 'running' },
          ],
        }
      },
      unbind: async (resourceId, agentId, options) => {
        revokes.push({ resourceId, agentId, ...(options.rebind === undefined ? {} : { rebind: options.rebind }) })
        return { ...teamShared, bindings: teamShared.bindings }
      },
    }
    const { service } = await setup(undefined, undefined, undefined, sharedWorkspaces)

    const coordinatorList = await service.execute('team_shared_workspace', actor(secretary.id, 'tool-shared-list'), {
      teamId: 'team-alpha',
      action: 'list',
    }) as { workspaces: readonly { resourceId: string }[] }
    expect(coordinatorList.workspaces.map(item => item.resourceId)).toEqual(['team-shared'])
    await expect(service.execute('team_shared_workspace', actor(secretary.id, 'tool-shared-foreign-grant'), {
      teamId: 'team-alpha',
      action: 'grant',
      resourceId: 'ownerless-foreign',
      targetAgentId: workerB.id,
      mode: 'ro',
    })).rejects.toMatchObject({ code: 'forbidden' })

    const workerList = await service.execute('team_shared_workspace', actor(workerB.id, 'tool-shared-worker-list'), {
      teamId: 'team-alpha',
      action: 'list',
    }) as { workspaces: readonly { resourceId: string }[] }
    expect(workerList.workspaces).toEqual([])

    await expect(service.execute('team_shared_workspace', actor(workerB.id, 'tool-shared-worker-grant'), {
      teamId: 'team-alpha',
      action: 'grant',
      resourceId: 'team-shared',
      targetAgentId: workerA.id,
      mode: 'ro',
    })).rejects.toMatchObject({ code: 'conflict' })

    const granted = await service.execute('team_shared_workspace', actor(secretary.id, 'tool-shared-grant'), {
      teamId: 'team-alpha',
      action: 'grant',
      resourceId: 'team-shared',
      targetAgentId: workerB.id,
      mode: 'ro',
    }) as { workspaces: readonly { resourceId: string; bindings: readonly { agentId: string; mode: string }[] }[] }
    expect(granted.workspaces[0]?.bindings).toContainEqual(expect.objectContaining({
      agentId: workerB.id,
      mode: 'ro',
    }))

    await service.execute('team_shared_workspace', actor(secretary.id, 'tool-shared-revoke'), {
      teamId: 'team-alpha',
      action: 'revoke',
      resourceId: 'team-shared',
      targetAgentId: workerB.id,
    })

    expect(grants).toEqual([
      { resourceId: 'team-shared', agentId: workerB.id, mode: 'ro', rebind: true },
    ])
    expect(revokes).toEqual([
      { resourceId: 'team-shared', agentId: workerB.id, rebind: true },
    ])
  })

  it('appends mounted shared workspace references to delegated tasks and Team messages', async () => {
    const workspace: SharedWorkspaceView = {
      id: 'team-shared',
      name: 'Team Shared',
      ownerAgentId: secretary.id,
      mountPath: '/shared/team-shared',
      createdAt: 1,
      updatedAt: 1,
      bindings: [
        { agentId: secretary.id, sandboxName: secretary.sandboxName!, mode: 'rw', sandboxStatus: 'running' },
        { agentId: workerB.id, sandboxName: workerB.sandboxName!, mode: 'ro', sandboxStatus: 'running' },
      ],
    }
    const sharedWorkspaces: TeamToolSharedWorkspaceAccess = {
      list: async () => [workspace],
      bind: async () => workspace,
      unbind: async () => workspace,
    }
    const { service, communications, requests } = await setup(undefined, undefined, undefined, sharedWorkspaces)

    const delegated = await service.execute('team_delegate_task', actor(secretary.id, 'tool-shared-delegate'), {
      teamId: 'team-alpha',
      workerAgentId: workerB.id,
      request: 'Inspect the prepared workspace.',
      sharedWorkspaces: ['team-shared'],
    }) as { task: { taskId: string } }
    expect(await requests.get(delegated.task.taskId)).toContain('[SHE shared workspaces]')
    expect(await requests.get(delegated.task.taskId)).toContain('/shared/team-shared')

    const sent = await service.execute('team_send_message', actor(secretary.id, 'tool-shared-send'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: workerB.id },
      kind: 'coordination.request',
      text: 'Read the shared input.',
      sharedWorkspaces: ['team-shared'],
    }) as { messages: readonly { id: string }[] }
    const message = await communications.get(sent.messages[0]!.id)
    expect(message?.payload).toMatchObject({
      type: 'text',
      text: expect.stringContaining('/shared/team-shared'),
    })

    await expect(service.execute('team_send_message', actor(secretary.id, 'tool-shared-unmounted'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: workerA.id },
      kind: 'coordination.request',
      text: 'Read the shared input.',
      sharedWorkspaces: ['team-shared'],
    })).rejects.toMatchObject({ code: 'conflict' })
  })

})
