/** Concurrent host/sandbox agent task worker. */

import type { GatewayWorkerHealth } from '@she/protocol'
import { TaskRunner, type ResolvedTaskAgent, type TopicQueueDeps } from '@she/control'
import type { OpenCodeAgentAdapter } from '@she/agent-opencode'
import type { AgentRunRepository, AgentSessionRepository, CommunicationRepository, Task, Topic } from '@she/core'
import type { AgentModelRef } from '@she/protocol'
import type { TaskCancellationRegistry } from './task-cancellation.js'

export interface TaskWorkerOptions {
  readonly deps: TopicQueueDeps & { readonly sessions?: AgentSessionRepository; readonly agentRuns?: AgentRunRepository; readonly communications?: CommunicationRepository }
  readonly agent?: OpenCodeAgentAdapter
  readonly resolveAgent?: (task: Task, topic: Topic | undefined) => Promise<ResolvedTaskAgent>
  readonly workspacePath: string
  readonly pollIntervalMs: number
  readonly leaseTtlMs?: number
  readonly model?: AgentModelRef
  /** Number of independent claim loops. Both queues enforce session serialization. */
  readonly concurrency?: number
  /** Legacy per-Topic queue or global scope-based TaskQueue v2. Defaults to v2. */
  readonly queueMode?: 'legacy' | 'v2'
  /** Serialize active non-read-only tasks sharing a WorkspaceId in v2 mode. */
  readonly workspaceWriteLock?: boolean
  readonly cancellations?: TaskCancellationRegistry
  /** Shared per-agent + per-AgentSession turn lock with inbox delivery. */
  readonly runAgentTurn?: (agentId: string, fn: () => Promise<void>, sessionId?: string) => Promise<void>
  /** Optional host-computed Team MCP tool allowlist for each runtime session. */
  readonly allowedTeamToolsForAgent?: import('@she/control').TaskRunnerDeps['allowedTeamToolsForAgent']
  readonly agentConcurrencyLimit?: (agentId: string) => Promise<number> | number
  readonly reserveAgentSlot?: (task: Task) => Promise<boolean> | boolean
  readonly releaseAgentSlot?: (task: Task) => Promise<void> | void
  /** Durable terminal-task hook used by worker data lifecycle. */
  readonly onTaskTerminal?: (task: Task) => Promise<void>
  /** Optional host-authored context prepended to the agent prompt. */
  readonly promptContextForTask?: import('@she/control').TaskRunnerDeps['promptContextForTask']
  /** Resolve a durable-wait resume prompt for a task promoted to ready. */
  readonly resolveResumePrompt?: import('@she/control').TaskRunnerDeps['resolveResumePrompt']
  /** Active durable wait probe used before settling a completed turn. */
  readonly activeWaitForTask?: import('@she/control').TaskRunnerDeps['activeWaitForTask']
  /** Optional materializer for durable inbound task attachments. */
  readonly materializeAttachments?: import('@she/control').TaskRunnerDeps['materializeAttachments']
  /** Structured permission event handler owned by control-plane approval wiring. */
  readonly onPermissionRequest?: import('@she/control').TaskRunnerDeps['onPermissionRequest']
  /** Bound graceful-stop waiting time; the caller still owns process exit. */
  readonly stopTimeoutMs?: number
  readonly diagnostics?: { increment(name: string, by?: number): void }
}

export class TaskWorker {
  private readonly runner: TaskRunner
  private readonly controller = new AbortController()
  private readonly concurrency: number
  private readonly queueMode: 'legacy' | 'v2'
  private readonly activeTaskIds = new Set<string>()
  private loopPromises: Promise<void>[] = []
  private topicCursor = 0
  private state: GatewayWorkerHealth['state'] = 'idle'
  private lastTaskId: string | undefined
  private lastError: string | undefined
  private updatedAt = Date.now()

