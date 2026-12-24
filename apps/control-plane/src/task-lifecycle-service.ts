/** Task read model, cancellation and retry-as-new-task service. */

import type {
  AgentSessionRepository,
  ArtifactRepository,
  Clock,
  CommunicationMessage,
  CommunicationRepository,
  EventStore,
  IdGenerator,
  LeaseRepository,
  TaskRepository,
  TaskRequestStore,
  Task,
  TopicRepository,
  UnitOfWork,
} from '@she/core'
import { TaskService, TopicManagementError, summarizeToolActivity } from '@she/control'
import { TASK_TERMINAL_STATUSES } from '@she/core'
import type {
  ArtifactListItem,
  CancelTaskRequest,
  ClarifyTaskRequest,
  GatewayTaskSnapshot,
  RetryTaskRequest,
  SubmitTaskResponse,
  TaskDetailView,
} from '@she/protocol'
import { topicSessionView, topicTaskView } from './topic-query-service.js'
import type { TaskSubmissionService } from './task-submission-service.js'

export interface TaskLifecycleDeps {
  readonly commands: TaskService
  readonly taskSubmission: TaskSubmissionService
  readonly topics: TopicRepository
  readonly tasks: TaskRepository
  readonly sessions: AgentSessionRepository
  readonly artifacts: ArtifactRepository
  readonly leases: LeaseRepository
  readonly requests: TaskRequestStore
  readonly events: EventStore
  readonly communications: CommunicationRepository
  readonly ids: IdGenerator
  readonly clock: Clock
  readonly cancelRunningTask?: (taskId: string, reason: string) => void
  /** Cancel durable task wait registrations through the control path. */
  readonly cancelTaskWaits?: (taskId: string, reason: string) => Promise<void> | void
  /** Optional runtime metrics hooks for cancellation observability. */
  readonly onCancelRequest?: () => void
  readonly onCancelSettled?: (outcome: {
    readonly alreadyTerminal: boolean
    readonly affectedTaskIds: readonly string[]
  }) => void
  readonly onCancelFailed?: () => void
  readonly unitOfWork?: UnitOfWork
}

export interface TaskCancelOutcome {
  readonly detail: TaskDetailView
  readonly alreadyTerminal: boolean
  readonly affectedTaskIds: readonly string[]
}

/**
 * Statuses from which cancellation is an idempotent no-op. `needs_attention`
 * is intentionally absent: the state machine allows a user to cancel a task
 * that is waiting for clarification.
 */
const CANCELLATION_NOOP_STATUSES = new Set<Task['status']>(['succeeded', 'failed', 'interrupted', 'cancelled'])

export class TaskLifecycleService {
  constructor(private readonly deps: TaskLifecycleDeps) {}

  private async atomic<T>(fn: () => Promise<T>): Promise<T> {
    return this.deps.unitOfWork === undefined ? await fn() : await this.deps.unitOfWork.run(fn)
  }

  async list(query: {
    readonly topicId?: string
    readonly workspaceId?: string
    readonly teamGroupId?: string
    readonly agentSessionId?: string
    readonly status?: string
    readonly limit?: number
    readonly offset?: number
  } = {}): Promise<readonly GatewayTaskSnapshot[]> {
    const limit = query.limit ?? 200
    const offset = query.offset ?? 0
    const tasks = await this.deps.tasks.listPage({
      ...(query.topicId === undefined ? {} : { topicId: query.topicId }),
      ...(query.workspaceId === undefined ? {} : { workspaceId: query.workspaceId }),
      ...(query.teamGroupId === undefined ? {} : { teamGroupId: query.teamGroupId }),
      ...(query.agentSessionId === undefined ? {} : { agentSessionId: query.agentSessionId }),
      ...(query.status === undefined ? {} : { status: query.status as import('@she/core').Task['status'] }),
      limit,
      offset,
    })
    return tasks.map(topicTaskView)
  }

