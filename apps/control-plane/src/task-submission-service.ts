/** Submit tasks to explicit agent/sandbox targets and bind them to durable sessions. */

import type { AgentSession, AgentSessionPreferenceRepository, AgentSessionRepository, CommunicationMessage, CommunicationRepository, EventStore, IdGenerator, Task, TaskRepository, Topic, TopicAgentSessionPreferenceRepository, TopicRepository, UnitOfWork, WorkspaceRepository } from '@she/core'
import { TaskService, TopicManagementError, type TopicManagementService } from '@she/control'
import type { AgentInstanceView, SubmitTaskRequest, SubmitTaskResponse, TaskRoutingView } from '@she/protocol'
import { isDshAcpAgent, normalizeDshAgentPreset, resolveNewSessionAgentPreset } from './agent-preset.js'
import type { WorkerGroupRouter } from './worker-group-router.js'
import { topicTaskView } from './topic-query-service.js'

export interface TaskSubmissionDeps {
  readonly commands: TaskService
  readonly topics: TopicRepository
  readonly tasks: TaskRepository
  readonly sessions: AgentSessionRepository
  /** Preferred Session keyed by Agent+Workspace (Phase 2). */
  readonly sessionPreferences?: AgentSessionPreferenceRepository
  /** Legacy Topic-keyed preferred Session fallback. */
  readonly preferences?: TopicAgentSessionPreferenceRepository
  readonly topicManagement: TopicManagementService
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined>
  readonly workerGroupRouter?: WorkerGroupRouter
  readonly now: () => number
  readonly communications?: CommunicationRepository
  readonly ids?: IdGenerator
  readonly events?: EventStore
  readonly unitOfWork?: UnitOfWork
  /** False when a cached AgentSession belongs to a stale Team Coordinator epoch. */
  readonly isSessionReusable?: (session: AgentSession) => Promise<boolean> | boolean
  /** Role-epoch metadata stamped onto newly created Team collaboration sessions. */
  readonly teamSessionMetadata?: (input: { readonly topicId?: string; readonly teamGroupId?: string; readonly agentId: string }) =>
    Promise<Readonly<Record<string, string>> | undefined> | Readonly<Record<string, string>> | undefined
  /** Optional model-readiness probe used to fail fast before a task is queued. */
  readonly modelReadiness?: (agentId: string) => Promise<TaskSubmissionModelReadiness | undefined> | TaskSubmissionModelReadiness | undefined
  /**
   * Per-Agent queued-task capacity. Control events do not enter this queue.
   * 0 disables backpressure; defaults to 5.
   */
  readonly maxQueuedTasksPerAgent?: number
  readonly diagnostics?: { increment(name: string, by?: number): void }
  /** Optional dual-write resolver for additive workspaceId on Sessions and Tasks. */
  readonly workspaceIdForTopic?: (topic: Topic) => Promise<string | undefined> | string | undefined
  /** Optional hard-scope Workspace lookup used for default Agent validation. */
  readonly workspaces?: Pick<WorkspaceRepository, 'get'>
}

export interface TaskSubmissionModelReadiness {
  readonly ready: boolean
  readonly reason?: string
  readonly detail?: string
}

function modelNotReadyMessage(
  agent: AgentInstanceView,
  readiness: TaskSubmissionModelReadiness,
  requesterKind: 'owner' | 'user' | 'local',
): string {
  if (readiness.reason === 'configured_model_unavailable') {
    return requesterKind === 'user'
      ? `当前服务 Agent ${agent.displayName} 配置的模型不可用，请联系 owner 重新设置模型后再试。`
      : `Agent ${agent.displayName} (${agent.id}) 配置的模型当前不可用，请通过 /model select 或 Agents 页面重新选择模型。`
  }
  return requesterKind === 'user'
    ? `当前服务 Agent ${agent.displayName} 尚未配置可用模型，暂时无法处理消息。请联系 owner 在 SHE 中配置模型后再试。`
    : `Agent ${agent.displayName} (${agent.id}) 尚未配置可用模型，无法执行任务。请通过 /model select 或 Agents 页面设置模型，并确认 Model Access 中已有可用 Provider Route。`
}

