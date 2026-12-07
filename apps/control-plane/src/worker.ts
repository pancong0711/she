/** Concurrent host/sandbox agent task worker. */

import type { GatewayWorkerHealth } from '@she/protocol'
import { TaskRunner, type ResolvedTaskAgent, type RunNextResult, type TopicQueueDeps } from '@she/control'
import type { OpenCodeAgentAdapter } from '@she/agent-opencode'
import type { AgentSessionRepository, Task, Topic } from '@she/core'
import type { AgentModelRef } from '@she/protocol'
import type { TaskCancellationRegistry } from './task-cancellation.js'

export interface TaskWorkerOptions {
  readonly deps: TopicQueueDeps & { readonly sessions?: AgentSessionRepository }
  readonly agent?: OpenCodeAgentAdapter
  readonly resolveAgent?: (task: Task, topic: Topic) => Promise<ResolvedTaskAgent>
  readonly workspacePath: string
  readonly pollIntervalMs: number
  readonly leaseTtlMs?: number
  readonly model?: AgentModelRef
  /** Number of independent claim loops. TopicQueue still enforces lane/session serialization. */
  readonly concurrency?: number
  readonly cancellations?: TaskCancellationRegistry
  /** Optional post-settlement hook; failures are reported but do not change task status. */
  readonly onTaskSettled?: (result: RunNextResult) => Promise<void> | void
}

export class TaskWorker {
  private readonly runner: TaskRunner
  private readonly controller = new AbortController()
  private readonly concurrency: number
  private readonly activeTaskIds = new Set<string>()
  private loopPromises: Promise<void>[] = []
  private state: GatewayWorkerHealth['state'] = 'idle'
  private lastTaskId: string | undefined
  private lastError: string | undefined
  private taskSettledHandler: ((result: RunNextResult) => Promise<void> | void) | undefined
  private updatedAt = Date.now()

  constructor(private readonly options: TaskWorkerOptions) {
    const concurrency = options.concurrency ?? 1
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) {
      throw new Error('worker concurrency must be an integer between 1 and 32')
    }
    this.concurrency = concurrency
    this.taskSettledHandler = options.onTaskSettled
    this.runner = new TaskRunner(
      {
        ...options.deps,
        ...(options.agent === undefined ? {} : { agent: options.agent }),
        ...(options.resolveAgent === undefined ? {} : { resolveAgent: options.resolveAgent }),
        ...(options.cancellations === undefined ? {} : { signalForTask: taskId => options.cancellations!.begin(taskId) }),
      },
      options.leaseTtlMs === undefined ? {} : { defaultLeaseTtlMs: options.leaseTtlMs },
    )
  }

  setTaskSettledHandler(handler: ((result: RunNextResult) => Promise<void> | void) | undefined): void {
    this.taskSettledHandler = handler
  }

  start(): void {
    if (this.loopPromises.length > 0) return
    this.state = 'idle'
    this.updatedAt = Date.now()
    this.loopPromises = Array.from({ length: this.concurrency }, (_, index) => this.loop(index + 1))
  }

  async stop(): Promise<void> {
    this.controller.abort()
    // Active TaskRunner prompts only observe per-task signals. Cancel them
    // before waiting, otherwise shutdown can block for the full agent timeout.
    this.options.cancellations?.cancelAll()
    await Promise.all(this.loopPromises.map(promise => promise.catch(() => undefined)))
    this.loopPromises = []
    this.activeTaskIds.clear()
    this.state = 'stopped'
    this.updatedAt = Date.now()
  }

  status(): GatewayWorkerHealth {
    return {
      enabled: true,
      state: this.activeTaskIds.size > 0 ? 'running' : this.state,
      ...(this.lastTaskId === undefined ? {} : { lastTaskId: this.lastTaskId }),
      ...(this.lastError === undefined ? {} : { lastError: this.lastError }),
      updatedAt: this.updatedAt,
    }
  }

  private async loop(index: number): Promise<void> {
    const ownerId = `control-plane-worker-${String(index)}`
    while (!this.controller.signal.aborted) {
      let worked = false
      try {
        const topics = await this.options.deps.topics.listAll()
        for (const topic of topics) {
          if (this.controller.signal.aborted) break
          if (topic.status !== 'active') continue
          const result = await this.runner.runNext({
            topicId: topic.id,
            ownerId,
            workspacePath: this.options.workspacePath,
            ...(this.options.model === undefined ? {} : { model: this.options.model }),
            onClaim: task => {
              this.options.cancellations?.begin(task.id)
              this.activeTaskIds.add(task.id)
              this.state = 'running'
              this.lastTaskId = task.id
              this.lastError = undefined
              this.updatedAt = Date.now()
            },
          })
          if (result !== undefined) {
            worked = true
            this.options.cancellations?.finish(result.task.id)
            this.activeTaskIds.delete(result.task.id)
            this.lastTaskId = result.task.id
            this.lastError = result.task.error?.message
            this.updatedAt = Date.now()
            if (this.taskSettledHandler !== undefined) {
              try {
                await this.taskSettledHandler(result)
              } catch (error) {
                this.state = 'error'
                this.lastError = error instanceof Error ? error.message : String(error)
                this.updatedAt = Date.now()
              }
            }
            break
          }
        }
      } catch (error) {
        this.state = 'error'
        this.lastError = error instanceof Error ? error.message : String(error)
        this.updatedAt = Date.now()
      }
      if (!worked) {
        if (this.activeTaskIds.size === 0) this.state = 'idle'
        this.updatedAt = Date.now()
        await new Promise<void>(resolvePromise => {
          const timer = setTimeout(resolvePromise, this.options.pollIntervalMs)
          timer.unref()
        })
      } else if (this.activeTaskIds.size > 0) {
        this.state = 'running'
      }
    }
  }
}