  async get(taskId: string): Promise<TaskDetailView | undefined> {
    const task = await this.deps.tasks.get(taskId)
    if (task === undefined) return undefined
    const [topic, session, lease, artifacts, events] = await Promise.all([
      task.topicId === undefined ? Promise.resolve(undefined) : this.deps.topics.get(task.topicId),
      task.agentSessionId === null ? Promise.resolve(undefined) : this.deps.sessions.get(task.agentSessionId),
      this.deps.leases.findByTaskId(task.id),
      this.deps.artifacts.listByTask(task.id),
      this.deps.events.listLatestByAggregate === undefined
        ? this.deps.events.listByAggregate('task', task.id, 500)
        : this.deps.events.listLatestByAggregate('task', task.id, 500),
    ])
    const artifactViews: ArtifactListItem[] = artifacts.map(artifact => ({
      id: artifact.id,
      fileName: artifact.fileName,
      bytes: artifact.bytes,
      sha256: artifact.sha256,
      taskId: artifact.taskId,
      downloadPath: `/v1/artifacts/${encodeURIComponent(artifact.id)}/download`,
    }))
    const toolActivity = summarizeToolActivity(events, { includeCalls: false })
    return {
      task: topicTaskView(task),
      topic: topic === undefined ? null : {
        id: topic.id,
        title: topic.title,
        status: topic.status,
      },
      session: session === undefined ? null : topicSessionView(session),
      lease: lease === undefined ? null : {
        id: lease.id,
        ownerId: lease.ownerId,
        acquiredAt: lease.acquiredAt,
        heartbeatAt: lease.heartbeatAt,
        expiresAt: lease.expiresAt,
        ttlMs: lease.ttlMs,
      },
      artifacts: artifactViews,
      ...(toolActivity.total === 0 ? {} : { toolActivity }),
      events: events.map(stored => ({
        eventId: stored.event.eventId,
        sequence: stored.sequence,
        cursor: stored.cursor,
        type: stored.event.type,
        occurredAt: stored.event.occurredAt,
        payload: stored.event.payload,
      })),
    }
  }

  async cancel(taskId: string, input: CancelTaskRequest): Promise<TaskDetailView> {
    return (await this.cancelWithOutcome(taskId, input)).detail
  }

  /**
   * Cancel one task, optionally cascading through its non-terminal task tree,
   * and return the set of tasks affected by this call. The persisted state
   * transition happens before runtime abort/wait settlement side effects so a
   * racing runtime event cannot resurrect the task.
   */
  async cancelWithOutcome(taskId: string, input: CancelTaskRequest): Promise<TaskCancelOutcome> {
    this.deps.onCancelRequest?.()
    try {
      const outcome = await this.atomic(async () => {
        const task = await this.deps.tasks.get(taskId)
        if (task === undefined) throw new TopicManagementError('not_found', `task not found: ${taskId}`)
        const reason = input.reason?.trim() || 'api cancel'
        const cancelChildren = input.cancelChildren ?? true
        const alreadyTerminal = CANCELLATION_NOOP_STATUSES.has(task.status)

        // A normal cancel also cascades to non-terminal descendants. A repeated
        // cancel on an already-cancelled root is allowed to clean up lingering
        // descendants, while other terminal tasks are pure no-ops.
        const mayCascade = cancelChildren && (!alreadyTerminal || task.status === 'cancelled')
        const descendants = mayCascade ? await this.collectDescendants(task.id) : []
        const candidates: Task[] = []
        if (!alreadyTerminal) candidates.push(task)
        for (const child of descendants) {
          if (!CANCELLATION_NOOP_STATUSES.has(child.status)
            && !candidates.some(item => item.id === child.id)) {
            candidates.push(child)
          }
        }

        const affectedTaskIds: string[] = []
        for (const candidate of candidates) {
          try {
            await this.deps.commands.cancelTask(candidate.id, reason)
            affectedTaskIds.push(candidate.id)
          } catch {
            // The task may have raced to a terminal state; idempotent cancel
            // must not turn a lost race into a user-facing error.
          }
        }

        // Side effects run after every cancellation is persisted. Each is
        // best-effort so one broken runtime hook cannot roll back durable state.
        for (const affectedId of affectedTaskIds) {
          await Promise.resolve(this.deps.cancelTaskWaits?.(affectedId, reason)).catch(() => undefined)
          try {
            this.deps.cancelRunningTask?.(affectedId, reason)
          } catch {
            // Durable cancelled state remains authoritative; recovery will
            // reconcile an unresponsive runtime on the next worker sweep.
          }
        }

        const detail = await this.get(taskId)
        if (detail === undefined) throw new TopicManagementError('not_found', `task disappeared after cancel: ${taskId}`)
        return { detail, alreadyTerminal, affectedTaskIds }
      })
      this.deps.onCancelSettled?.({
        alreadyTerminal: outcome.alreadyTerminal,
        affectedTaskIds: outcome.affectedTaskIds,
      })
      return outcome
    } catch (error) {
      this.deps.onCancelFailed?.()
      throw error
    }
  }

  private async collectDescendants(rootTaskId: string): Promise<readonly Task[]> {
    const all = await this.deps.tasks.listAll()
    const byParent = new Map<string, Task[]>()
    for (const candidate of all) {
      if (candidate.parentTaskId === undefined) continue
      const siblings = byParent.get(candidate.parentTaskId) ?? []
      siblings.push(candidate)
      byParent.set(candidate.parentTaskId, siblings)
    }
    const descendants: Task[] = []
    const queue = [...(byParent.get(rootTaskId) ?? [])]
    const seen = new Set<string>()
    while (queue.length > 0) {
      const current = queue.shift()!
      if (seen.has(current.id) || current.id === rootTaskId) continue
      seen.add(current.id)
      descendants.push(current)
      queue.push(...(byParent.get(current.id) ?? []))
    }
    return descendants
  }

