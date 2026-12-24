/** Task application service: the only writer of task/topic state transitions. */

import { createHash, randomBytes } from 'node:crypto'
import type { AttachmentRef } from '@she/protocol'
import { resolveTaskLane } from './lane.js'
import { deriveTaskTitle, taskEventIdentity } from './task-identity.js'
import {
  canTransitionTask,
  transitionTask,
  type ArtifactRepository,
  type Clock,
  type DomainError,
  type EventStore,
  type IdGenerator,
  type StoredEvent,
  type Task,
  type TaskPriority,
  type TaskRepository,
  type TaskRequestStore,
  type TaskRisk,
  type TaskStatus,
  type TaskTransitionPatch,
  type UnitOfWork,
  type Topic,
  type TopicRepository,
} from '@she/core'

export type TaskServiceErrorCode =
  | 'invalid_request'
  | 'not_found'
  | 'conflict'
  | 'forbidden'
  | 'lease_expired'
  | 'invalid_transition'

export class TaskServiceError extends Error {
  readonly code: TaskServiceErrorCode

  constructor(code: TaskServiceErrorCode, message: string) {
    super(message)
    this.name = 'TaskServiceError'
    this.code = code
  }
}

export interface SubmitTaskInput {
  /** Host-only preallocated task id; public callers never set this. */
  readonly taskId?: string
  /** Optional Topic label. Omitted for Workspace/Team/Session scoped tasks. */
  readonly topicId?: string
  /** Hard project/file scope. */
  readonly workspaceId?: string
  /** Explicit Workspace write intent; omitted keeps workspace-root behavior. */
  readonly workspaceWriteIntent?: 'workspace-root' | 'personal-shared-folder'
  readonly request: string
  readonly title?: string
  /** Optional shared-folder result document path for delegated tasks. */
  readonly resultPath?: string
  readonly attachments?: readonly AttachmentRef[]
  readonly priority?: TaskPriority
  readonly risk?: TaskRisk
  readonly idempotencyKey?: string
  /** Explicit execution target. */
  readonly agentId?: string
  /** Requested WorkerGroup retained for routing audit. */
  readonly targetGroupId?: string
  /** TeamGroup that owns a delegated task. */
  readonly teamGroupId?: string
  /** Delegation depth from the root task. */
  readonly delegationDepth?: number
  /** Explicit public-pool WorkerGrant used for routing. */
  readonly workerGrantId?: string
  /** Approved WorkTask commitment executed by this agent task. */
  readonly workTaskId?: string
  readonly agentSessionId?: string
  readonly sandboxName?: string
  readonly scheduleId?: string
  readonly parentTaskId?: string
  /** Root task of the task tree; defaults to this task for roots and inherits for children. */
  readonly rootTaskId?: string
  /** Coordinator of the task tree; defaults to the execution Agent for roots. */
  readonly coordinatorAgentId?: string
  readonly laneKey?: string
  readonly sessionMode?: 'new' | 'reuse' | 'resume'
  /** Communication message that created this task. */
  readonly originMessageId?: string
  /** Immutable connector/principal/conversation origin for routing and authorization. */
  readonly originConnectorId?: string
  readonly originPrincipalId?: string
  readonly originConversationKey?: string
  readonly originWorkspaceId?: string
  readonly originAgentSessionId?: string
  /** Agent that requested the task; worker reports route back to it. */
  readonly createdByAgentId?: string
  /** SHE AgentSession for the requesting agent. */
  readonly createdByAgentSessionId?: string
}

export interface SubmitTaskResult {
  /** Present only when the Task carries a Topic label. */
  readonly topic?: Topic
  readonly task: Task
  readonly events: readonly StoredEvent[]
  readonly deduplicated: boolean
}

export interface CancelTaskResult {
  readonly topic: Topic | undefined
  readonly task: Task
  readonly event: StoredEvent | undefined
}

export interface TaskServiceDeps {
  readonly clock: Clock
  readonly ids: IdGenerator
  readonly topics: TopicRepository
  readonly tasks: TaskRepository
  readonly artifacts: ArtifactRepository
  readonly requests: TaskRequestStore
  readonly events: EventStore
  readonly unitOfWork?: UnitOfWork
}

function excerptTwenty(raw: string): string {
  return Array.from(raw.trim()).slice(0, 20).join('')
}

function hashRequest(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex')
}

export class TaskService {
  constructor(private readonly deps: TaskServiceDeps) {}

  private async atomic<T>(fn: () => Promise<T>): Promise<T> {
    return this.deps.unitOfWork === undefined ? await fn() : await this.deps.unitOfWork.run(fn)
  }

