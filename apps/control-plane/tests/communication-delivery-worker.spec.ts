import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentSessionRepository,
  InMemoryCommunicationRepository,
  InMemoryEventStore,
  SequentialIdGenerator,
  SystemClock,
} from '@she/control'
import type { AgentAdapter } from '@she/agent-sdk'
import type { AgentEventEnvelope, AgentHealth, AgentPromptRequest, AgentSessionRef, AgentSessionSpec, AgentSessionStatus } from '@she/protocol'
import type { CommunicationMessage } from '@she/core'
import { CommunicationService } from '../src/communication-service.js'
import { CommunicationDeliveryWorker } from '../src/communication-delivery-worker.js'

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
    yield { eventId: 'e1', sessionId: input.sessionId, sequence: 1, emittedAt: 1, event: { kind: 'text-delta', text: 'acknowledged' } }
    yield { eventId: 'e2', sessionId: input.sessionId, sequence: 2, emittedAt: 2, event: { kind: 'turn-end', reason: 'completed' } }
  }
  async cancel(): Promise<void> {}
  async status(sessionId: string): Promise<AgentSessionStatus> { return { sessionId, state: 'idle' } }
  async dispose(): Promise<void> {}
}

function message(id: string): CommunicationMessage {
  return {
    id,
    schema: 1,
    kind: 'task.report',
    deliveryClass: 'inbox',
    sender: { role: 'worker', agentId: 'worker-1' },
    recipient: { role: 'secretary', agentId: 'secretary-1', sessionId: 'she-session-1' },
    correlation: { topicId: 'topic-1', taskId: 'task-1', threadId: 'task:task-1' },
    idempotencyKey: `report-${id}`,
    priority: 'high',
    payload: { type: 'task-report', reportKind: 'completed', summary: 'worker finished the task' },
    createdAt: 1,
    state: 'queued',
    attempt: 0,
  }
}

async function waitFor(assertion: () => Promise<void>, timeoutMs = 2_000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try { await assertion(); return } catch { await new Promise(resolvePromise => setTimeout(resolvePromise, 10)) }
  }
  await assertion()
}

describe('CommunicationDeliveryWorker', () => {
  it('claims, injects and acknowledges an inbox report in the recipient session', async () => {
    const clock = new SystemClock()
    const ids = new SequentialIdGenerator()
    const communications = new InMemoryCommunicationRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const events = new InMemoryEventStore()
    const agent = new FakeAgent()
    const service = new CommunicationService({ communications, events, ids, clock })
    await sessions.save({
      id: 'she-session-1', topicId: 'topic-1', agentId: 'secretary-1', adapterId: 'fake',
      workspaceKey: 'workspace', externalSessionId: 'external-1', state: 'idle', createdAt: 1, updatedAt: 1,
    })
    await communications.save(message('comm-1'))
    const worker = new CommunicationDeliveryWorker({
      communications, sessions, service, events, ids, clock,
      resolveAgent: async () => ({ agent }),
      runAgentTurn: async (_agentId, fn) => await fn(),
      pollIntervalMs: 10,
    })
    worker.start()
    try {
      await waitFor(async () => {
        const rows = await communications.list({ recipientAgentId: 'secretary-1', limit: 10 })
        expect(rows[0]).toMatchObject({ id: 'comm-1', state: 'acked' })
      })
      expect(agent.resumed).toEqual(['external-1'])
      expect(agent.prompts[0]?.text).toContain('[SHE mailbox delivery]')
      expect(agent.prompts[0]?.text).toContain('worker finished the task')
      expect((await sessions.get('she-session-1'))?.state).toBe('idle')
      const page = await events.readAfter(null)
      expect(page.events.map(item => item.event.type)).toEqual(expect.arrayContaining([
        'communication.claimed',
        'communication.delivered',
        'communication.agent_event',
        'communication.acked',
      ]))
    } finally {
      await worker.stop()
    }
  })

  it('dead-letters a report whose recipient session is missing', async () => {
    const clock = new SystemClock()
    const ids = new SequentialIdGenerator()
    const communications = new InMemoryCommunicationRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const events = new InMemoryEventStore()
    const service = new CommunicationService({ communications, events, ids, clock })
    await communications.save(message('comm-missing'))
    const worker = new CommunicationDeliveryWorker({
      communications, sessions, service, events, ids, clock,
      resolveAgent: async () => ({ agent: new FakeAgent() }),
      runAgentTurn: async (_agentId, fn) => await fn(),
      pollIntervalMs: 10,
    })
    worker.start()
    try {
      await waitFor(async () => {
        const rows = await communications.list({ recipientAgentId: 'secretary-1', limit: 10 })
        expect(rows[0]).toMatchObject({ id: 'comm-missing', state: 'dead-letter' })
      })
    } finally {
      await worker.stop()
    }
  })
})