  async clarify(taskId: string, input: ClarifyTaskRequest): Promise<TaskDetailView> {
    return await this.atomic(async () => {
      const task = await this.deps.tasks.get(taskId)
      if (task === undefined) throw new TopicManagementError('not_found', `task not found: ${taskId}`)
      if (task.status !== 'needs_attention') {
        throw new TopicManagementError('conflict', `only needs_attention tasks can be clarified; current status is ${task.status}`)
      }
      if (task.agentId === undefined || task.agentId.trim() === '') {
        throw new TopicManagementError('conflict', `task ${taskId} has no worker agent`)
      }
      const text = input.text.trim()
      if (text === '') throw new TopicManagementError('invalid_request', 'clarification text must not be empty')
      const original = await this.deps.requests.get(task.id)
      if (original === undefined || original.trim() === '') {
        throw new TopicManagementError('conflict', 'original task request is no longer retained; cannot clarify')
      }
      const now = this.deps.clock.now()
      const communicationId = this.deps.ids.next('communication')
      const message: CommunicationMessage = {
        id: communicationId,
        schema: 1,
        kind: 'task.clarification',
        deliveryClass: 'task',
        sender: {
          role: 'secretary',
          ...(task.createdByAgentId === undefined ? {} : { agentId: task.createdByAgentId }),
        },
        recipient: {
          role: 'worker',
          agentId: task.agentId,
          ...(task.agentSessionId === null ? {} : { sessionId: task.agentSessionId }),
        },
        correlation: {
          ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
          taskId: task.id,
          threadId: `task:${task.id}`,
          ...(task.lastReportMessageId === null ? {} : { parentMessageId: task.lastReportMessageId }),
        },
        idempotencyKey: input.requestId?.trim() || `task-clarification:${task.id}:${now.toString(36)}`,
        priority: 'high',
        payload: { type: 'text', text },
        createdAt: now,
        state: 'queued',
        attempt: 0,
      }
      await this.deps.communications.save(message)
      await this.deps.events.append([{
        eventId: this.deps.ids.next('event'),
        aggregateType: 'communication',
        aggregateId: message.id,
        type: 'communication.enqueued',
        occurredAt: now,
        payload: {
          communicationId: message.id,
          kind: message.kind,
          deliveryClass: message.deliveryClass,
          ...(task.createdByAgentId === undefined ? {} : { senderAgentId: task.createdByAgentId }),
          recipientAgentId: task.agentId,
          taskId: task.id,
          ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
        },
      }])
      await this.deps.requests.put(task.id, `${original.trimEnd()}\n\n[SHE task clarification]\n${text}`)
      await this.deps.commands.transitionTask(task, 'queued', 'secretary_clarification', { finishedAt: null })
      const detail = await this.get(taskId)
      if (detail === undefined) throw new TopicManagementError('not_found', `task disappeared after clarification: ${taskId}`)
      return detail
    })
  }

  async retry(taskId: string, input: RetryTaskRequest): Promise<SubmitTaskResponse> {
    return await this.atomic(async () => {
    const task = await this.deps.tasks.get(taskId)
    if (task === undefined) throw new TopicManagementError('not_found', `task not found: ${taskId}`)
    if (!TASK_TERMINAL_STATUSES.has(task.status)) {
      throw new TopicManagementError('conflict', `only terminal tasks can be retried; current status is ${task.status}`)
    }
    const request = input.request?.trim() || await this.deps.requests.get(task.id)
    if (request === undefined || request.trim() === '') {
      throw new TopicManagementError('conflict', 'raw task request is no longer retained; provide request to retry')
    }
    const agentId = input.agentId?.trim() || task.agentId
    return await this.deps.taskSubmission.submit({
      request,
      ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
      ...(task.workspaceId === undefined ? {} : { workspaceId: task.workspaceId }),
      ...(agentId === undefined ? {} : { agentId }),
      ...(input.agentSessionId === undefined ? {} : { agentSessionId: input.agentSessionId }),
      sessionMode: input.sessionMode ?? 'new',
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(task.attachments.length === 0 ? {} : { attachments: task.attachments }),
      idempotencyKey: `retry:${task.id}:${Date.now().toString(36)}`,
    }, {
      ...(task.originConnectorId === undefined ? {} : { originConnectorId: task.originConnectorId }),
      ...(task.originPrincipalId === undefined ? {} : { originPrincipalId: task.originPrincipalId }),
      ...(task.originConversationKey === undefined ? {} : { originConversationKey: task.originConversationKey }),
      ...(task.originWorkspaceId === undefined ? {} : { originWorkspaceId: task.originWorkspaceId }),
      ...(task.originAgentSessionId === undefined ? {} : { originAgentSessionId: task.originAgentSessionId }),
    })
    })
  }
}
