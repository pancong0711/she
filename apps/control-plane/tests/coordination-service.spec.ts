import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentGroupRepository,
  InMemoryAgentSessionRepository,
  InMemoryCommunicationRepository,
  InMemoryEventStore,
  SequentialIdGenerator,
} from '@she/control'
import type { AgentInstanceView } from '@she/protocol'
import { CoordinationService } from '../src/coordination-service.js'

const secretary: AgentInstanceView = {
  id: 'secretary-a', displayName: 'Secretary A', kind: 'dsh', adapterId: 'dsh', runtime: 'sandbox',
  sandboxName: 'sbx-secretary-a', health: 'healthy', enabled: true, agentRole: 'secretary', capabilities: ['agent.prompt'],
}
const workerA: AgentInstanceView = {
  id: 'worker-a', displayName: 'Worker A', kind: 'dsh', adapterId: 'dsh', runtime: 'sandbox',
  sandboxName: 'sbx-worker-a', health: 'healthy', enabled: true, agentRole: 'worker', capabilities: ['agent.prompt'],
  capabilityProfile: {
    canExecute: true, canBeEntry: true, canCoordinate: true, teamTools: 'full',
    teamToolsPolicy: 'coordinator', source: 'probe',
  },
}
const workerB: AgentInstanceView = {
  id: 'worker-b', displayName: 'Worker B', kind: 'dsh', adapterId: 'dsh', runtime: 'sandbox',
  sandboxName: 'sbx-worker-b', health: 'healthy', enabled: true, agentRole: 'worker', capabilities: ['agent.prompt'],
}
const outsider: AgentInstanceView = {
  id: 'outsider', displayName: 'Outsider', kind: 'dsh', adapterId: 'dsh', runtime: 'sandbox',
  sandboxName: 'sbx-outsider', health: 'healthy', enabled: true, agentRole: 'worker', capabilities: ['agent.prompt'],
}

async function setup() {
  const groups = new InMemoryAgentGroupRepository()
  const sessions = new InMemoryAgentSessionRepository()
  const communications = new InMemoryCommunicationRepository()
  const events = new InMemoryEventStore()
  const ids = new SequentialIdGenerator()
  let now = 1_000
  const agents = new Map([secretary, workerA, workerB, outsider].map(agent => [agent.id, agent]))
  await groups.save({
    id: 'team-alpha', schema: 1, name: 'Team Alpha', kind: 'team', scope: { kind: 'owner' },
    visibility: 'private', capabilities: [], enabled: true, coordinatorAgentId: secretary.id,
    createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
  })
  for (const [index, agentId] of ['secretary-a', 'worker-a', 'worker-b'].entries()) {
    await groups.saveMember({ groupId: 'team-alpha', agentId, enabled: true, addedBy: 'owner', addedAt: 1_001 + index })
  }
  for (const agentId of ['secretary-a', 'worker-a']) {
    await sessions.save({
      id: `session-${agentId}`, topicId: 'topic-1', agentId, adapterId: 'dsh', workspaceKey: 'workspace',
      externalSessionId: `external-${agentId}`, state: 'idle', createdAt: 1_000, updatedAt: 1_000,
    })
  }
  const service = new CoordinationService({
    clock: { now: () => now },
    ids,
    groups,
    sessions,
    communications,
    events,
    getAgent: async agentId => agents.get(agentId),
  })
  return { service, groups, sessions, communications, events, advance: (ms: number) => { now += ms }, now: () => now }
}

