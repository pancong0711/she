import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentGroupRepository,
  InMemoryAgentSessionRepository,
  InMemoryCommunicationRepository,
  InMemoryEventStore,
  SequentialIdGenerator,
} from '@she/control'
import type { AgentInstanceView, TeamToolActorContext } from '@she/protocol'
import { CoordinationService } from '../src/coordination-service.js'
import { TeamToolService } from '../src/team-tool-service.js'

const secretary: AgentInstanceView = {
  id: 'secretary-a', displayName: 'Secretary A', kind: 'dsh', adapterId: 'dsh', runtime: 'sandbox',
  sandboxName: 'sbx-secretary-a', health: 'healthy', enabled: true, agentRole: 'secretary', capabilities: ['agent.prompt'],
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

function actor(agentId: string, requestId: string): TeamToolActorContext {
  return { requestId, agentId, sessionId: `session-${agentId}`, promptId: `prompt-${requestId}` }
}

async function setup(limits?: { readonly maxMessagesPerMinute?: number; readonly maxTextBytes?: number; readonly maxWorkers?: number }) {
  const groups = new InMemoryAgentGroupRepository()
  const sessions = new InMemoryAgentSessionRepository()
  const communications = new InMemoryCommunicationRepository()
  const events = new InMemoryEventStore()
  const ids = new SequentialIdGenerator()
  let now = 1_000
  const agents = new Map([secretary, workerA, workerB, workerOffline].map(agent => [agent.id, agent]))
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
  const service = new TeamToolService({
    clock: { now: () => now },
    ids,
    groups,
    sessions,
    communications,
    coordinations,
    events,
    getAgent: async agentId => agents.get(agentId),
    ...(limits === undefined ? {} : { limits }),
  })
  return { service, groups, communications, events, advance: (ms: number) => { now += ms } }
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
    expect(result.messages.map(message => message.recipientAgentId).sort()).toEqual([workerA.id, workerB.id])
    expect(result.skipped).toEqual([{ agentId: workerOffline.id, reason: 'no active session' }])
    const stored = await communications.list({ recipientGroupId: 'team-alpha', limit: 10 })
    expect(stored).toHaveLength(2)
    expect(stored.every(message => message.correlation.threadId === 'coordination:tool-send-all')).toBe(true)
  })

  it('returns skipped instead of failing when a direct recipient has no active session', async () => {
    const { service } = await setup()
    const result = await service.execute('team_send_message', actor(secretary.id, 'tool-send-offline'), {
      teamId: 'team-alpha',
      recipient: { kind: 'agent', agentId: workerOffline.id },
      kind: 'coordination.notice',
      text: 'Please report when online.',
    }) as { messages: readonly unknown[]; skipped: readonly { agentId: string; reason: string }[] }
    expect(result.messages).toEqual([])
    expect(result.skipped).toEqual([{ agentId: workerOffline.id, reason: 'no active session' }])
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
