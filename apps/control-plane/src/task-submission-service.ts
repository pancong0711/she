/** Submit tasks to explicit agent/sandbox targets and bind them to durable sessions. */

import type { AgentSessionRepository, CommunicationMessage, CommunicationRepository, EventStore, IdGenerator, TaskRepository, Topic, TopicAgentSessionPreferenceRepository, TopicRepository, UnitOfWork } from '@she/core'
import { TaskService, TopicManagementError, type TopicManagementService } from '@she/control'
import type { AgentInstanceView, SubmitTaskRequest, SubmitTaskResponse } from '@she/protocol'
import { HOST_OPENCODE_AGENT_ID } from './agent-runtime-manager.js'
import { topicTaskView } from './topic-query-service.js'

export interface TaskSubmissionDeps {
  readonly commands: TaskService
  readonly topics: TopicRepository
  readonly tasks: TaskRepository
  readonly sessions: AgentSessionRepository
  readonly preferences?: TopicAgentSessionPreferenceRepository
  readonly topicManagement: TopicManagementService
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined>
  readonly now: () => number
  readonly communications?: CommunicationRepository
  readonly ids?: IdGenerator
  readonly events?: EventStore
  readonly unitOfWork?: UnitOfWork
}

function commentExcerpt(value: string): string {
  const text = value.replace(/\s+/g, ' ').trim()
  return Array.from(text).slice(0, 32).join('') || 'PWA Chat'
}

export class TaskSubmissionService {
  constructor(private readonly deps: TaskSubmissionDeps) {}

  private async atomic<T>(fn: () => Promise<T>): Promise<T> {
    return this.deps.unitOfWork === undefined ? await fn() : await this.deps.unitOfWork.run(fn)
  }

  async submit(input: SubmitTaskRequest): Promise<SubmitTaskResponse> {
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

    const requestedAgentId = input.agentId?.trim() || topic?.defaultAgentId || HOST_OPENCODE_AGENT_ID
    let agent = await this.deps.getAgent(requestedAgentId)
    if (agent === undefined && input.agentId === undefined) agent = await this.deps.getAgent(HOST_OPENCODE_AGENT_ID)
    if (agent === undefined) throw new TopicManagementError('not_found', `agent not found: ${requestedAgentId}`)
    if (!agent.enabled) {
      throw new TopicManagementError('conflict', `agent is not available: ${agent.displayName}${agent.detail === undefined ? '' : ` (${agent.detail})`}`)
    }
    if (!agent.capabilities.includes('agent.prompt')) {
      throw new TopicManagementError('conflict', `agent ${agent.id} does not declare the agent.prompt capability`)
    }

    const requestedParentTaskId = input.parentTaskId?.trim() || undefined
    let createdByAgentId: string | undefined
    let createdByAgentSessionId: string | undefined
    if (requestedParentTaskId !== undefined) {
      const parentTask = await this.deps.tasks.get(requestedParentTaskId)
      if (parentTask === undefined) throw new TopicManagementError('not_found', `parent task not found: ${requestedParentTaskId}`)
      createdByAgentId = parentTask.agentId
      createdByAgentSessionId = parentTask.agentSessionId ?? undefined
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

    const sessionMode = input.sessionMode ?? (input.agentSessionId === undefined ? 'new' : 'reuse')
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
    } else if (sessionMode === 'reuse' || sessionMode === 'resume') {
      const preferred = await this.deps.preferences?.get(topic.id, agent.id)
      if (preferred !== undefined) {
        const candidate = await this.deps.sessions.get(preferred.sessionId)
        if (
          candidate !== undefined
          && candidate.topicId === topic.id
          && candidate.agentId === agent.id
          && (sessionMode === 'resume' || candidate.state !== 'closed')
        ) {
          session = candidate
        }
      }
      if (session === undefined) {
        const candidates = (await this.deps.sessions.listByTopic(topic.id))
          .filter(item => item.agentId === agent!.id)
          .filter(item => sessionMode === 'resume' ? true : item.state !== 'closed')
          .sort((left, right) => right.updatedAt - left.updatedAt)
        session = candidates[0]
      }
    }
    if (session === undefined) {
      session = await this.deps.topicManagement.createSession(topic.id, {
        agentId: agent.id,
        adapterId: agent.adapterId,
        ...(agent.sandboxName === undefined ? {} : { sandboxName: agent.sandboxName }),
        workspaceKey: agent.workspaceKey ?? topic.workspaceKey,
        state: 'starting',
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
      agentSessionId: session.id,
      sessionMode,
      ...(agent.sandboxName === undefined ? {} : { sandboxName: agent.sandboxName }),
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      ...(input.scheduleId === undefined ? {} : { scheduleId: input.scheduleId }),
      ...(requestedParentTaskId === undefined ? {} : { parentTaskId: requestedParentTaskId }),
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
        sender: requestedParentTaskId === undefined
          ? { role: 'user' }
          : { role: 'secretary', ...(createdByAgentId === undefined ? {} : { agentId: createdByAgentId }) },
        recipient: {
          agentId: agent.id,
          role: requestedParentTaskId === undefined ? 'secretary' : 'worker',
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

    return {
      task: topicTaskView(submitted.task),
      topicId: submitted.task.topicId,
      agentSessionId: submitted.task.agentSessionId ?? session.id,
      sessionMode,
      deduplicated: submitted.deduplicated,
    }
  
    })}
}
