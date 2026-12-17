/** Binds deferred inbox messages to sessions that become available later. */

import type { AgentSessionRepository, Clock, CommunicationRepository } from '@she/core'
import type { DeferredCommunicationStatusView } from '@she/protocol'
import type { CommunicationService } from './communication-service.js'

export interface DeferredCommunicationWorkerOptions {
  readonly communications: CommunicationRepository
  readonly sessions: AgentSessionRepository
  readonly service: CommunicationService
  readonly clock: Clock
  readonly pollIntervalMs: number
  readonly limit?: number
}

export interface DeferredCommunicationRunResult {
  readonly activated: number
  readonly expired: number
  readonly waiting: number
}

export class DeferredCommunicationWorker {
  private readonly controller = new AbortController()
  private loopPromise: Promise<void> | undefined
  private state: 'idle' | 'running' | 'error' | 'stopped' = 'idle'
  private lastActivatedId: string | undefined
  private lastExpiredId: string | undefined
  private lastRunAt: number | undefined
  private activatedTotal = 0
  private expiredTotal = 0
  private waitingCount = 0
  private lastError: string | undefined

  constructor(private readonly options: DeferredCommunicationWorkerOptions) {
    if (!Number.isInteger(options.pollIntervalMs) || options.pollIntervalMs < 10) {
      throw new Error('deferred communication pollIntervalMs must be at least 10ms')
    }
  }

  start(): void {
    if (this.loopPromise !== undefined) return
    this.state = 'idle'
    this.loopPromise = this.loop()
  }

  async stop(): Promise<void> {
    this.controller.abort()
    await this.loopPromise?.catch(() => undefined)
    this.loopPromise = undefined
    this.state = 'stopped'
  }

  status(): DeferredCommunicationStatusView {
    return {
      state: this.state,
      activatedTotal: this.activatedTotal,
      expiredTotal: this.expiredTotal,
      waitingCount: this.waitingCount,
      ...(this.lastActivatedId === undefined ? {} : { lastActivatedId: this.lastActivatedId }),
      ...(this.lastExpiredId === undefined ? {} : { lastExpiredId: this.lastExpiredId }),
      ...(this.lastRunAt === undefined ? {} : { lastRunAt: this.lastRunAt }),
      ...(this.lastError === undefined ? {} : { lastError: this.lastError }),
    }
  }

  /** One activation/expiry pass, exposed for deterministic tests and manual wake-up. */
  async runOnce(): Promise<DeferredCommunicationRunResult> {
    const pageSize = this.options.limit ?? 200
    const messages: import('@she/core').CommunicationMessage[] = []
    let offset = 0
    while (!this.controller.signal.aborted) {
      const page = await this.options.communications.list({ state: 'deferred', limit: pageSize, offset })
      messages.push(...page)
      if (page.length < pageSize) break
      offset += page.length
    }
    let activated = 0
    let expired = 0
    const now = this.options.clock.now()
    for (const message of messages) {
      if (message.expiresAt !== undefined && message.expiresAt <= now) {
        await this.options.service.expire(message.id)
        expired += 1
        this.lastExpiredId = message.id
        continue
      }
      if (message.recipient.agentId === undefined) continue
      const sessions = message.correlation.topicId === undefined
        ? await this.options.sessions.listByAgent(message.recipient.agentId)
        : (await this.options.sessions.listByTopic(message.correlation.topicId))
          .filter(session => session.agentId === message.recipient.agentId)
      const session = sessions
        .filter(item => item.state !== 'closed')
        .filter(item => item.externalSessionId !== undefined && item.externalSessionId !== '')
        .sort((left, right) => right.updatedAt - left.updatedAt)[0]
      if (session === undefined) continue
      await this.options.service.activateDeferred(message.id, session.id)
      activated += 1
      this.lastActivatedId = message.id
    }
    const waiting = messages.length - activated - expired
    this.activatedTotal += activated
    this.expiredTotal += expired
    this.waitingCount = Math.max(0, waiting)
    this.lastRunAt = now
    return { activated, expired, waiting: this.waitingCount }
  }

  private async loop(): Promise<void> {
    while (!this.controller.signal.aborted) {
      let worked = false
      try {
        this.state = 'running'
        const result = await this.runOnce()
        worked = result.activated > 0 || result.expired > 0
        this.state = 'idle'
        this.lastError = undefined
      } catch (error) {
        this.state = 'error'
        this.lastError = error instanceof Error ? error.message : String(error)
      }
      if (!worked) {
        await new Promise<void>(resolvePromise => {
          const timer = setTimeout(resolvePromise, this.options.pollIntervalMs)
          timer.unref()
        })
      }
    }
  }
}