export interface InternalTaskSubmissionOptions {
  /** Host-authenticated requester; never sourced from public HTTP input. */
  readonly createdByAgentId?: string
  readonly createdByAgentSessionId?: string
  /** Immutable TaskOrigin; supplied by host gateway routing, never public input. */
  readonly originConnectorId?: string
  readonly originPrincipalId?: string
  readonly originConversationKey?: string
  readonly originWorkspaceId?: string
  readonly originAgentSessionId?: string
  readonly teamGroupId?: string
  readonly rootTaskId?: string
  /** Explicit Workspace write intent supplied by trusted Team delegation paths. */
  readonly workspaceWriteIntent?: 'workspace-root' | 'personal-shared-folder'
  /** Optional Agent-visible shared-folder result path for delegated tasks. */
  readonly resultPath?: string
  readonly delegationDepth?: number
  /** Audit-only coordinator attribution supplied by trusted Team tool paths. */
  readonly coordinatorAgentId?: string
  /** Connector-level default mode from host routing; applies only to new sessions. */
  readonly connectorAgentPreset?: string
  /** Per-user task quota re-checked inside the submission transaction. */
  readonly userConcurrencyQuota?: {
    /** Hard Workspace scope for user tasks. */
    readonly workspaceId?: string
    /** Optional Agent filter so quota is charged per bound Agent. */
    readonly agentId?: string
    readonly maxConcurrentTasks: number
  }
  /** Used only to tailor model-readiness errors shown to gateway principal kinds. */
  readonly requesterKind?: 'owner' | 'user' | 'local'
  /** Host-only task id preallocated when resultPath needs the child task id. */
  readonly preallocatedTaskId?: string
}

export class TaskSubmissionService {
  constructor(private readonly deps: TaskSubmissionDeps) {}

  private async atomic<T>(fn: () => Promise<T>): Promise<T> {
    return this.deps.unitOfWork === undefined ? await fn() : await this.deps.unitOfWork.run(fn)
  }

  private async canReuseSession(session: AgentSession): Promise<boolean> {
    return this.deps.isSessionReusable === undefined ? true : await this.deps.isSessionReusable(session)
  }

  private async queuedCountForAgent(agentId: string): Promise<number> {
    if (this.deps.tasks.countQueuedByAgent !== undefined) {
      return await this.deps.tasks.countQueuedByAgent(agentId)
    }
    if (this.deps.tasks.listByAgent !== undefined) {
      return (await this.deps.tasks.listByAgent(agentId, { limit: 1_000 }))
        .filter(task => task.status === 'queued').length
    }
    return (await this.deps.tasks.listAll()).filter(task => task.agentId === agentId && task.status === 'queued').length
  }

  private async assertAgentQueueCapacity(agentId: string): Promise<void> {
    const configured = this.deps.maxQueuedTasksPerAgent ?? 5
    const maxQueued = Number.isInteger(configured) && configured >= 0 ? configured : 5
    if (maxQueued === 0) return
    const queued = await this.queuedCountForAgent(agentId)
    if (queued >= maxQueued) {
      throw new TopicManagementError(
        'conflict',
        `agent_queue_full: agent ${agentId} has ${String(queued)} queued tasks (limit ${String(maxQueued)}); retryAfterMs=1000`,
      )
    }
  }

  private deduplicatedResponse(
    existing: import('@she/core').Task,
    input: SubmitTaskRequest,
  ): SubmitTaskResponse {
    return {
      task: topicTaskView(existing),
      ...(existing.topicId === undefined ? {} : { topicId: existing.topicId }),
      ...(existing.agentSessionId === null ? {} : { agentSessionId: existing.agentSessionId }),
      sessionMode: existing.sessionMode ?? input.sessionMode ?? 'new',
      deduplicated: true,
      ...(existing.agentId === undefined ? {} : {
        routing: {
          requestedTarget: existing.targetGroupId === undefined
            ? { kind: 'agent', agentId: existing.agentId }
            : { kind: 'worker_group', groupId: existing.targetGroupId, selection: 'one' },
          selectedAgentId: existing.agentId,
          ...(existing.targetGroupId === undefined ? {} : { selectedGroupId: existing.targetGroupId }),
          ...(existing.workerGrantId === undefined ? {} : { workerGrantId: existing.workerGrantId }),
          selectionReason: 'deduplicated',
          selectedAt: existing.createdAt,
        } satisfies TaskRoutingView,
      }),
    }
  }

