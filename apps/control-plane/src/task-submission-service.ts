/** Submit tasks to explicit agent/sandbox targets and bind them to durable sessions. */

import type { AgentSession, AgentSessionRepository, CommunicationMessage, CommunicationRepository, EventStore, IdGenerator, TaskRepository, Topic, TopicAgentSessionPreferenceRepository, TopicRepository, UnitOfWork } from '@she/core'
import { TaskService, TopicManagementError, type TopicManagementService } from '@she/control'
import type { AgentInstanceView, SubmitTaskRequest, SubmitTaskResponse, TaskRoutingView } from '@she/protocol'
import { HOST_OPENCODE_AGENT_ID } from './agent-runtime-manager.js'
import { isDshAcpAgent, normalizeDshAgentPreset, resolveNewSessionAgentPreset } from './agent-preset.js'
import type { WorkerGroupRouter } from './worker-group-router.js'
import { topicTaskView } from './topic-query-service.js'

export interface TaskSubmissionDeps {
  readonly commands: TaskService
  readonly topics: TopicRepository
  readonly tasks: TaskRepository
  readonly sessions: AgentSessionRepository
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
  readonly teamSessionMetadata?: (input: { readonly topicId: string; readonly agentId: string }) =>
    Promise<Readonly<Record<string, string>> | undefined> | Readonly<Record<string, string>> | undefined
}

function commentExcerpt(value: string): string {
  const text = value.replace(/\s+/g, ' ').trim()
  return Array.from(text).slice(0, 32).join('') || 'PWA Chat'
}

export interface InternalTaskSubmissionOptions {
  /** Host-authenticated requester; never sourced from public HTTP input. */
  readonly createdByAgentId?: string
  readonly createdByAgentSessionId?: string
  readonly teamGroupId?: string
  readonly delegationDepth?: number
  /** Audit-only coordinator attribution supplied by trusted Team tool paths. */
  readonly coordinatorAgentId?: string
  /** Connector-level default mode from host routing; applies only to new sessions. */
  readonly connectorAgentPreset?: string
}

export class TaskSubmissionService {
  constructor(private readonly deps: TaskSubmissionDeps) {}

  private async atomic<T>(fn: () => Promise<T>): Promise<T> {
    return this.deps.unitOfWork === undefined ? await fn() : await this.deps.unitOfWork.run(fn)
  }

  private async canReuseSession(session: AgentSession): Promise<boolean> {
    return this.deps.isSessionReusable === undefined ? true : await this.deps.isSessionReusable(session)
  }

