import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentGroupRepository,
  InMemoryAgentSessionRepository,
  InMemoryCommunicationRepository,
  InMemoryEventStore,
  InMemoryTeamFederationLinkRepository,
  InMemoryTeamLeadGrantRepository,
  InMemoryTaskRepository,
  SequentialIdGenerator,
} from '@she/control'
import type { AgentInstanceView } from '@she/protocol'
import { FederationService } from '../src/federation-service.js'
import { TeamLeadGrantService } from '../src/team-lead-grant-service.js'

const secretaryA: AgentInstanceView = {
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

async function setup() {
  const groups = new InMemoryAgentGroupRepository()
  const links = new InMemoryTeamFederationLinkRepository()
  const teamLeadGrants = new InMemoryTeamLeadGrantRepository()
  const sessions = new InMemoryAgentSessionRepository()
  const communications = new InMemoryCommunicationRepository()
  const events = new InMemoryEventStore()
  const ids = new SequentialIdGenerator()
  let now = 1_000
  const agents = new Map([secretaryA, secretaryB, workerA].map(agent => [agent.id, agent]))
  for (const [index, team] of [
    { id: 'team-a', name: 'Team A', topicId: 'topic-a', secretary: secretaryA, worker: workerA },
    { id: 'team-b', name: 'Team B', topicId: 'topic-b', secretary: secretaryB },
  ].entries()) {
    await groups.save({
      id: team.id, schema: 1, name: team.name, kind: 'team', scope: { kind: 'owner' },
      visibility: 'private', capabilities: [], enabled: true, topicId: team.topicId,
      createdBy: 'owner', createdAt: 1_000 + index, updatedAt: 1_000 + index,
    })
    await groups.saveMember({ groupId: team.id, agentId: team.secretary.id, enabled: true, addedBy: 'owner', addedAt: 1_000 })
    await sessions.save({
      id: `session-${team.secretary.id}`, topicId: team.topicId, agentId: team.secretary.id, adapterId: 'fake',
      workspaceKey: 'workspace', externalSessionId: `external-${team.secretary.id}`, state: 'idle', createdAt: 1_000, updatedAt: 1_000,
    })
    if (team.worker !== undefined) {
      await groups.saveMember({ groupId: team.id, agentId: team.worker.id, enabled: true, addedBy: 'owner', addedAt: 1_001 })
      await sessions.save({
        id: `session-${team.worker.id}`, topicId: team.topicId, agentId: team.worker.id, adapterId: 'fake',
        workspaceKey: 'workspace', externalSessionId: `external-${team.worker.id}`, state: 'idle', createdAt: 1_000, updatedAt: 1_000,
      })
    }
  }
  const taskRepository = new InMemoryTaskRepository()
  const teamLeadGrantService = new TeamLeadGrantService({
    grants: teamLeadGrants,
    groups,
    tasks: taskRepository,
    getAgent: async agentId => agents.get(agentId),
    clock: { now: () => now },
    ids,
    events,
  })
  await teamLeadGrantService.create({ scope: { kind: 'team', teamGroupId: 'team-a' }, leaderAgentId: secretaryA.id }, 'owner')
  await teamLeadGrantService.create({ scope: { kind: 'team', teamGroupId: 'team-b' }, leaderAgentId: secretaryB.id }, 'owner')
  const service = new FederationService({
    clock: { now: () => now },
    ids,
    groups,
    links,
    sessions,
    communications,
    events,
    getAgent: async agentId => agents.get(agentId),
    teamLeadGrants: teamLeadGrantService,
  })
  return { service, groups, links, sessions, communications, events, advance: (ms: number) => { now += ms } }
}

describe('FederationService', () => {
  it('creates directional links, lists peers and threads Secretary↔Secretary messages', async () => {
    const { service, communications } = await setup()
    const outbound = await service.createLink({
      sourceGroupId: 'team-a', targetGroupId: 'team-b', allowedKinds: ['coordination.request', 'coordination.response'],
    }, 'owner')
    await service.createLink({
      sourceGroupId: 'team-b', targetGroupId: 'team-a', allowedKinds: ['coordination.request', 'coordination.response'],
    }, 'owner')
    const peers = await service.listPeers(secretaryA.id)
    expect(peers).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceGroupId: 'team-a', teamId: 'team-b', direction: 'outbound' }),
      expect.objectContaining({ sourceGroupId: 'team-a', teamId: 'team-b', direction: 'inbound' }),
    ]))

    const sent = await service.send({
      requestId: 'fed-request-1',
      senderAgentId: secretaryA.id,
      senderSessionId: `session-${secretaryA.id}`,
      sourceGroupId: 'team-a',
      targetGroupId: 'team-b',
      kind: 'coordination.request',
      text: 'Can your team review this?',
    })
    expect(sent.message).toMatchObject({
      kind: 'coordination.request',
      senderAgentId: secretaryA.id,
      recipientAgentId: secretaryB.id,
      recipientGroupId: 'team-b',
    })
    const stored = await communications.get(sent.message.id)
    expect(stored).toMatchObject({
      sender: { agentId: secretaryA.id, role: 'secretary', groupId: 'team-a', sessionId: `session-${secretaryA.id}` },
      recipient: { agentId: secretaryB.id, role: 'secretary', groupId: 'team-b', sessionId: `session-${secretaryB.id}` },
      correlation: { topicId: 'topic-b', threadId: 'federation:team-a:team-b:fed-request-1' },
    })

    const reply = await service.send({
      requestId: 'fed-reply-1',
      senderAgentId: secretaryB.id,
      senderSessionId: `session-${secretaryB.id}`,
      sourceGroupId: 'team-b',
      targetGroupId: 'team-a',
      kind: 'coordination.response',
      text: 'Review complete.',
      replyToMessageId: sent.message.id,
    })
    expect(reply.message).toMatchObject({
      kind: 'coordination.response',
      senderAgentId: secretaryB.id,
      recipientAgentId: secretaryA.id,
      recipientGroupId: 'team-a',
      parentMessageId: sent.message.id,
      threadId: 'federation:team-a:team-b:fed-request-1',
    })
    expect(outbound.allowedKinds).toEqual(['coordination.request', 'coordination.response'])
  })

  it('rejects workers, disabled links, disallowed kinds and missing target sessions', async () => {
    const { service, links, sessions, advance } = await setup()
    const link = await service.createLink({
      sourceGroupId: 'team-a', targetGroupId: 'team-b', allowedKinds: ['coordination.notice'],
    }, 'owner')
    await expect(service.send({
      requestId: 'fed-worker',
      senderAgentId: workerA.id,
      sourceGroupId: 'team-a',
      targetGroupId: 'team-b',
      kind: 'coordination.notice',
      text: 'not allowed',
    })).rejects.toMatchObject({ code: 'conflict' })
    await expect(service.send({
      requestId: 'fed-topic-mismatch',
      senderAgentId: secretaryA.id,
      sourceGroupId: 'team-a',
      targetGroupId: 'team-b',
      kind: 'coordination.notice',
      text: 'wrong topic',
      topicId: 'topic-a',
    })).rejects.toMatchObject({ code: 'conflict' })
    await expect(service.send({
      requestId: 'fed-kind',
      senderAgentId: secretaryA.id,
      sourceGroupId: 'team-a',
      targetGroupId: 'team-b',
      kind: 'coordination.request',
      text: 'kind not allowed',
    })).rejects.toMatchObject({ code: 'conflict' })

    const targetSession = await sessions.get(`session-${secretaryB.id}`)
    await sessions.save({ ...targetSession!, state: 'closed', updatedAt: 2_000 })
    const deferred = await service.send({
      requestId: 'fed-no-session',
      senderAgentId: secretaryA.id,
      sourceGroupId: 'team-a',
      targetGroupId: 'team-b',
      kind: 'coordination.notice',
      text: 'no session',
    })
    expect(deferred.message).toMatchObject({ state: 'deferred', recipientAgentId: secretaryB.id })
    expect(deferred.message.expiresAt).toBeGreaterThan(0)

    advance(10)
    await service.updateLink(link.id, { enabled: false }, 'owner')
    await expect(service.send({
      requestId: 'fed-disabled',
      senderAgentId: secretaryA.id,
      sourceGroupId: 'team-a',
      targetGroupId: 'team-b',
      kind: 'coordination.notice',
      text: 'disabled',
    })).rejects.toMatchObject({ code: 'conflict' })
    expect(await links.get(link.id)).toMatchObject({ enabled: false })
  })
})