  constructor(private readonly options: TaskWorkerOptions) {
    const concurrency = options.concurrency ?? 1
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) {
      throw new Error('worker concurrency must be an integer between 1 and 32')
    }
    this.concurrency = concurrency
    this.queueMode = options.queueMode ?? 'v2'
    this.runner = new TaskRunner(
      {
        ...options.deps,
        ...(options.agent === undefined ? {} : { agent: options.agent }),
        ...(options.resolveAgent === undefined ? {} : { resolveAgent: options.resolveAgent }),
        ...(options.cancellations === undefined ? {} : { signalForTask: taskId => options.cancellations!.begin(taskId) }),
        ...(options.runAgentTurn === undefined ? {} : { runAgentTurn: options.runAgentTurn }),
        ...(options.allowedTeamToolsForAgent === undefined ? {} : { allowedTeamToolsForAgent: options.allowedTeamToolsForAgent }),
        ...(options.agentConcurrencyLimit === undefined ? {} : { agentConcurrencyLimit: options.agentConcurrencyLimit }),
        ...(options.reserveAgentSlot === undefined ? {} : { reserveAgentSlot: options.reserveAgentSlot }),
        ...(options.releaseAgentSlot === undefined ? {} : { releaseAgentSlot: options.releaseAgentSlot }),
        ...(options.onTaskTerminal === undefined ? {} : { onTaskTerminal: options.onTaskTerminal }),
        ...(options.promptContextForTask === undefined ? {} : { promptContextForTask: options.promptContextForTask }),
        ...(options.resolveResumePrompt === undefined ? {} : { resolveResumePrompt: options.resolveResumePrompt }),
        ...(options.activeWaitForTask === undefined ? {} : { activeWaitForTask: options.activeWaitForTask }),
        ...(options.materializeAttachments === undefined ? {} : { materializeAttachments: options.materializeAttachments }),
        ...(options.onPermissionRequest === undefined ? {} : { onPermissionRequest: options.onPermissionRequest }),
      },
      {
        ...(options.leaseTtlMs === undefined ? {} : { defaultLeaseTtlMs: options.leaseTtlMs }),
        ...(options.workspaceWriteLock === undefined ? {} : { workspaceWriteLock: options.workspaceWriteLock }),
      },
    )
  }

  start(): void {
    if (this.loopPromises.length > 0) return
    this.state = 'idle'
    this.updatedAt = Date.now()
    this.loopPromises = Array.from({ length: this.concurrency }, (_, index) => this.loop(index + 1))
  }

  async stop(): Promise<void> {
    // Abort the loops and in-flight prompts first; waiting for a 30-minute
    // prompt before cancelling it would make upgrades and shutdowns hang.
    this.controller.abort()
    this.options.cancellations?.cancelAll('worker stopping')
    const loops = this.loopPromises
    this.loopPromises = []
    const timeoutMs = this.options.stopTimeoutMs ?? 10_000
    await Promise.race([
      Promise.all(loops.map(promise => promise.catch(() => undefined))),
      new Promise<void>(resolve => {
        const timer = setTimeout(resolve, timeoutMs)
        timer.unref()
      }),
    ])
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

  private recordClaim(task: Task): void {
    this.options.diagnostics?.increment(this.queueMode === 'v2' ? 'v2_queue_claims' : 'legacy_queue_claims')
    this.options.cancellations?.begin(task.id)
    this.activeTaskIds.add(task.id)
    this.state = 'running'
    this.lastTaskId = task.id
    this.lastError = undefined
    this.updatedAt = Date.now()
  }

  private recordResult(task: Task): void {
    this.options.cancellations?.finish(task.id)
    this.activeTaskIds.delete(task.id)
    this.lastTaskId = task.id
    this.lastError = task.error?.message
    this.updatedAt = Date.now()
  }

  private async claimNextV2(ownerId: string): Promise<Task | undefined> {
    const result = await this.runner.runNext({
      ownerId,
      workspacePath: this.options.workspacePath,
      ...(this.options.model === undefined ? {} : { model: this.options.model }),
      onClaim: task => this.recordClaim(task),
    })
    if (result === undefined) return undefined
    this.recordResult(result.task)
    return result.task
  }

  private async claimNextLegacy(ownerId: string): Promise<Task | undefined> {
    const topics = this.options.deps.topics.listActive !== undefined
      ? await this.options.deps.topics.listActive()
      : (await this.options.deps.topics.listAll()).filter(topic => topic.status === 'active')
    const start = topics.length === 0 ? 0 : this.topicCursor % topics.length
    for (let offset = 0; offset < topics.length; offset += 1) {
      if (this.controller.signal.aborted) break
      const topicIndex = (start + offset) % topics.length
      const topic = topics[topicIndex]!
      if (topic.status !== 'active') continue
      const result = await this.runner.runNext({
        topicId: topic.id,
        ownerId,
        workspacePath: this.options.workspacePath,
        ...(this.options.model === undefined ? {} : { model: this.options.model }),
        onClaim: task => this.recordClaim(task),
      })
      if (result === undefined) continue
      this.topicCursor = topics.length === 0 ? 0 : (topicIndex + 1) % topics.length
      this.recordResult(result.task)
      return result.task
    }
    return undefined
  }

  private async loop(index: number): Promise<void> {
    const ownerId = `control-plane-worker-${String(index)}`
    while (!this.controller.signal.aborted) {
      let worked = false
      try {
        const task = this.queueMode === 'v2'
          ? await this.claimNextV2(ownerId)
          : await this.claimNextLegacy(ownerId)
        worked = task !== undefined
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