  async submit(input: SubmitTaskInput): Promise<SubmitTaskResult> {
    return await this.atomic(async () => {
    const request = input.request
    if (request.trim() === '') throw new TaskServiceError('invalid_request', 'task request must not be empty')
    const explicitTopicId = input.topicId?.trim() || undefined
    const explicitWorkspaceId = input.workspaceId?.trim() || undefined
    const explicitTeamGroupId = input.teamGroupId?.trim() || undefined
    const explicitParentTaskId = input.parentTaskId?.trim() || undefined
    if (explicitTopicId === undefined && explicitWorkspaceId === undefined
      && explicitTeamGroupId === undefined && explicitParentTaskId === undefined) {
      throw new TaskServiceError('invalid_request', 'workspaceId, topicId, teamGroupId or parentTaskId is required')
    }

    const idempotencyKey = input.idempotencyKey?.trim() || undefined
    if (idempotencyKey !== undefined) {
      const existing = await this.deps.tasks.findByIdempotencyKey(idempotencyKey)
      if (existing !== undefined) {
        const existingTopic = existing.topicId === undefined
          ? undefined
          : await this.deps.topics.get(existing.topicId)
        return {
          ...(existingTopic === undefined ? {} : { topic: existingTopic }),
          task: existing,
          events: [],
          deduplicated: true,
        }
      }
    }

    const now = this.deps.clock.now()
    const topic = explicitTopicId === undefined ? undefined : await this.deps.topics.get(explicitTopicId)
    if (explicitTopicId !== undefined && topic === undefined) {
      throw new TaskServiceError('not_found', `topic not found: ${explicitTopicId}`)
    }
    const events: Parameters<EventStore['append']>[0][number][] = []

    const seq = await this.deps.tasks.nextSeq(topic?.id)
    const existingTasks = topic === undefined ? [] : await this.deps.tasks.listByTopic(topic.id)
    const resolvedAgentId = input.agentId?.trim() || topic?.defaultAgentId
    const resolvedTargetGroupId = input.targetGroupId?.trim()
    const resolvedWorkerGrantId = input.workerGrantId?.trim()
    const resolvedWorkTaskId = input.workTaskId?.trim()
    const resolvedAgentSessionId = input.agentSessionId?.trim()
    const resolvedSandboxName = input.sandboxName?.trim()
    const resolvedScheduleId = input.scheduleId?.trim()
    const resolvedParentTaskId = input.parentTaskId?.trim()
    const resolvedOriginMessageId = input.originMessageId?.trim()
    const resolvedTeamGroupId = input.teamGroupId?.trim()
    const resolvedCreatedByAgentId = input.createdByAgentId?.trim()
    const resolvedCreatedByAgentSessionId = input.createdByAgentSessionId?.trim()
    const parentTask = resolvedParentTaskId === undefined || resolvedParentTaskId === ''
      ? undefined
      : await this.deps.tasks.get(resolvedParentTaskId)
    const resolvedWorkspaceId = input.workspaceId?.trim() || parentTask?.workspaceId
    const resolvedWorkspaceWriteIntent = input.workspaceWriteIntent
      ?? parentTask?.workspaceWriteIntent
    const resolvedOriginConnectorId = input.originConnectorId?.trim() || parentTask?.originConnectorId
    const resolvedOriginPrincipalId = input.originPrincipalId?.trim() || parentTask?.originPrincipalId
    const resolvedOriginConversationKey = input.originConversationKey?.trim() || parentTask?.originConversationKey
    const resolvedOriginWorkspaceId = input.originWorkspaceId?.trim() || parentTask?.originWorkspaceId || resolvedWorkspaceId
    const resolvedOriginAgentSessionId = input.originAgentSessionId?.trim()
      || parentTask?.originAgentSessionId
      || resolvedAgentSessionId
    const explicitTaskId = input.taskId?.trim()
    if (explicitTaskId !== undefined && explicitTaskId !== '') {
      if (await this.deps.tasks.get(explicitTaskId) !== undefined) {
        throw new TaskServiceError('conflict', `task id already exists: ${explicitTaskId}`)
      }
    }
    const taskId = explicitTaskId !== undefined && explicitTaskId !== '' ? explicitTaskId : this.deps.ids.next('task')
    const resolvedRootTaskId = input.rootTaskId?.trim()
      || parentTask?.rootTaskId
      || parentTask?.id
      || taskId
    // coordinatorAgentId is audit/ownership metadata only. A root task must
    // not implicitly turn its executing Agent into a Team Coordinator.
    const resolvedCoordinatorAgentId = input.coordinatorAgentId?.trim()
      || parentTask?.coordinatorAgentId
    const resolvedLaneKey = input.laneKey?.trim() || resolveTaskLane(topic, {
      taskId,
      ...(resolvedAgentId === undefined || resolvedAgentId === '' ? {} : { agentId: resolvedAgentId }),
      ...(resolvedAgentSessionId === undefined || resolvedAgentSessionId === '' ? {} : { agentSessionId: resolvedAgentSessionId }),
    })
    const queuePosition = existingTasks.filter(task => task.status === 'queued').length + 1
    const resolvedTitle = deriveTaskTitle(request, input.title)
    const resolvedResultPath = input.resultPath?.trim()
    const task: Task = {
      id: taskId,
      title: resolvedTitle,
      ...(resolvedResultPath === undefined || resolvedResultPath === '' ? {} : { resultPath: resolvedResultPath }),
      ...(topic === undefined ? {} : { topicId: topic.id }),
      ...(resolvedWorkspaceId === undefined || resolvedWorkspaceId === '' ? {} : { workspaceId: resolvedWorkspaceId }),
      ...(resolvedWorkspaceWriteIntent === undefined ? {} : { workspaceWriteIntent: resolvedWorkspaceWriteIntent }),
      seq,
      status: 'queued',
      priority: input.priority ?? 'interactive',
      risk: input.risk ?? 'workspace-write',
      requestHash: hashRequest(request),
      requestExcerpt: excerptTwenty(request),
      idempotencyKey: idempotencyKey ?? null,
      attachments: input.attachments ?? [],
      originMessageId: resolvedOriginMessageId === undefined || resolvedOriginMessageId === '' ? null : resolvedOriginMessageId,
      ...(resolvedOriginConnectorId === undefined || resolvedOriginConnectorId === '' ? {} : { originConnectorId: resolvedOriginConnectorId }),
      ...(resolvedOriginPrincipalId === undefined || resolvedOriginPrincipalId === '' ? {} : { originPrincipalId: resolvedOriginPrincipalId }),
      ...(resolvedOriginConversationKey === undefined || resolvedOriginConversationKey === '' ? {} : { originConversationKey: resolvedOriginConversationKey }),
      ...(resolvedOriginWorkspaceId === undefined || resolvedOriginWorkspaceId === '' ? {} : { originWorkspaceId: resolvedOriginWorkspaceId }),
      ...(resolvedOriginAgentSessionId === undefined || resolvedOriginAgentSessionId === '' ? {} : { originAgentSessionId: resolvedOriginAgentSessionId }),
      lastReportMessageId: null,
      ...(resolvedCreatedByAgentId === undefined || resolvedCreatedByAgentId === '' ? {} : { createdByAgentId: resolvedCreatedByAgentId }),
      ...(resolvedCreatedByAgentSessionId === undefined || resolvedCreatedByAgentSessionId === '' ? {} : { createdByAgentSessionId: resolvedCreatedByAgentSessionId }),
      agentSessionId: resolvedAgentSessionId === undefined || resolvedAgentSessionId === '' ? null : resolvedAgentSessionId,
      sandboxName: resolvedSandboxName === undefined || resolvedSandboxName === '' ? null : resolvedSandboxName,
      ...(resolvedAgentId === undefined || resolvedAgentId === '' ? {} : { agentId: resolvedAgentId }),
      ...(resolvedTargetGroupId === undefined || resolvedTargetGroupId === '' ? {} : { targetGroupId: resolvedTargetGroupId }),
      ...(resolvedWorkerGrantId === undefined || resolvedWorkerGrantId === '' ? {} : { workerGrantId: resolvedWorkerGrantId }),
      ...(resolvedWorkTaskId === undefined || resolvedWorkTaskId === '' ? {} : { workTaskId: resolvedWorkTaskId }),
      ...(resolvedScheduleId === undefined || resolvedScheduleId === '' ? {} : { scheduleId: resolvedScheduleId }),
      ...(resolvedParentTaskId === undefined || resolvedParentTaskId === '' ? {} : { parentTaskId: resolvedParentTaskId }),
      ...(resolvedRootTaskId === undefined || resolvedRootTaskId === '' ? {} : { rootTaskId: resolvedRootTaskId }),
      ...(resolvedCoordinatorAgentId === undefined || resolvedCoordinatorAgentId === '' ? {} : { coordinatorAgentId: resolvedCoordinatorAgentId }),
      ...(resolvedTeamGroupId === undefined || resolvedTeamGroupId === '' ? {} : { teamGroupId: resolvedTeamGroupId }),
      ...(input.delegationDepth === undefined ? {} : { delegationDepth: input.delegationDepth }),
      laneKey: resolvedLaneKey,
      ...(input.sessionMode === undefined ? {} : { sessionMode: input.sessionMode }),
      reportArtifactId: null,
      error: null,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      finishedAt: null,
    }
    await this.deps.tasks.save(task)
    await this.deps.requests.put(task.id, request)
    events.push({
      eventId: this.deps.ids.next('event'),
      aggregateType: 'task',
      aggregateId: task.id,
      type: 'task.enqueued',
      occurredAt: now,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      payload: {
        ...taskEventIdentity(task),
        taskId: task.id,
        ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
        ...(task.workspaceId === undefined ? {} : { workspaceId: task.workspaceId }),
        ...(task.teamGroupId === undefined ? {} : { teamGroupId: task.teamGroupId }),
        seq,
        priority: task.priority,
        queuePosition,
        ...(task.agentSessionId === null ? {} : { agentSessionId: task.agentSessionId }),
      },
    })
    const stored = await this.deps.events.append(events)
    return {
      ...(topic === undefined ? {} : { topic }),
      task,
      events: stored,
      deduplicated: false,
    }
  
    })}

