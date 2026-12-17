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
    expect(await worker.runOnce()).toEqual({ activated: 0, expired: 0, waiting: 1 })
    await sessions.save({
      id: 'session-worker-a', topicId: 'topic-a', agentId: 'worker-a', adapterId: 'fake',
      workspaceKey: 'workspace', externalSessionId: 'external-worker-a', state: 'idle', createdAt: 2, updatedAt: 2,
    })
    expect(await worker.runOnce()).toEqual({ activated: 1, expired: 0, waiting: 0 })
    expect(await communications.get('comm-deferred')).toMatchObject({
      state: 'queued',
      recipient: { agentId: 'worker-a', sessionId: 'session-worker-a' },
    })
    expect(worker.status()).toMatchObject({ activatedTotal: 1, expiredTotal: 0, waitingCount: 0 })
  })

  it('expires deferred messages after their TTL and reports counters', async () => {
    const communications = new InMemoryCommunicationRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const events = new InMemoryEventStore()
    const ids = new SequentialIdGenerator()
    let now = 1_000
    const clock = { now: () => now }
    const service = new CommunicationService({ communications, sessions, events, ids, clock })
    await communications.save({ ...deferredMessage('comm-expired'), expiresAt: 1_500 })
    const worker = new DeferredCommunicationWorker({ communications, sessions, service, clock, pollIntervalMs: 10 })
    now = 1_501
    expect(await worker.runOnce()).toEqual({ activated: 0, expired: 1, waiting: 0 })
    expect(await communications.get('comm-expired')).toMatchObject({ state: 'expired', lastError: 'deferred message expired' })
    expect(worker.status()).toMatchObject({ activatedTotal: 0, expiredTotal: 1, lastExpiredId: 'comm-expired' })
    expect((await events.readAfter(null)).events.map(item => item.event.type)).toContain('communication.expired')
  })

  it('scans every deferred page instead of only the newest 200', async () => {
    const communications = new InMemoryCommunicationRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const events = new InMemoryEventStore()
    const ids = new SequentialIdGenerator()
    const clock = new SystemClock()
    const service = new CommunicationService({ communications, sessions, events, ids, clock })
    await sessions.save({
      id: 'session-worker-a', topicId: 'topic-a', agentId: 'worker-a', adapterId: 'fake',
      workspaceKey: 'workspace', externalSessionId: 'external-worker-a', state: 'idle', createdAt: 2, updatedAt: 2,
    })
    for (let index = 0; index < 205; index += 1) {
      await communications.save({ ...deferredMessage(`comm-page-${String(index).padStart(3, '0')}`), createdAt: index + 1 })
    }
    const worker = new DeferredCommunicationWorker({
      communications, sessions, service, clock, pollIntervalMs: 10, limit: 50,
    })
    const result = await worker.runOnce()
    expect(result).toEqual({ activated: 205, expired: 0, waiting: 0 })
  })

})
