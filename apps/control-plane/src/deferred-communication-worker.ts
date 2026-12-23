/** Binds deferred inbox messages to sessions that become available later. */

import type { AgentSessionRepository, Clock, CommunicationRepository, TaskRepository } from '@she/core'
import type { DeferredCommunicationStatusView } from '@she/protocol'
import type { CommunicationService } from './communication-service.js'

export interface DeferredCommunicationWorkerOptions {
  readonly communications: CommunicationRepository
  readonly sessions: AgentSessionRepository
  /** Optional durable task lookup used to resolve Workspace/Team hard scope. */
  readonly tasks?: Pick<TaskRepository, 'get'>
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
      // Topic is only a label and must not choose a recipient session. Resolve
      // the hard Workspace/Team scope from the correlated task first; messages
      // without any hard scope stay deferred rather than crossing scopes.
      const task = message.correlation.taskId === undefined
        ? undefined
        : await this.options.tasks?.get(message.correlation.taskId)
      const workspaceId = task?.workspaceId?.trim() || undefined
      const teamGroupId = task?.teamGroupId?.trim()
        || message.recipient.groupId?.trim()
        || undefined
      if (workspaceId === undefined && teamGroupId === undefined) continue
      const listed = workspaceId !== undefined && this.options.sessions.listByWorkspace !== undefined
        ? await this.options.sessions.listByWorkspace(workspaceId)
        : await this.options.sessions.listByAgent(message.recipient.agentId)
      const related = [...listed]
      if (task?.agentSessionId !== undefined && task.agentSessionId !== null) {
        const taskSession = await this.options.sessions.get(task.agentSessionId)
        if (taskSession !== undefined) related.push(taskSession)
      }
      const session = related
        .filter(item => item.agentId === message.recipient.agentId)
        .filter(item => workspaceId === undefined || item.workspaceId === workspaceId)
        .filter(item => teamGroupId === undefined || item.metadata?.teamGroupId === teamGroupId)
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