  private async assertUserConcurrencyQuota(quota: NonNullable<InternalTaskSubmissionOptions['userConcurrencyQuota']>): Promise<void> {
    const charged = (task: Task): boolean =>
      task.status === 'ready'
      || task.status === 'dispatching'
      || task.status === 'submitted'
      || task.status === 'running'
      || task.status === 'waiting_reply'
      || task.status === 'waiting_approval'
      || task.status === 'waiting_resource'
      || task.status === 'waiting_job'
    const quotaWorkspaceId = quota.workspaceId?.trim()
    // Charge the principal-scoped route's hard Workspace (optionally one
    // bound Agent) so quota cannot be bypassed by omitting a Topic label.
    // Without a Workspace scope, fail conservative by counting every charged
    // task for the bound Agent instead of under-counting.
    const scopedTasks = quotaWorkspaceId !== undefined
      ? (this.deps.tasks.listByWorkspace !== undefined
          ? await this.deps.tasks.listByWorkspace(quotaWorkspaceId)
          : (await this.deps.tasks.listAll()).filter(task => task.workspaceId === quotaWorkspaceId))
      : (await this.deps.tasks.listAll())
        .filter(task => quota.agentId === undefined || task.agentId === quota.agentId)
    const active = scopedTasks
      .filter(task => quota.agentId === undefined || task.agentId === quota.agentId)
      .filter(charged)
      .length
    if (active >= quota.maxConcurrentTasks) {
      throw new TopicManagementError(
        'conflict',
        `当前用户并发任务已达上限 ${String(quota.maxConcurrentTasks)}；请等待已有任务完成。`,
      )
    }
  }

