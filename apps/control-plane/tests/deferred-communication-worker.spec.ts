import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentSessionRepository,
  InMemoryCommunicationRepository,
  InMemoryEventStore,
  SequentialIdGenerator,
  SystemClock,
} from '@she/control'
import type { CommunicationMessage } from '@she/core'
import { CommunicationService } from '../src/communication-service.js'
import { DeferredCommunicationWorker } from '../src/deferred-communication-worker.js'

function deferredMessage(id: string): CommunicationMessage {
  return {
    id,
    schema: 1,
    kind: 'coordination.request',
    deliveryClass: 'inbox',
    sender: { role: 'secretary', agentId: 'secretary-a', groupId: 'team-a' },
    recipient: { role: 'worker', agentId: 'worker-a', groupId: 'team-a' },
    correlation: { topicId: 'topic-a', threadId: 'coordination:req-1' },
    idempotencyKey: `idem-${id}`,
    priority: 'normal',
    payload: { type: 'text', text: 'hello' },
    createdAt: 1,
    state: 'deferred',
    attempt: 0,
  }
}

describe('DeferredCommunicationWorker', () => {
  it('binds deferred messages to a newly available external session', async () => {
    const communications = new InMemoryCommunicationRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const events = new InMemoryEventStore()
    const ids = new SequentialIdGenerator()
    const clock = new SystemClock()
    const service = new CommunicationService({ communications, sessions, events, ids, clock })
    await communications.save(deferredMessage('comm-deferred'))
    const worker = new DeferredCommunicationWorker({
      communications, sessions, service, clock, pollIntervalMs: 10,
    })
    expect(await worker.runOnce()).toBe(0)
    await sessions.save({
      id: 'session-worker-a', topicId: 'topic-a', agentId: 'worker-a', adapterId: 'fake',
      workspaceKey: 'workspace', externalSessionId: 'external-worker-a', state: 'idle', createdAt: 2, updatedAt: 2,
    })
    expect(await worker.runOnce()).toBe(1)
    expect(await communications.get('comm-deferred')).toMatchObject({
      state: 'queued',
      recipient: { agentId: 'worker-a', sessionId: 'session-worker-a' },
    })
  })
})
