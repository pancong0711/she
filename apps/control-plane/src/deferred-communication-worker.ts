/** Binds deferred inbox messages to sessions that become available later. */

import type { AgentSessionRepository, Clock, CommunicationRepository } from '@she/core'
import type { CommunicationService } from './communication-service.js'

export interface DeferredCommunicationWorkerOptions {
  readonly communications: CommunicationRepository
  readonly sessions: AgentSessionRepository
  readonly service: CommunicationService
  readonly clock: Clock
  readonly pollIntervalMs: number
  readonly limit?: number
}

export class DeferredCommunicationWorker {
  private readonly controller = new AbortController()
  private loopPromise: Promise<void> | undefined
  private state: 'idle' | 'running' | 'error' | 'stopped' = 'idle'
  private lastActivatedId: string | undefined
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

  status(): { readonly state: string; readonly lastActivatedId?: string; readonly lastError?: string } {
    return {
      state: this.state,
      ...(this.lastActivatedId === undefined ? {} : { lastActivatedId: this.lastActivatedId }),
      ...(this.lastError === undefined ? {} : { lastError: this.lastError }),
    }
  }

  /** One activation pass, exposed for deterministic tests and manual wake-up. */
  async runOnce(): Promise<number> {
    const messages = await this.options.communications.list({ state: 'deferred', limit: this.options.limit ?? 200 })
    let activated = 0
    for (const message of messages) {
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
    return activated
  }

  private async loop(): Promise<void> {
    while (!this.controller.signal.aborted) {
      let worked = false
      try {
        this.state = 'running'
        worked = (await this.runOnce()) > 0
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
