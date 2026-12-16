import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentGroupRepository,
  InMemoryAgentSessionRepository,
  InMemoryCommunicationRepository,
  InMemoryEventStore,
  SequentialIdGenerator,
  SystemClock,
} from '@she/control'
import type { AgentAdapter } from '@she/agent-sdk'
import type {
  AgentEventEnvelope,
  AgentHealth,
  AgentInstanceView,
  AgentPromptRequest,
  AgentSessionRef,
  AgentSessionSpec,
  AgentSessionStatus,
} from '@she/protocol'
import { CommunicationService } from '../src/communication-service.js'
import { CommunicationDeliveryWorker } from '../src/communication-delivery-worker.js'
import { CoordinationService } from '../src/coordination-service.js'

class FakeAgent implements AgentAdapter {
  readonly descriptor = {
    adapterId: 'fake',
    displayName: 'Fake',
    version: '0.1.0',
    capabilities: new Set(['agent.prompt']) as never,
  }
  readonly prompts: AgentPromptRequest[] = []
  readonly resumed: string[] = []

  async health(): Promise<AgentHealth> { return { adapterId: 'fake', ok: true, checkedAt: 1 } }
  async createSession(spec: AgentSessionSpec): Promise<AgentSessionRef> {
    return { adapterId: 'fake', sessionId: 'session-new', sessionKey: spec.sessionKey, workspace: spec.workspace, createdAt: 1 }
  }
  async resumeSession(sessionId: string): Promise<AgentSessionRef> {
    this.resumed.push(sessionId)
    return { adapterId: 'fake', sessionId, sessionKey: sessionId, workspace: { key: 'workspace' }, createdAt: 1 }
  }
  async *prompt(input: AgentPromptRequest): AsyncIterable<AgentEventEnvelope> {
    this.prompts.push(input)
    yield { eventId: `e1-${input.promptId}`, sessionId: input.sessionId, sequence: 1, emittedAt: 1, event: { kind: 'text-delta', text: 'acknowledged' } }
    yield { eventId: `e2-${input.promptId}`, sessionId: input.sessionId, sequence: 2, emittedAt: 2, event: { kind: 'turn-end', reason: 'completed' } }
  }
  async cancel(): Promise<void> {}
  async status(sessionId: string): Promise<AgentSessionStatus> { return { sessionId, state: 'idle' } }
  async dispose(): Promise<void> {}
}

const secretary: AgentInstanceView = {
  id: 'secretary-a', displayName: 'Secretary A', kind: 'dsh', adapterId: 'dsh', runtime: 'sandbox',
  sandboxName: 'sbx-secretary-a', health: 'healthy', enabled: true, agentRole: 'secretary', capabilities: ['agent.prompt'],
}
const worker: AgentInstanceView = {
  id: 'worker-a', displayName: 'Worker A', kind: 'dsh', adapterId: 'dsh', runtime: 'sandbox',
  sandboxName: 'sbx-worker-a', health: 'healthy', enabled: true, agentRole: 'worker', capabilities: ['agent.prompt'],
}

async function waitFor(assertion: () => Promise<void>, timeoutMs = 2_000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try { await assertion(); return } catch { await new Promise(resolvePromise => setTimeout(resolvePromise, 10)) }
  }
  await assertion()
}

describe('TeamGroup coordination delivery', () => {
  it('creates recipients and injects them through the durable mailbox delivery worker', async () => {
    const clock = new SystemClock()
    const ids = new SequentialIdGenerator()
    const groups = new InMemoryAgentGroupRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const communications = new InMemoryCommunicationRepository()
    const events = new InMemoryEventStore()
    const agents = new Map<string, AgentInstanceView>([[secretary.id, secretary], [worker.id, worker]])
    await groups.save({
      id: 'team-a', schema: 1, name: 'Team A', kind: 'team', scope: { kind: 'owner' },
      visibility: 'private', capabilities: [], enabled: true, coordinatorAgentId: secretary.id,
      createdBy: 'owner', createdAt: 1, updatedAt: 1,
    })
    for (const agentId of [secretary.id, worker.id]) {
      await groups.saveMember({ groupId: 'team-a', agentId, enabled: true, addedBy: 'owner', addedAt: 1 })
      await sessions.save({
        id: `session-${agentId}`, topicId: 'topic-a', agentId, adapterId: 'fake', workspaceKey: 'workspace',
        externalSessionId: `external-${agentId}`, state: 'idle', createdAt: 1, updatedAt: 1,
      })
    }

    const coordination = new CoordinationService({
      clock,
      ids,
      groups,
      sessions,
      communications,
      events,
      getAgent: async agentId => agents.get(agentId),
    })
    const result = await coordination.send({
      requestId: 'request-1',
      senderAgentId: secretary.id,
      groupId: 'team-a',
      target: { kind: 'group', groupId: 'team-a' },
      kind: 'coordination.request',
      text: 'Please prepare the build plan.',
      priority: 'high',
    })
    expect(result.messages).toHaveLength(1)
    expect(result.messages[0]).toMatchObject({
      kind: 'coordination.request',
      senderAgentId: secretary.id,
      recipientAgentId: worker.id,
      recipientGroupId: 'team-a',
      state: 'queued',
    })

    const agent = new FakeAgent()
    const communicationService = new CommunicationService({ communications, events, ids, clock })
    const delivery = new CommunicationDeliveryWorker({
      communications,
      sessions,
      service: communicationService,
      events,
      ids,
      clock,
      resolveAgent: async () => ({ agent }),
      runAgentTurn: async (_agentId, fn) => await fn(),
      pollIntervalMs: 10,
    })
    delivery.start()
    try {
      await waitFor(async () => {
        const rows = await communications.list({ recipientGroupId: 'team-a', limit: 10 })
        expect(rows).toEqual([expect.objectContaining({ state: 'acked' })])
      })
      expect(agent.resumed).toEqual(['external-worker-a'])
      expect(agent.prompts[0]?.text).toContain('[SHE mailbox delivery]')
      expect(agent.prompts[0]?.text).toContain('recipientGroupId: team-a')
      expect(agent.prompts[0]?.text).toContain('Please prepare the build plan.')
      const page = await events.readAfter(null)
      expect(page.events.map(item => item.event.type)).toEqual(expect.arrayContaining([
        'communication.enqueued',
        'communication.claimed',
        'communication.delivered',
        'communication.agent_event',
        'communication.acked',
      ]))
    } finally {
      await delivery.stop()
    }
  })
})
