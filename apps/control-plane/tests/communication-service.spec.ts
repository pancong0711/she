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

function message(id: string, overrides: Partial<CommunicationMessage> = {}): CommunicationMessage {
  return {
    id,
    schema: 1,
    kind: 'task.report',
    deliveryClass: 'inbox',
    sender: { role: 'worker', agentId: 'worker-1' },
    recipient: { role: 'secretary', agentId: 'secretary-1' },
    correlation: { topicId: 'topic-1', taskId: 'task-1', threadId: 'task:task-1' },
    idempotencyKey: `idem-${id}`,
    priority: 'normal',
    payload: { type: 'text', text: 'report' },
    createdAt: 1_000,
    state: 'queued',
    attempt: 0,
    ...overrides,
  }
}

describe('CommunicationService', () => {
  it('claims, delivers and acks a communication with audited lifecycle events', async () => {
    const communications = new InMemoryCommunicationRepository()
    const events = new InMemoryEventStore()
    const ids = new SequentialIdGenerator()
    const clock = new SystemClock()
    const service = new CommunicationService({ communications, events, ids, clock })
    await communications.save(message('comm-1'))

    const claimed = await service.claim('secretary-1', 10)
    expect(claimed).toHaveLength(1)
    expect(claimed[0]).toMatchObject({ id: 'comm-1', state: 'claimed', attempt: 1 })
    expect((await service.deliver('comm-1')).state).toBe('delivered')
    expect((await service.ack('comm-1')).state).toBe('acked')
    const page = await events.readAfter(null)
    expect(page.events.map(item => item.event.type)).toEqual([
      'communication.claimed',
      'communication.delivered',
      'communication.acked',
    ])
  })


  it('stores a wake=false notice passively without acknowledging it', async () => {
    const communications = new InMemoryCommunicationRepository()
    const events = new InMemoryEventStore()
    const ids = new SequentialIdGenerator()
    const clock = new SystemClock()
    const service = new CommunicationService({ communications, events, ids, clock })
    await communications.save(message('comm-passive', { kind: 'coordination.notice', wake: false, replyExpected: false }))
    await service.claim('secretary-1', 1)
    const stored = await service.storePassive('comm-passive')
    expect(stored).toMatchObject({ state: 'delivered' })
    expect(stored.ackedAt).toBeUndefined()
    expect((await events.readAfter(null)).events.map(item => item.event.type)).toContain('communication.passive_stored')
  })

  it('consumes control-class messages without delivering them as LLM mailbox turns', async () => {
    const communications = new InMemoryCommunicationRepository()
    const events = new InMemoryEventStore()
    const ids = new SequentialIdGenerator()
    const clock = new SystemClock()
    const service = new CommunicationService({ communications, events, ids, clock })
    await communications.save(message('comm-control', { deliveryClass: 'control', kind: 'coordination.response', wake: false }))
    await communications.save(message('comm-normal', { deliveryClass: 'inbox' }))
    const consumed = await service.consumeControlClass(10)
    expect(consumed).toBe(1)
    expect(await communications.get('comm-control')).toMatchObject({ state: 'acked' })
    expect(await communications.get('comm-normal')).toMatchObject({ state: 'queued' })
  })

  it('requeues stale claims after a worker crash', async () => {
    const communications = new InMemoryCommunicationRepository()
    const events = new InMemoryEventStore()
    const ids = new SequentialIdGenerator()
    const clock = new SystemClock()
    const service = new CommunicationService({ communications, events, ids, clock })
    const now = clock.now()
    await communications.save(message('comm-stale', { state: 'claimed', attempt: 1, claimedAt: now - 10_000 }))
    const recovered = await service.requeueStaleClaims(5_000)
    expect(recovered).toHaveLength(1)
    expect(recovered[0]).toMatchObject({ id: 'comm-stale', state: 'queued', lastError: 'claim timeout' })
    expect((await events.readAfter(null)).events.map(item => item.event.type)).toContain('communication.requeued')
  })


  it('renews a claimed message lease so long prompts are not requeued', async () => {
    const communications = new InMemoryCommunicationRepository()
    const events = new InMemoryEventStore()
    const ids = new SequentialIdGenerator()
    let now = 10_000
    const service = new CommunicationService({ communications, events, ids, clock: { now: () => now } })
    await communications.save(message('comm-lease'))
    await service.claim('secretary-1', 1)
    now = 14_000
    const renewed = await service.heartbeat('comm-lease')
    expect(renewed).toMatchObject({ id: 'comm-lease', state: 'claimed', claimedAt: 14_000 })
    expect(await service.requeueStaleClaims(5_000)).toHaveLength(0)
    now = 20_000
    expect(await service.requeueStaleClaims(5_000)).toHaveLength(1)
  })

  it('reads full message detail and manually retries a terminal dead-letter', async () => {
    const communications = new InMemoryCommunicationRepository()
    const events = new InMemoryEventStore()
    const ids = new SequentialIdGenerator()
    const clock = new SystemClock()
    const service = new CommunicationService({ communications, events, ids, clock })
    await communications.save(message('comm-dead', {
      state: 'dead-letter',
      attempt: 3,
      lastError: 'recipient session missing',
      claimedAt: 1_100,
      deliveredAt: 1_200,
      ackedAt: 1_300,
    }))

    expect(await service.get('comm-dead')).toMatchObject({
      id: 'comm-dead',
      state: 'dead-letter',
      attempt: 3,
      lastError: 'recipient session missing',
    })
    const retried = await service.retry('comm-dead')
    expect(retried).toMatchObject({ id: 'comm-dead', state: 'queued', attempt: 0 })
    expect(retried.lastError).toBeUndefined()
    expect(retried.claimedAt).toBeUndefined()
    expect(retried.deliveredAt).toBeUndefined()
    expect(retried.ackedAt).toBeUndefined()
    await expect(service.retry('comm-dead')).rejects.toMatchObject({ code: 'conflict' })
    expect((await events.readAfter(null)).events.map(item => item.event.type)).toContain('communication.requeued')
  })

  it('activates a deferred message when its recipient session becomes available', async () => {
    const communications = new InMemoryCommunicationRepository()
    const sessions = new InMemoryAgentSessionRepository()
    const events = new InMemoryEventStore()
    const ids = new SequentialIdGenerator()
    const clock = new SystemClock()
    const service = new CommunicationService({ communications, sessions, events, ids, clock })
    await sessions.save({
      id: 'session-secretary-1', topicId: 'topic-1', agentId: 'secretary-1', adapterId: 'fake',
      workspaceKey: 'workspace', externalSessionId: 'external-1', state: 'idle', createdAt: 1, updatedAt: 1,
    })
    await communications.save(message('comm-deferred', {
      state: 'deferred',
      recipient: { role: 'secretary', agentId: 'secretary-1' },
    }))
    const activated = await service.activateDeferred('comm-deferred', 'session-secretary-1')
    expect(activated).toMatchObject({
      state: 'queued',
      recipient: { agentId: 'secretary-1', sessionId: 'session-secretary-1' },
    })
    expect((await events.readAfter(null)).events.map(item => item.event.type)).toContain('communication.activated')
  })

  it('expires a deferred message and records an audit event', async () => {
    const communications = new InMemoryCommunicationRepository()
    const events = new InMemoryEventStore()
    const ids = new SequentialIdGenerator()
    const clock = new SystemClock()
    const service = new CommunicationService({ communications, events, ids, clock })
    await communications.save(message('comm-expired', { state: 'deferred' }))
    await expect(service.expire('comm-expired')).resolves.toMatchObject({
      state: 'expired', lastError: 'deferred message expired',
    })
    expect((await events.readAfter(null)).events.map(item => item.event.type)).toContain('communication.expired')
  })

  it('fails retryably or moves to dead-letter after max attempts', async () => {
    const communications = new InMemoryCommunicationRepository()
    const events = new InMemoryEventStore()
    const ids = new SequentialIdGenerator()
    const clock = new SystemClock()
    const service = new CommunicationService({ communications, events, ids, clock, maxAttempts: 1 })
    await communications.save(message('comm-retry', { attempt: 0 }))
    await communications.save(message('comm-terminal', { attempt: 1 }))

    await expect(service.fail('comm-retry', { error: 'temporary', retryable: true }))
      .resolves.toMatchObject({ state: 'queued', lastError: 'temporary' })
    await expect(service.fail('comm-terminal', { error: 'permanent', retryable: true }))
      .resolves.toMatchObject({ state: 'dead-letter', lastError: 'permanent' })
    await expect(service.fail('comm-terminal', { error: 'again' }))
      .rejects.toMatchObject({ code: 'conflict' })
  })
})
