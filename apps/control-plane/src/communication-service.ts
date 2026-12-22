/** Lifecycle service for durable communication delivery. */

import type {
  AgentSessionRepository,
  Clock,
  CommunicationId,
  CommunicationMessage,
  CommunicationRepository,
  EventStore,
  IdGenerator,
} from '@she/core'
import { sheError } from '@she/protocol'

export interface CommunicationListInput {
  readonly recipientAgentId?: string
  readonly recipientGroupId?: string
  readonly taskId?: string
  readonly topicId?: string
  readonly threadId?: string
  readonly state?: CommunicationMessage['state']
  readonly deliveryClass?: CommunicationMessage['deliveryClass']
  readonly limit: number
  readonly offset?: number
}

export interface CommunicationFailInput {
  readonly error: string
  readonly retryable?: boolean
}

export class CommunicationService {
  constructor(
    private readonly deps: {
      readonly communications: CommunicationRepository
      readonly events: EventStore
      readonly ids: IdGenerator
      readonly clock: Clock
      readonly sessions?: AgentSessionRepository
      readonly maxAttempts?: number
    },
  ) {}

  async list(input: CommunicationListInput): Promise<readonly CommunicationMessage[]> {
    return await this.deps.communications.list(input)
  }

  async get(id: CommunicationId): Promise<CommunicationMessage | undefined> {
    return await this.deps.communications.get(id)
  }

  /**
   * Manual retry for a terminal inbox message after the operator has repaired
   * the recipient/session. It resets the delivery attempt budget but never
   * changes the message id, correlation or idempotency key.
   */
  async retry(id: CommunicationId): Promise<CommunicationMessage> {
    const message = await this.requireMessage(id)
    if (message.state !== 'dead-letter' && message.state !== 'failed') {
      throw sheError('conflict', `communication ${id} is ${message.state}, not retryable`)
    }
    const next: CommunicationMessage = {
      ...message,
      state: 'queued',
      attempt: 0,
    }
    delete (next as { lastError?: string }).lastError
    delete (next as { claimedAt?: number }).claimedAt
    delete (next as { deliveredAt?: number }).deliveredAt
    delete (next as { ackedAt?: number }).ackedAt
    await this.deps.communications.save(next)
    await this.appendEvent(next, 'communication.requeued')
    return next
  }

  /** Bind a deferred recipient to a now-available SHE session. */
  async activateDeferred(id: CommunicationId, sessionId: string): Promise<CommunicationMessage> {
    const message = await this.requireMessage(id)
    if (message.state !== 'deferred') throw sheError('conflict', `communication ${id} is ${message.state}, not deferred`)
    const session = this.deps.sessions === undefined ? undefined : await this.deps.sessions.get(sessionId)
    if (this.deps.sessions !== undefined && session === undefined) {
      throw sheError('not_found', `agent session not found: ${sessionId}`)
    }
    if (session !== undefined && (message.recipient.agentId === undefined || session.agentId !== message.recipient.agentId)) {
      throw sheError('conflict', 'deferred communication recipient session belongs to another agent')
    }
    const next: CommunicationMessage = {
      ...message,
      recipient: { ...message.recipient, sessionId },
      state: 'queued',
    }
    await this.deps.communications.save(next)
    await this.appendEvent(next, 'communication.activated')
    return next
  }

  /** Expire a deferred message that was never bound to a recipient session. */
  async expire(id: CommunicationId, reason = 'deferred message expired'): Promise<CommunicationMessage> {
    const message = await this.requireMessage(id)
    if (message.state !== 'deferred') throw sheError('conflict', `communication ${id} is ${message.state}, not deferred`)
    const next: CommunicationMessage = { ...message, state: 'expired', lastError: reason }
    await this.deps.communications.save(next)
    await this.appendEvent(next, 'communication.expired')
    return next
  }

  /**
   * Mark a wake=false notice/ack as delivered without firing an LLM turn.
   * It stays unacknowledged and is included in the next real mailbox batch
   * for the same session, then acknowledged with that batch.
   */
  async storePassive(id: CommunicationId): Promise<CommunicationMessage> {
    const message = await this.requireMessage(id)
    if (message.state !== 'claimed' && message.state !== 'queued') {
      throw sheError('conflict', `communication ${id} is ${message.state}, not claimable for passive delivery`)
    }
    const next: CommunicationMessage = { ...message, state: 'delivered', deliveredAt: this.deps.clock.now() }
    await this.deps.communications.save(next)
    await this.appendEvent(next, 'communication.passive_stored')
    return next
  }

  /** Renew the delivery claim lease while a long mailbox prompt is running. */
  async heartbeat(id: CommunicationId): Promise<CommunicationMessage | undefined> {
    const now = this.deps.clock.now()
    if (this.deps.communications.heartbeatClaim !== undefined) {
      const updated = await this.deps.communications.heartbeatClaim(id, now)
      return updated ? await this.deps.communications.get(id) : undefined
    }
    const message = await this.deps.communications.get(id)
    if (message === undefined || message.state !== 'claimed') return undefined
    const next: CommunicationMessage = { ...message, claimedAt: now }
    await this.deps.communications.save(next)
    return next
  }

  async requeueStaleClaims(olderThanMs: number): Promise<readonly CommunicationMessage[]> {
    if (!Number.isFinite(olderThanMs) || olderThanMs < 1) throw sheError('invalid_request', 'olderThanMs must be positive')
    const now = this.deps.clock.now()
    const messages = await this.deps.communications.requeueStaleClaims(now - olderThanMs, now)
    for (const message of messages) await this.appendEvent(message, 'communication.requeued')
    return messages
  }