  async submit(
    input: SubmitTaskRequest,
    internal: InternalTaskSubmissionOptions = {},
  ): Promise<SubmitTaskResponse> {
    return await this.atomic(async () => {
    const request = input.request.trim()
    if (request === '') throw new TopicManagementError('invalid_request', 'request must not be empty')
    const idempotencyKey = input.idempotencyKey?.trim() || undefined
    if (idempotencyKey !== undefined) {
      const existing = await this.deps.tasks.findByIdempotencyKey(idempotencyKey)
      if (existing !== undefined) {
        return {
          task: topicTaskView(existing),
          topicId: existing.topicId,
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
    }
    const explicitTopicId = input.topicId?.trim() || undefined
    const conversationKey = input.conversationKey?.trim() || undefined
    if (explicitTopicId === undefined && conversationKey === undefined) {
      throw new TopicManagementError('invalid_request', 'topicId or conversationKey is required')
    }

    let topic: Topic | undefined = explicitTopicId === undefined
      ? (conversationKey === undefined ? undefined : await this.deps.topics.findActiveByConversation(conversationKey))
      : await this.deps.topics.get(explicitTopicId)
    if (explicitTopicId !== undefined && topic === undefined) {
      throw new TopicManagementError('not_found', `topic not found: ${explicitTopicId}`)
    }
    if (topic !== undefined && topic.status !== 'active') {
      throw new TopicManagementError('conflict', `topic ${topic.id} is ${topic.status}; only active topics accept new tasks`)
    }

    if (input.target !== undefined && input.agentId !== undefined) {
      throw new TopicManagementError('invalid_request', 'agentId and target are mutually exclusive')
    }
    let targetGroupId: string | undefined
    let routing: TaskRoutingView | undefined
    let requestedAgentId: string
    if (input.target?.kind === 'worker_group') {
      if (this.deps.workerGroupRouter === undefined) {
        throw new TopicManagementError('conflict', 'worker group routing is not configured')
      }
      const routed = await this.deps.workerGroupRouter.route({
        groupId: input.target.groupId,
        ...(input.requiredCapabilities === undefined ? {} : { requiredCapabilities: input.requiredCapabilities }),
        ...(input.target.grantId === undefined ? {} : { grantId: input.target.grantId }),
        ...(input.target.publicWorkerOptIn === undefined ? {} : { publicWorkerOptIn: input.target.publicWorkerOptIn }),
      })
      requestedAgentId = routed.agent.id
      targetGroupId = routed.routing.selectedGroupId
      routing = routed.routing
    } else if (input.target?.kind === 'agent') {
      requestedAgentId = input.target.agentId.trim()
      if (requestedAgentId === '') throw new TopicManagementError('invalid_request', 'target.agentId must not be empty')
      routing = {
        requestedTarget: input.target,
        selectedAgentId: requestedAgentId,
        selectionReason: 'explicit-agent',
        selectedAt: this.deps.now(),
      }
    } else {
      if (input.target !== undefined) throw new TopicManagementError('invalid_request', 'invalid task worker target')
      requestedAgentId = input.agentId?.trim() || topic?.defaultAgentId || HOST_OPENCODE_AGENT_ID
    }
    let agent = await this.deps.getAgent(requestedAgentId)
    if (agent === undefined && input.agentId === undefined && input.target === undefined) agent = await this.deps.getAgent(HOST_OPENCODE_AGENT_ID)
    if (agent === undefined) throw new TopicManagementError('not_found', `agent not found: ${requestedAgentId}`)
    if (!agent.enabled) {
      throw new TopicManagementError('conflict', `agent is not available: ${agent.displayName}${agent.detail === undefined ? '' : ` (${agent.detail})`}`)
    }
    if (!agent.capabilities.includes('agent.prompt')) {
      throw new TopicManagementError('conflict', `agent ${agent.id} does not declare the agent.prompt capability`)
    }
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

    const requestedParentTaskId = input.parentTaskId?.trim() || undefined
    let createdByAgentId = internal.createdByAgentId?.trim() || undefined
    let createdByAgentSessionId = internal.createdByAgentSessionId?.trim() || undefined
    if (requestedParentTaskId !== undefined) {
      const parentTask = await this.deps.tasks.get(requestedParentTaskId)
      if (parentTask === undefined) throw new TopicManagementError('not_found', `parent task not found: ${requestedParentTaskId}`)
      if (topic !== undefined && parentTask.topicId !== topic.id) {
        throw new TopicManagementError('conflict', 'parent task belongs to another topic')
      }
      if (createdByAgentId === undefined) createdByAgentId = parentTask.agentId
      if (createdByAgentSessionId === undefined) createdByAgentSessionId = parentTask.agentSessionId ?? undefined
      if (createdByAgentId === undefined || createdByAgentId === '') {
        throw new TopicManagementError('conflict', `parent task ${requestedParentTaskId} has no associated agent`)
      }
    }
    const originMessageId = this.deps.communications !== undefined && this.deps.ids !== undefined
      ? this.deps.ids.next('communication')
      : undefined

    if (topic === undefined) {
      if (conversationKey === undefined) throw new TopicManagementError('invalid_request', 'conversationKey is required for a new topic')
      topic = await this.deps.topicManagement.createTopic({
        title: input.title?.trim() || commentExcerpt(request),
        workspaceKey: input.workspaceKey?.trim() || 'pwa',
        conversationKey,
        defaultAgentId: agent.id,
      })
    }

    const requestedSessionMode = input.sessionMode ?? (input.agentSessionId === undefined ? 'new' : 'reuse')
    if (routing?.workerGrantId !== undefined && input.agentSessionId !== undefined) {
      throw new TopicManagementError('conflict', 'public worker pool tasks must use a fresh session and cannot resume an existing agent session')
    }
    let sessionMode = routing?.workerGrantId === undefined ? requestedSessionMode : 'new'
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
      if (session.topicId !== topic.id) {
        throw new TopicManagementError('conflict', `agent session ${session.id} belongs to another topic`)
      }
      if (sessionMode === 'new') {
        throw new TopicManagementError('invalid_request', 'sessionMode=new cannot be combined with agentSessionId')
      }
      // A Coordinator switch invalidates old collaboration sessions. Rotate
      // lazily instead of resuming stale role/Coordinator context.
      if (!(await this.canReuseSession(session))) {
        session = undefined
        sessionMode = 'new'
      }
    } else if (sessionMode === 'reuse' || sessionMode === 'resume') {
      const preferred = await this.deps.preferences?.get(topic.id, agent.id)
      if (preferred !== undefined) {
        const candidate = await this.deps.sessions.get(preferred.sessionId)
        if (
          candidate !== undefined
          && candidate.topicId === topic.id
          && candidate.agentId === agent.id
          && (sessionMode === 'resume' || candidate.state !== 'closed')
          && await this.canReuseSession(candidate)
        ) {
          session = candidate
        }
      }
      if (session === undefined) {
        const candidates = (await this.deps.sessions.listByTopic(topic.id))
          .filter(item => item.agentId === agent!.id)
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
      const teamMetadata = await this.deps.teamSessionMetadata?.({ topicId: topic.id, agentId: agent.id })
      session = await this.deps.topicManagement.createSession(topic.id, {
        agentId: agent.id,
        adapterId: agent.adapterId,
        ...(agent.sandboxName === undefined ? {} : { sandboxName: agent.sandboxName }),
        workspaceKey: agent.workspaceKey ?? topic.workspaceKey,
        state: 'starting',
        ...(sessionPreset === undefined ? {} : { agentPreset: sessionPreset }),
        ...(teamMetadata === undefined || Object.keys(teamMetadata).length === 0 ? {} : { metadata: teamMetadata }),
      })
    }
    await this.deps.preferences?.save({
      topicId: topic.id,
      agentId: agent.id,
      sessionId: session.id,
      updatedAt: this.deps.now(),
    })

    const submitted = await this.deps.commands.submit({
      topicId: topic.id,
      request,
      agentId: agent.id,
      ...(targetGroupId === undefined ? {} : { targetGroupId }),
      ...(routing?.workerGrantId === undefined ? {} : { workerGrantId: routing.workerGrantId }),
      agentSessionId: session.id,
      sessionMode,
      ...(agent.sandboxName === undefined ? {} : { sandboxName: agent.sandboxName }),
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      ...(input.scheduleId === undefined ? {} : { scheduleId: input.scheduleId }),
      ...(requestedParentTaskId === undefined ? {} : { parentTaskId: requestedParentTaskId }),
      ...(internal.teamGroupId === undefined ? {} : { teamGroupId: internal.teamGroupId }),
      ...(internal.delegationDepth === undefined ? {} : { delegationDepth: internal.delegationDepth }),
      ...(internal.coordinatorAgentId === undefined ? {} : { coordinatorAgentId: internal.coordinatorAgentId }),
      ...(originMessageId === undefined ? {} : { originMessageId }),
      ...(createdByAgentId === undefined ? {} : { createdByAgentId }),
      ...(createdByAgentSessionId === undefined ? {} : { createdByAgentSessionId }),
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
          topicId: submitted.task.topicId,
          taskId: submitted.task.id,
          threadId: `task:${submitted.task.id}`,
        },
        idempotencyKey: `task-assignment:${submitted.task.id}`,
        priority: 'normal',
        payload: { type: 'text', text: request },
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
          topicId: submitted.task.topicId,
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
          topicId: submitted.task.topicId,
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
      topicId: submitted.task.topicId,
      agentSessionId: submitted.task.agentSessionId ?? session.id,
      sessionMode,
      deduplicated: submitted.deduplicated,
      ...(routing === undefined ? {} : { routing }),
    }
  
    })}
}