describe('CoordinationService', () => {
  it('allows Worker -> Secretary and enqueues a durable inbox message', async () => {
    const { service, communications, events } = await setup()
    const result = await service.send({
      requestId: 'req-worker-question',
      senderAgentId: workerA.id,
      senderSessionId: 'session-worker-a',
      groupId: 'team-alpha',
      target: { kind: 'agent', agentId: secretary.id },
      kind: 'coordination.request',
      text: '请补充数据库迁移约束',
      topicId: 'topic-1',
    })
    expect(result.skipped).toEqual([])
    expect(result.messages).toMatchObject([{
      kind: 'coordination.request',
      recipientAgentId: secretary.id,
      recipientGroupId: 'team-alpha',
      state: 'queued',
    }])
    const rows = await communications.list({ recipientAgentId: secretary.id, limit: 10 })
    expect(rows).toMatchObject([{
      kind: 'coordination.request',
      deliveryClass: 'inbox',
      sender: { agentId: workerA.id, role: 'worker' },
      recipient: { agentId: secretary.id, sessionId: 'session-secretary-a', role: 'secretary', groupId: 'team-alpha' },
      correlation: { topicId: 'topic-1', threadId: 'coordination:req-worker-question' },
    }])
    expect((await events.readAfter(null)).events.some(item => item.event.type === 'communication.enqueued')).toBe(true)
  })

  it('fans a Secretary notice out to each eligible team member with independent messages', async () => {
    const { service, communications } = await setup()
    const result = await service.send({
      requestId: 'req-team-notice',
      senderAgentId: secretary.id,
      senderSessionId: 'session-secretary-a',
      groupId: 'team-alpha',
      target: { kind: 'group', groupId: 'team-alpha' },
      kind: 'coordination.notice',
      text: '明天 10:00 前提交结果',
    })
    expect(result.messages).toHaveLength(1)
    expect(result.messages[0]).toMatchObject({ recipientAgentId: workerA.id })
    expect(result.skipped).toMatchObject([{ agentId: workerB.id, reason: 'no active session' }])
    const toWorkerA = await communications.list({ recipientAgentId: workerA.id, limit: 10 })
    expect(toWorkerA).toHaveLength(1)
    expect(toWorkerA[0]).toMatchObject({ kind: 'coordination.notice', sender: { role: 'secretary' } })
  })

  it('rejects worker-to-worker coordination and cross-group targets', async () => {
    const { service } = await setup()
    await expect(service.send({
      requestId: 'req-worker-worker',
      senderAgentId: workerA.id,
      groupId: 'team-alpha',
      target: { kind: 'agent', agentId: workerB.id },
      kind: 'coordination.notice',
      text: 'should fail',
    })).rejects.toMatchObject({ code: 'conflict' })

    await expect(service.send({
      requestId: 'req-outsider',
      senderAgentId: secretary.id,
      groupId: 'team-alpha',
      target: { kind: 'agent', agentId: outsider.id },
      kind: 'coordination.request',
      text: 'cross group',
    })).rejects.toMatchObject({ code: 'conflict' })
    await expect(service.send({
      requestId: 'req-group-mismatch',
      senderAgentId: secretary.id,
      groupId: 'team-alpha',
      target: { kind: 'group', groupId: 'team-beta' },
      kind: 'coordination.notice',
      text: 'mismatch',
    })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('uses the TeamGroup Topic association for session resolution and rejects mismatched explicit topics', async () => {
    const { service, groups, sessions, communications } = await setup()
    const group = await groups.get('team-alpha')
    expect(group).toBeDefined()
    await groups.save({ ...group!, topicId: 'topic-1' })
    await sessions.save({
      id: 'session-worker-a-other', topicId: 'topic-2', agentId: workerA.id, adapterId: 'dsh', workspaceKey: 'workspace',
      externalSessionId: 'external-worker-a-other', state: 'idle', createdAt: 2_000, updatedAt: 2_000,
    })

    const result = await service.send({
      requestId: 'req-topic-fallback',
      senderAgentId: secretary.id,
      groupId: 'team-alpha',
      target: { kind: 'agent', agentId: workerA.id },
      kind: 'coordination.notice',
      text: 'use the linked topic',
    })
    expect(result.messages).toHaveLength(1)
    const rows = await communications.list({ recipientAgentId: workerA.id, limit: 10 })
    expect(rows[0]).toMatchObject({
      correlation: { topicId: 'topic-1', threadId: 'coordination:req-topic-fallback' },
      recipient: { sessionId: 'session-worker-a' },
    })
    await expect(service.send({
      requestId: 'req-topic-mismatch',
      senderAgentId: secretary.id,
      groupId: 'team-alpha',
      target: { kind: 'agent', agentId: workerA.id },
      kind: 'coordination.notice',
      text: 'wrong topic',
      topicId: 'topic-2',
    })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('threads replies to the original sender and enforces reply scope', async () => {
    const { service, communications } = await setup()
    const request = await service.send({
      requestId: 'req-thread-root',
      senderAgentId: secretary.id,
      senderSessionId: 'session-secretary-a',
      groupId: 'team-alpha',
      target: { kind: 'agent', agentId: workerA.id },
      kind: 'coordination.request',
      text: 'Please report status.',
    })
    const parentId = request.messages[0]?.id
    expect(parentId).toBeDefined()
    const parent = await communications.get(parentId!)
    expect(parent?.correlation.threadId).toBe('coordination:req-thread-root')

    const reply = await service.send({
      requestId: 'req-thread-reply',
      senderAgentId: workerA.id,
      senderSessionId: 'session-worker-a',
      groupId: 'team-alpha',
      target: { kind: 'agent', agentId: secretary.id },
      kind: 'coordination.response',
      text: 'Status is green.',
      replyToMessageId: parentId,
    })
    expect(reply.messages[0]).toMatchObject({
      parentMessageId: parentId,
      threadId: 'coordination:req-thread-root',
      senderAgentId: workerA.id,
      recipientAgentId: secretary.id,
    })
    const storedReply = await communications.get(reply.messages[0]!.id)
    expect(storedReply).toMatchObject({
      correlation: {
        threadId: 'coordination:req-thread-root',
        parentMessageId: parentId,
      },
    })

    await expect(service.send({
      requestId: 'req-thread-wrong-sender',
      senderAgentId: secretary.id,
      groupId: 'team-alpha',
      target: { kind: 'agent', agentId: workerA.id },
      kind: 'coordination.notice',
      text: 'not the original recipient',
      replyToMessageId: parentId,
    })).rejects.toMatchObject({ code: 'conflict' })

    await expect(service.send({
      requestId: 'req-thread-wrong-target',
      senderAgentId: workerA.id,
      groupId: 'team-alpha',
      target: { kind: 'agent', agentId: workerB.id },
      kind: 'coordination.notice',
      text: 'wrong target',
      replyToMessageId: parentId,
    })).rejects.toMatchObject({ code: 'conflict' })

    await expect(service.send({
      requestId: 'req-thread-group-target',
      senderAgentId: workerA.id,
      groupId: 'team-alpha',
      target: { kind: 'group', groupId: 'team-alpha' },
      kind: 'coordination.notice',
      text: 'group reply',
      replyToMessageId: parentId,
    })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('creates a deferred message when a recipient has no session and deferral is enabled', async () => {
    const { service, communications } = await setup()
    const result = await service.send({
      requestId: 'req-deferred',
      senderAgentId: secretary.id,
      senderSessionId: 'session-secretary-a',
      groupId: 'team-alpha',
      target: { kind: 'agent', agentId: workerB.id },
      kind: 'coordination.notice',
      text: 'Deliver when the worker session appears.',
    }, { allowAllSkipped: true, deferNoSession: true })
    expect(result.skipped).toEqual([])
    expect(result.messages[0]).toMatchObject({ state: 'deferred', recipientAgentId: workerB.id })
    expect(result.messages[0]?.expiresAt).toBeGreaterThan(1_000)
    expect((await communications.get(result.messages[0]!.id))?.recipient.sessionId).toBeUndefined()
  })

  it('deduplicates repeated request ids per recipient', async () => {
    const { service, communications } = await setup()
    const input = {
      requestId: 'req-idempotent',
      senderAgentId: secretary.id,
      groupId: 'team-alpha',
      target: { kind: 'agent', agentId: workerA.id } as const,
      kind: 'coordination.request' as const,
      text: 'please report progress',
    }
    const first = await service.send(input)
    const second = await service.send(input)
    expect(second.messages[0]?.id).toBe(first.messages[0]?.id)
    expect(await communications.list({ recipientAgentId: workerA.id, limit: 10 })).toHaveLength(1)
  })

  it('uses TeamGroup.coordinatorAgentId as the only role authority, not legacy agentRole', async () => {
    const { service, groups } = await setup()
    const group = await groups.get('team-alpha')
    // workerA still has legacy agentRole='worker', but is the unique current
    // Team Coordinator in the authoritative TeamGroup field.
    await groups.save({ ...group!, coordinatorAgentId: workerA.id })
    const result = await service.send({
      requestId: 'req-authoritative-coordinator',
      senderAgentId: workerA.id,
      groupId: 'team-alpha',
      target: { kind: 'group', groupId: 'team-alpha' },
      kind: 'coordination.notice',
      text: 'coordinator broadcast',
    })
    expect(result.messages.length).toBeGreaterThan(0)
    expect(result.messages.every(message => message.senderAgentId === workerA.id)).toBe(true)
    // The former coordinator is now a worker and the current coordinator is
    // the only recipient it may directly address.
    await expect(service.send({
      requestId: 'req-former-coordinator-to-worker',
      senderAgentId: secretary.id,
      groupId: 'team-alpha',
      target: { kind: 'agent', agentId: workerB.id },
      kind: 'coordination.notice',
      text: 'not allowed',
    })).rejects.toMatchObject({ code: 'conflict' })
  })
})