  /**
   * Task-class records (task.assignment / task.clarification) are consumed by
   * the task scheduler rather than the mailbox. Once their Task exists they
   * are acknowledged here so they do not remain queued forever.
   */
  async consumeTaskClass(limit = 200): Promise<number> {
    const messages = await this.deps.communications.list({ state: 'queued', deliveryClass: 'task', limit })
    let consumed = 0
    for (const message of messages) {
      try {
        await this.deliver(message.id)
        await this.ack(message.id)
        consumed += 1
      } catch {
        // A concurrently cancelled/dead task message stays for operator review.
      }
    }
    return consumed
  }

  /**
   * Release a fresh claim back to queued without consuming an attempt. Used
   * when the owning AgentSession is reserved by a durable task wait.
   */
  async releaseClaim(id: CommunicationId): Promise<CommunicationMessage> {
    const message = await this.requireMessage(id)
    if (message.state !== 'claimed') {
      throw sheError('conflict', `communication ${id} is ${message.state}, not claimed`)
    }
    const { claimedAt: _claimedAt, ...rest } = message
    const next: CommunicationMessage = {
      ...rest,
      state: 'queued',
      attempt: Math.max(0, message.attempt - 1),
    }
    await this.deps.communications.save(next)
    await this.appendEvent(next, 'communication.requeued')
    return next
  }

  /**
   * Control-class communications already drove an in-process control action
   * (for example a wait wake-up). Mark them delivered/acked without firing a
   * second LLM turn.
   */
  async consumeControlClass(limit = 200): Promise<number> {
    const messages = await this.deps.communications.list({ state: 'queued', deliveryClass: 'control', limit })
    let consumed = 0
    for (const message of messages) {
      try {
        await this.deliver(message.id)
        await this.ack(message.id)
        consumed += 1
      } catch {
        // A concurrently transitioned control message stays visible for audit.
      }
    }
    return consumed
  }

  async claim(recipientAgentId: string, limit: number): Promise<readonly CommunicationMessage[]> {
    const claimed = await this.deps.communications.claimQueued(recipientAgentId, limit, this.deps.clock.now(), 'inbox')
    for (const message of claimed) await this.appendEvent(message, 'communication.claimed')
    return claimed
  }

  async deliver(id: CommunicationId): Promise<CommunicationMessage> {
    const message = await this.requireMessage(id)
    if (message.state !== 'claimed' && message.state !== 'queued') {
      throw sheError('conflict', `communication ${id} is ${message.state}, not claimable/deliverable`)
    }
    const next: CommunicationMessage = { ...message, state: 'delivered', deliveredAt: this.deps.clock.now() }
    await this.deps.communications.save(next)
    await this.appendEvent(next, 'communication.delivered')
    return next
  }

  async ack(id: CommunicationId): Promise<CommunicationMessage> {
    const message = await this.requireMessage(id)
    if (message.state !== 'delivered') {
      throw sheError('conflict', `communication ${id} is ${message.state}, not delivered`)
    }
    const next: CommunicationMessage = { ...message, state: 'acked', ackedAt: this.deps.clock.now() }
    await this.deps.communications.save(next)
    await this.appendEvent(next, 'communication.acked')
    return next
  }

  async fail(id: CommunicationId, input: CommunicationFailInput): Promise<CommunicationMessage> {
    const message = await this.requireMessage(id)
    if (message.state === 'acked' || message.state === 'dead-letter' || message.state === 'expired') {
      throw sheError('conflict', `communication ${id} is already terminal: ${message.state}`)
    }
    const maxAttempts = this.deps.maxAttempts ?? 3
    const terminal = input.retryable === false || message.attempt >= maxAttempts
    const { claimedAt: _claimedAt, ...rest } = message
    const next: CommunicationMessage = {
      ...rest,
      state: terminal ? 'dead-letter' : 'queued',
      lastError: input.error,
    }
    await this.deps.communications.save(next)
    await this.appendEvent(next, 'communication.failed')
    return next
  }

  private async requireMessage(id: CommunicationId): Promise<CommunicationMessage> {
    const message = await this.deps.communications.get(id)
    if (message === undefined) throw sheError('not_found', `communication not found: ${id}`)
    return message
  }

  private async appendEvent(message: CommunicationMessage, type: 'communication.claimed' | 'communication.delivered' | 'communication.acked' | 'communication.failed' | 'communication.requeued' | 'communication.activated' | 'communication.expired' | 'communication.passive_stored'): Promise<void> {
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'communication',
      aggregateId: message.id,
      type,
      occurredAt: this.deps.clock.now(),
      payload: {
        communicationId: message.id,
        kind: message.kind,
        deliveryClass: message.deliveryClass,
        ...(message.sender.agentId === undefined ? {} : { senderAgentId: message.sender.agentId }),
        ...(message.recipient.agentId === undefined ? {} : { recipientAgentId: message.recipient.agentId }),
        ...(message.correlation.taskId === undefined ? {} : { taskId: message.correlation.taskId }),
        ...(message.correlation.topicId === undefined ? {} : { topicId: message.correlation.topicId }),
        ...(message.correlation.threadId === undefined ? {} : { threadId: message.correlation.threadId }),
        ...(message.wake === undefined ? {} : { wake: message.wake }),
        ...(message.replyExpected === undefined ? {} : { replyExpected: message.replyExpected }),
        ...(message.batchable === undefined ? {} : { batchable: message.batchable }),
      },
    }])
  }
}