  async submit(
    input: SubmitTaskRequest,
    internal: InternalTaskSubmissionOptions = {},
  ): Promise<SubmitTaskResponse> {
    const request = input.request.trim()
    if (request === '') throw new TopicManagementError('invalid_request', 'request must not be empty')
    const idempotencyKey = input.idempotencyKey?.trim() || undefined
    if (idempotencyKey !== undefined) {
      const existing = await this.deps.tasks.findByIdempotencyKey(idempotencyKey)
      if (existing !== undefined) return this.deduplicatedResponse(existing, input)
    }
    const explicitTopicId = input.topicId?.trim() || undefined
    const explicitWorkspaceId = input.workspaceId?.trim() || undefined
    const explicitParentTaskId = input.parentTaskId?.trim() || undefined
    if (explicitTopicId === undefined && explicitWorkspaceId === undefined
      && internal.teamGroupId === undefined && explicitParentTaskId === undefined) {
      throw new TopicManagementError('invalid_request', 'workspaceId, topicId, teamGroupId or parentTaskId is required')
    }
    const explicitWorkspace = explicitWorkspaceId !== undefined && this.deps.workspaces !== undefined
      ? await this.deps.workspaces.get(explicitWorkspaceId)
      : undefined
    if (explicitWorkspaceId !== undefined && this.deps.workspaces !== undefined && explicitWorkspace === undefined) {
      throw new TopicManagementError('not_found', `workspace not found: ${explicitWorkspaceId}`)
    }
    // A Topic label never creates or resolves itself from a conversation key.
    const initialTopic: Topic | undefined = explicitTopicId === undefined
      ? undefined
      : await this.deps.topics.get(explicitTopicId)
    if (explicitTopicId !== undefined && initialTopic === undefined) {
      throw new TopicManagementError('not_found', `topic not found: ${explicitTopicId}`)
    }
    if (initialTopic !== undefined) {
      // Topic is only a label. Paused/archived Topics remain valid task labels
      // and must not block direct interactive submissions or dispatch.
      this.deps.diagnostics?.increment('legacy_topic_reads')
    }
    if (input.target !== undefined && input.agentId !== undefined) {
      throw new TopicManagementError('invalid_request', 'agentId and target are mutually exclusive')
    }

    // Resolve runtime/route facts before opening the write transaction.
    // broker inspect + sidecar health are network calls and must never hold
    // SQLite's write lock.
    let preflightRouting: Awaited<ReturnType<WorkerGroupRouter['route']>> | undefined
    let requestedAgentId: string
    if (input.target?.kind === 'worker_group') {
      if (this.deps.workerGroupRouter === undefined) {
        throw new TopicManagementError('conflict', 'worker group routing is not configured')
      }
      preflightRouting = await this.deps.workerGroupRouter.route({
        groupId: input.target.groupId,
        ...(input.requiredCapabilities === undefined ? {} : { requiredCapabilities: input.requiredCapabilities }),
        ...(input.target.grantId === undefined ? {} : { grantId: input.target.grantId }),
        ...(input.target.publicWorkerOptIn === undefined ? {} : { publicWorkerOptIn: input.target.publicWorkerOptIn }),
      })
      requestedAgentId = preflightRouting.agent.id
    } else if (input.target?.kind === 'agent') {
      requestedAgentId = input.target.agentId.trim()
      if (requestedAgentId === '') throw new TopicManagementError('invalid_request', 'target.agentId must not be empty')
    } else if (input.target !== undefined) {
      throw new TopicManagementError('invalid_request', 'invalid task worker target')
    } else {
      const workspaceDefaultAgentId = explicitWorkspace?.defaultAgentId
      requestedAgentId = input.agentId?.trim() || initialTopic?.defaultAgentId || workspaceDefaultAgentId || ''
      if (requestedAgentId === '') {
        throw new TopicManagementError('invalid_request', 'agentId is required when the topic or workspace has no defaultAgentId')
      }
    }
    const preflightAgent = preflightRouting?.agent ?? await this.deps.getAgent(requestedAgentId)
    if (preflightAgent === undefined) throw new TopicManagementError('not_found', `agent not found: ${requestedAgentId}`)
    if (!preflightAgent.enabled) {
      throw new TopicManagementError('conflict', `agent is not available: ${preflightAgent.displayName}${preflightAgent.detail === undefined ? '' : ` (${preflightAgent.detail})`}`)
    }
    if (!preflightAgent.capabilities.includes('agent.prompt')) {
      throw new TopicManagementError('conflict', `agent ${preflightAgent.id} does not declare the agent.prompt capability`)
    }
    if (this.deps.modelReadiness !== undefined) {
      const readiness = await this.deps.modelReadiness(preflightAgent.id)
      if (readiness !== undefined && !readiness.ready) {
        throw new TopicManagementError(
          'conflict',
          modelNotReadyMessage(preflightAgent, readiness, internal.requesterKind ?? 'local'),
        )
      }
    }
    const agent = preflightAgent
    const requestedAgentPresetRaw = input.agentPreset?.trim() ?? ''
    const requestedAgentPreset = normalizeDshAgentPreset(requestedAgentPresetRaw)
    if (requestedAgentPresetRaw !== '' && requestedAgentPreset === undefined) {
      throw new TopicManagementError('invalid_request', 'agentPreset must be standard or minimal')
    }
    const connectorPresetRaw = internal.connectorAgentPreset?.trim() ?? ''
    const connectorPreset = normalizeDshAgentPreset(connectorPresetRaw)
    if (connectorPresetRaw !== '' && connectorPreset === undefined) {
      throw new TopicManagementError('invalid_request', 'connector agentPreset must be standard or minimal')
    }
    if ((requestedAgentPreset !== undefined || connectorPreset !== undefined) && !isDshAcpAgent(agent)) {
      throw new TopicManagementError('invalid_request', 'agentPreset is only supported for long-lived dsh ACP agents')
    }
    const agentDefaultPreset = isDshAcpAgent(agent) ? normalizeDshAgentPreset(agent.agentPreset) : undefined

    return await this.atomic(async () => {
      // Re-check idempotency inside the transaction to close the race between
      // the preflight read and concurrent submissions.
      if (idempotencyKey !== undefined) {
        const existing = await this.deps.tasks.findByIdempotencyKey(idempotencyKey)
        if (existing !== undefined) return this.deduplicatedResponse(existing, input)
      }
      let topic: Topic | undefined = initialTopic
      let targetGroupId: string | undefined = preflightRouting?.routing.selectedGroupId
      let routing: TaskRoutingView | undefined = preflightRouting?.routing
      let priorityHint: Task['priority'] | undefined = preflightRouting?.priorityHint
      if (input.target?.kind === 'agent') {
        routing = {
          requestedTarget: input.target,
          selectedAgentId: agent.id,
          selectionReason: 'explicit-agent',
          selectedAt: this.deps.now(),
        }
      }
      const requestedSessionMode = input.sessionMode ?? (input.agentSessionId === undefined ? 'new' : 'reuse')
      if (routing?.workerGrantId !== undefined && input.agentSessionId !== undefined) {
        throw new TopicManagementError('conflict', 'public worker pool tasks must use a fresh session and cannot resume an existing agent session')
      }
      let sessionMode = routing?.workerGrantId === undefined ? requestedSessionMode : 'new'

      if (input.target?.kind === 'worker_group' && this.deps.workerGroupRouter !== undefined) {
        await this.deps.workerGroupRouter.assertCapacity({
          groupId: input.target.groupId,
          ...(routing?.workerGrantId === undefined ? {} : { grantId: routing.workerGrantId }),
        })
      }
      await this.assertAgentQueueCapacity(agent.id)

    const requestedParentTaskId = input.parentTaskId?.trim() || undefined
    let createdByAgentId = internal.createdByAgentId?.trim() || undefined
    let createdByAgentSessionId = internal.createdByAgentSessionId?.trim() || undefined
    let parentTask: Task | undefined
    if (requestedParentTaskId !== undefined) {
      parentTask = await this.deps.tasks.get(requestedParentTaskId)
      if (parentTask === undefined) throw new TopicManagementError('not_found', `parent task not found: ${requestedParentTaskId}`)
      if (createdByAgentId === undefined) createdByAgentId = parentTask.agentId
      if (createdByAgentSessionId === undefined) createdByAgentSessionId = parentTask.agentSessionId ?? undefined
      if (createdByAgentId === undefined || createdByAgentId === '') {
        throw new TopicManagementError('conflict', `parent task ${requestedParentTaskId} has no associated agent`)
      }
    }
    const originMessageId = this.deps.communications !== undefined && this.deps.ids !== undefined
      ? this.deps.ids.next('communication')
      : undefined

    const resolvedWorkspaceId = explicitWorkspaceId
      ?? parentTask?.workspaceId
      ?? (topic === undefined ? undefined : await this.deps.workspaceIdForTopic?.(topic))
    if (parentTask !== undefined) {
      if (resolvedWorkspaceId !== undefined && parentTask.workspaceId !== undefined
        && parentTask.workspaceId !== resolvedWorkspaceId) {
        throw new TopicManagementError('conflict', 'parent task belongs to another workspace')
      }
      // Legacy fallback only when both sides have no hard Workspace scope and
      // both still carry Topic labels.
      if (resolvedWorkspaceId === undefined && parentTask.workspaceId === undefined
        && parentTask.topicId !== undefined && topic !== undefined
        && parentTask.topicId !== topic.id) {
        throw new TopicManagementError('conflict', 'parent task belongs to another topic')
      }
    }
    if (resolvedWorkspaceId === undefined && topic === undefined
      && internal.teamGroupId === undefined && parentTask === undefined) {
      throw new TopicManagementError('invalid_request', 'workspaceId, topicId, teamGroupId or parentTaskId is required')
    }
    // Re-check durable quotas inside the write transaction after resolving the
    // authoritative Workspace/Topic/Task scope. This closes the race with a
    // concurrent submission and prevents omitting a label from bypassing quota.
    if (internal.userConcurrencyQuota !== undefined) {
      await this.assertUserConcurrencyQuota({
        ...internal.userConcurrencyQuota,
        ...(resolvedWorkspaceId === undefined ? {} : { workspaceId: resolvedWorkspaceId }),
      })
    }

    let session = input.agentSessionId?.trim()
      ? await this.deps.sessions.get(input.agentSessionId.trim())
      : undefined
    if (input.agentSessionId !== undefined && session === undefined) {
      throw new TopicManagementError('not_found', `agent session not found: ${input.agentSessionId}`)
    }
    if (session !== undefined) {
      if (session.agentId !== agent.id) {
        throw new TopicManagementError('conflict', `agent session ${session.id} belongs to ${session.agentId}, not ${agent.id}`)
      }
      const sameWorkspace = session.workspaceId !== undefined
        && resolvedWorkspaceId !== undefined
        && session.workspaceId === resolvedWorkspaceId
      // Legacy sessions may still carry only a Topic label. A matching label
      // is accepted for one-time Workspace migration below; a different known
      // hard scope is rejected.
      const legacySameTopic = session.workspaceId === undefined
        && session.topicId !== undefined && topic !== undefined && session.topicId === topic.id
      const sessionUnscoped = session.workspaceId === undefined && session.topicId === undefined
      if (!sameWorkspace && !legacySameTopic && !sessionUnscoped) {
        throw new TopicManagementError('conflict', `agent session ${session.id} belongs to another workspace or topic`)
      }
      if (session.workspaceId !== undefined && resolvedWorkspaceId !== undefined
        && session.workspaceId !== resolvedWorkspaceId) {
        throw new TopicManagementError('conflict', `agent session ${session.id} belongs to another workspace`)
      }
      if (sessionMode === 'new') {
        throw new TopicManagementError('invalid_request', 'sessionMode=new cannot be combined with agentSessionId')
      }
      if (session.workspaceId === undefined && resolvedWorkspaceId !== undefined) {
        session = { ...session, workspaceId: resolvedWorkspaceId }
        await this.deps.sessions.save(session)
      }
      // A Coordinator switch invalidates old collaboration sessions. Rotate
      // lazily instead of resuming stale role/Coordinator context.
      if (!(await this.canReuseSession(session))) {
        session = undefined
        sessionMode = 'new'
      }
    } else if (sessionMode === 'reuse' || sessionMode === 'resume') {
      // New Agent+Workspace key first, then legacy Topic+Agent fallback.
      const preferredByWorkspace = resolvedWorkspaceId === undefined
        ? undefined
        : await this.deps.sessionPreferences?.get(agent.id, resolvedWorkspaceId)
      const preferredByTopic = topic === undefined
        ? undefined
        : await this.deps.preferences?.get(topic.id, agent.id)
      const preferredIds = [preferredByWorkspace?.sessionId, preferredByTopic?.sessionId]
        .filter((id): id is string => id !== undefined && id !== '')
      for (const preferredId of preferredIds) {
        const candidate = await this.deps.sessions.get(preferredId)
        if (candidate === undefined || candidate.agentId !== agent.id) continue
        const sameScope = resolvedWorkspaceId !== undefined && candidate.workspaceId !== undefined
          ? candidate.workspaceId === resolvedWorkspaceId
          : topic !== undefined && candidate.topicId === topic.id
        if (
          sameScope
          && (sessionMode === 'resume' || candidate.state !== 'closed')
          && await this.canReuseSession(candidate)
        ) {
          session = candidate
          break
        }
      }
      if (session === undefined) {
        const workspaceCandidates = resolvedWorkspaceId !== undefined && this.deps.sessions.listByWorkspace !== undefined
          ? await this.deps.sessions.listByWorkspace(resolvedWorkspaceId)
          : []
        const topicCandidates = topic === undefined ? [] : await this.deps.sessions.listByTopic(topic.id)
        const byId = new Map<string, AgentSession>()
        for (const candidate of [...workspaceCandidates, ...topicCandidates]) byId.set(candidate.id, candidate)
        const candidates = [...byId.values()]
          .filter(item => item.agentId === agent!.id)
          .filter(item => resolvedWorkspaceId !== undefined && item.workspaceId !== undefined
            ? item.workspaceId === resolvedWorkspaceId
            : topic !== undefined && item.topicId === topic.id)
          .filter(item => sessionMode === 'resume' ? true : item.state !== 'closed')
          .sort((left, right) => right.updatedAt - left.updatedAt)
        for (const candidate of candidates) {
          if (await this.canReuseSession(candidate)) {
            session = candidate
            break
          }
        }
      }
    }
    if (session === undefined) {
      // Session-level explicit preset > Connector default > Agent default >
      // runtime default. Reused sessions keep their captured metadata preset.
      const sessionPreset = resolveNewSessionAgentPreset({
        ...(requestedAgentPreset === undefined ? {} : { explicit: requestedAgentPreset }),
        ...(connectorPreset === undefined ? {} : { connector: connectorPreset }),
        ...(agentDefaultPreset === undefined ? {} : { agent: agentDefaultPreset }),
      })
      const teamMetadata = await this.deps.teamSessionMetadata?.({
        ...(topic === undefined ? {} : { topicId: topic.id }),
        ...(internal.teamGroupId === undefined ? {} : { teamGroupId: internal.teamGroupId }),
        agentId: agent.id,
      })
      session = await this.deps.topicManagement.createSession(topic?.id, {
        agentId: agent.id,
        ...(resolvedWorkspaceId === undefined ? {} : { workspaceId: resolvedWorkspaceId }),
        adapterId: agent.adapterId,
        ...(agent.sandboxName === undefined ? {} : { sandboxName: agent.sandboxName }),
        workspaceKey: agent.workspaceKey ?? resolvedWorkspaceId ?? 'default',
        state: 'idle',
        ...(sessionPreset === undefined ? {} : { agentPreset: sessionPreset }),
        ...(teamMetadata === undefined || Object.keys(teamMetadata).length === 0 ? {} : { metadata: teamMetadata }),
      })
    }
    if (session.workspaceId === undefined && resolvedWorkspaceId !== undefined) {
      // Reused legacy sessions are normalized to the resolved hard Workspace
      // before preference/task writes, matching the explicit-session path.
      session = { ...session, workspaceId: resolvedWorkspaceId }
      await this.deps.sessions.save(session)
    }
    if (resolvedWorkspaceId !== undefined) {
      await this.deps.sessionPreferences?.save({
        agentId: agent.id,
        workspaceId: resolvedWorkspaceId,
        sessionId: session.id,
        updatedAt: this.deps.now(),
      })
    }
    // Keep writing the legacy Topic key during the migration window only when
    // the Task actually carries a Topic label and the Session is still bound to
    // that Topic. Topic is a soft label after Phase 4, so a Workspace-scoped
    // Session can be reused after `/tag` relabels the route; writing a
    // mismatched legacy key would violate the Topic/Agent/Session trigger.
    if (topic !== undefined && session.topicId === topic.id) {
      await this.deps.preferences?.save({
        topicId: topic.id,
        agentId: agent.id,
        sessionId: session.id,
        updatedAt: this.deps.now(),
      })
    }

    const resolvedWorkspaceWriteIntent = input.workspaceWriteIntent ?? internal.workspaceWriteIntent
    const submitted = await this.deps.commands.submit({
      ...(internal.preallocatedTaskId === undefined || internal.preallocatedTaskId.trim() === ''
        ? {}
        : { taskId: internal.preallocatedTaskId.trim() }),
      ...(topic === undefined ? {} : { topicId: topic.id }),
      ...(resolvedWorkspaceId === undefined ? {} : { workspaceId: resolvedWorkspaceId }),
      ...(resolvedWorkspaceWriteIntent === undefined ? {} : { workspaceWriteIntent: resolvedWorkspaceWriteIntent }),
      request,
      agentId: agent.id,
      ...(input.attachments === undefined || input.attachments.length === 0 ? {} : { attachments: input.attachments }),
      ...(targetGroupId === undefined ? {} : { targetGroupId }),
      ...(routing?.workerGrantId === undefined ? {} : { workerGrantId: routing.workerGrantId }),
      agentSessionId: session.id,
      sessionMode,
      ...(agent.sandboxName === undefined ? {} : { sandboxName: agent.sandboxName }),
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(internal.resultPath === undefined ? {} : { resultPath: internal.resultPath }),
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      ...(input.scheduleId === undefined ? {} : { scheduleId: input.scheduleId }),
      ...(input.workTaskId === undefined ? {} : { workTaskId: input.workTaskId }),
      ...(input.priority === undefined
        ? (priorityHint === undefined ? {} : { priority: priorityHint })
        : { priority: input.priority }),
      ...(input.risk === undefined ? {} : { risk: input.risk }),
      ...(requestedParentTaskId === undefined ? {} : { parentTaskId: requestedParentTaskId }),
      ...(internal.teamGroupId === undefined ? {} : { teamGroupId: internal.teamGroupId }),
      ...(internal.rootTaskId === undefined ? {} : { rootTaskId: internal.rootTaskId }),
      ...(internal.delegationDepth === undefined ? {} : { delegationDepth: internal.delegationDepth }),
      ...(internal.coordinatorAgentId === undefined ? {} : { coordinatorAgentId: internal.coordinatorAgentId }),
      ...(originMessageId === undefined ? {} : { originMessageId }),
      ...(createdByAgentId === undefined ? {} : { createdByAgentId }),
      ...(createdByAgentSessionId === undefined ? {} : { createdByAgentSessionId }),
      ...(internal.originConnectorId === undefined || internal.originConnectorId.trim() === ''
        ? {}
        : { originConnectorId: internal.originConnectorId.trim() }),
      ...(internal.originPrincipalId === undefined || internal.originPrincipalId.trim() === ''
        ? {}
        : { originPrincipalId: internal.originPrincipalId.trim() }),
      ...(internal.originConversationKey === undefined || internal.originConversationKey.trim() === ''
        ? {}
        : { originConversationKey: internal.originConversationKey.trim() }),
      ...(internal.originWorkspaceId === undefined || internal.originWorkspaceId.trim() === ''
        ? {}
        : { originWorkspaceId: internal.originWorkspaceId.trim() }),
      ...(internal.originAgentSessionId === undefined || internal.originAgentSessionId.trim() === ''
        ? {}
        : { originAgentSessionId: internal.originAgentSessionId.trim() }),
    })

    if (this.deps.communications !== undefined && this.deps.ids !== undefined && originMessageId !== undefined) {
      const communications = this.deps.communications
      const ids = this.deps.ids
      const now = this.deps.now()
      const assignment: CommunicationMessage = {
        id: originMessageId,
        schema: 1,
        kind: 'task.assignment',
        deliveryClass: 'task',
        sender: createdByAgentId === undefined
          ? { role: 'user' }
          : { role: 'secretary', agentId: createdByAgentId },
        recipient: {
          agentId: agent.id,
          role: createdByAgentId === undefined && targetGroupId === undefined ? 'secretary' : 'worker',
        },
        correlation: {
          ...(submitted.task.topicId === undefined ? {} : { topicId: submitted.task.topicId }),
          taskId: submitted.task.id,
          threadId: `task:${submitted.task.id}`,
        },
        idempotencyKey: `task-assignment:${submitted.task.id}`,
        priority: 'normal',
        payload: { type: 'text', text: request },
        ...(input.attachments === undefined || input.attachments.length === 0 ? {} : { attachmentRefs: input.attachments }),
        createdAt: now,
        state: 'queued',
        attempt: 0,
      }
      await communications.save(assignment)
      await this.deps.events?.append([{
        eventId: ids.next('event'),
        aggregateType: 'communication',
        aggregateId: assignment.id,
        type: 'communication.enqueued',
        occurredAt: now,
        payload: {
          communicationId: assignment.id,
          kind: assignment.kind,
          deliveryClass: assignment.deliveryClass,
          recipientAgentId: agent.id,
          ...(createdByAgentId === undefined ? {} : { senderAgentId: createdByAgentId }),
          taskId: submitted.task.id,
          ...(submitted.task.topicId === undefined ? {} : { topicId: submitted.task.topicId }),
        },
      }])
    }

    if (routing !== undefined && this.deps.events !== undefined && this.deps.ids !== undefined) {
      if (routing.selectedAgentId !== agent.id) {
        routing = { ...routing, selectedAgentId: agent.id }
      }
      await this.deps.events.append([{
        eventId: this.deps.ids.next('event'),
        aggregateType: 'task',
        aggregateId: submitted.task.id,
        type: 'task.worker_selected',
        occurredAt: this.deps.now(),
        payload: {
          taskId: submitted.task.id,
          ...(submitted.task.topicId === undefined ? {} : { topicId: submitted.task.topicId }),
          ...(submitted.task.workspaceId === undefined ? {} : { workspaceId: submitted.task.workspaceId }),
          ...(submitted.task.teamGroupId === undefined ? {} : { teamGroupId: submitted.task.teamGroupId }),
          requestedTarget: routing.requestedTarget,
          selectedAgentId: routing.selectedAgentId,
          ...(routing.selectedGroupId === undefined ? {} : { selectedGroupId: routing.selectedGroupId }),
          ...(routing.workerGrantId === undefined ? {} : { workerGrantId: routing.workerGrantId }),
          selectionReason: routing.selectionReason,
          ...(input.requiredCapabilities === undefined ? {} : { requiredCapabilities: input.requiredCapabilities }),
          selectedAt: routing.selectedAt,
        },
      }])
    }

    return {
      task: topicTaskView(submitted.task),
      ...(submitted.task.topicId === undefined ? {} : { topicId: submitted.task.topicId }),
      agentSessionId: submitted.task.agentSessionId ?? session.id,
      sessionMode,
      deduplicated: submitted.deduplicated,
      ...(routing === undefined ? {} : { routing }),
    }
  
    })}
}