  async getTask(taskId: string): Promise<Task | undefined> {
    return this.deps.tasks.get(taskId)
  }

  async getTopic(topicId: string): Promise<Topic | undefined> {
    return this.deps.topics.get(topicId)
  }

  async cancelTask(taskId: string, reason?: string): Promise<CancelTaskResult> {
    return await this.atomic(async () => {
    const task = await this.deps.tasks.get(taskId)
    if (task === undefined) throw new TaskServiceError('not_found', `task not found: ${taskId}`)
    if (!canTransitionTask(task.status, 'cancelled')) {
      throw new TaskServiceError('invalid_transition', `cannot cancel task in status ${task.status}`)
    }
    return this.transitionTask(task, 'cancelled', reason)
  
    })}

  async transitionTask(
    taskOrId: Task | string,
    to: TaskStatus,
    reason?: string,
    patch: TaskTransitionPatch = {},
  ): Promise<CancelTaskResult> {
    return await this.atomic(async () => {
    // Always resolve the latest persisted state before validating a
    // transition. Waiting/approval control paths may update the Task while a
    // TaskRunner still holds an older snapshot.
    const task = typeof taskOrId === 'string'
      ? await this.deps.tasks.get(taskOrId)
      : (await this.deps.tasks.get(taskOrId.id)) ?? taskOrId
    if (task === undefined) throw new TaskServiceError('not_found', `task not found: ${taskOrId}`)
    if (!canTransitionTask(task.status, to)) {
      throw new TaskServiceError('invalid_transition', `invalid task transition: ${task.status} -> ${to}`)
    }
    const now = this.deps.clock.now()
    const next = transitionTask(task, to, now, patch)
    await this.deps.tasks.save(next)
    const error: DomainError | null = next.error
    const event = {
      eventId: this.deps.ids.next('event'),
      aggregateType: 'task' as const,
      aggregateId: next.id,
      type: 'task.status_changed' as const,
      occurredAt: now,
      payload: {
        ...taskEventIdentity(next),
        taskId: next.id,
        ...(next.topicId === undefined ? {} : { topicId: next.topicId }),
        ...(next.workspaceId === undefined ? {} : { workspaceId: next.workspaceId }),
        ...(next.teamGroupId === undefined ? {} : { teamGroupId: next.teamGroupId }),
        from: task.status,
        to,
        ...(reason === undefined ? {} : { reason }),
        ...(error === null ? {} : { error }),
        ...(next.agentSessionId === null ? {} : { agentSessionId: next.agentSessionId }),
        ...(to === 'succeeded'
          ? { summary: Array.from((next.title ?? next.requestExcerpt ?? '任务已完成').trim()).slice(0, 500).join('') || '任务已完成' }
          : {}),
      },
    }
    const stored = await this.deps.events.append([event])
    // Topic is a label snapshot only; task state transitions never write
    // queue ownership fields back onto it.
    const topic = next.topicId === undefined ? undefined : await this.deps.topics.get(next.topicId)
    return { topic, task: next, event: stored[0] }
  
    })}
}

export class SystemClock implements Clock {
  now(): number {
    return Date.now()
  }
}

export class SequentialIdGenerator implements IdGenerator {
  private value = 0

  next(prefix: string): string {
    this.value += 1
    return `${prefix}-${String(this.value).padStart(6, '0')}`
  }
}

/**
 * Production id generator. Time-ordered for readability, with per-process
 * counter and random entropy so restarting core can never reuse an existing id.
 */
export class TimeOrderedIdGenerator implements IdGenerator {
  private counter = 0
  private readonly instance = randomBytes(4).toString('hex')

  next(prefix: string): string {
    this.counter += 1
    return `${prefix}-${Date.now().toString(36)}-${this.instance}-${this.counter.toString(36)}`
  }
}
