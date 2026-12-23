/** Topic, conversation-binding and agent-session write service. */

import type {
  AgentSession,
  AgentSessionRepository,
  Clock,
  ConversationBinding,
  ConversationBindingRepository,
  EventStore,
  IdGenerator,
  SheDomainEvent,
  ScheduleRepository,
  TaskRepository,
  Topic,
  TopicConcurrencyPolicy,
  TopicAgentSessionPreferenceRepository,
  TopicRepository,
  TopicStatus,
  UnitOfWork,
} from '@she/core'
import type {
  CreateAgentSessionRequest,
  CreateConversationBindingRequest,
  CreateTopicRequest,
  UpdateTopicRequest,
} from '@she/protocol'

export type TopicManagementErrorCode = 'invalid_request' | 'not_found' | 'conflict' | 'forbidden' | 'invalid_transition'

export class TopicManagementError extends Error {
  readonly code: TopicManagementErrorCode

  constructor(code: TopicManagementErrorCode, message: string) {
    super(message)
    this.name = 'TopicManagementError'
    this.code = code
  }
}

export interface TopicManagementDeps {
  readonly clock: Clock
  readonly ids: IdGenerator
  readonly topics: TopicRepository
  readonly tasks: TaskRepository
  readonly bindings: ConversationBindingRepository
  readonly sessions: AgentSessionRepository
  readonly topicSessionPreferences?: TopicAgentSessionPreferenceRepository
  readonly events: EventStore
  /** Optional schedule dependency; when present, pausing/archiving a topic also pauses its active schedules. */
  readonly schedules?: ScheduleRepository
  readonly unitOfWork?: UnitOfWork
  /** Optional dual-write resolver for additive AgentSession.workspaceId. */
  readonly workspaceIdForTopic?: (topic: Topic) => Promise<string | undefined> | string | undefined
}

const TOPIC_STATUSES = new Set<TopicStatus>(['active', 'paused', 'archived'])
const CONCURRENCY_POLICIES = new Set<TopicConcurrencyPolicy>(['serial', 'per-agent', 'per-session', 'parallel'])
const SESSION_STATES = new Set<AgentSession['state']>(['starting', 'ready', 'busy', 'idle', 'failed', 'closed'])

function requiredText(value: string | undefined, field: string): string {
  const text = value?.trim() ?? ''
  if (text === '') throw new TopicManagementError('invalid_request', `${field} must not be empty`)
  return text
}

function optionalText(value: string | undefined): string | undefined {
  const text = value?.trim()
  return text === undefined || text === '' ? undefined : text
}

function normalizeTags(tags: readonly string[] | undefined): readonly string[] | undefined {
  if (tags === undefined) return undefined
  const normalized = [...new Set(tags.map(tag => tag.trim()).filter(tag => tag !== ''))]
  return normalized.length === 0 ? undefined : normalized
}

function changedFields(input: UpdateTopicRequest): readonly string[] {
  return Object.entries(input)
    .filter(([, value]) => value !== undefined)
    .map(([field]) => field)
    .sort()
}

export class TopicManagementService {
  constructor(private readonly deps: TopicManagementDeps) {}

  private async atomic<T>(fn: () => Promise<T>): Promise<T> {
    return this.deps.unitOfWork === undefined ? await fn() : await this.deps.unitOfWork.run(fn)
  }

  async createTopic(input: CreateTopicRequest): Promise<Topic> {
    return await this.atomic(async () => {
    const title = requiredText(input.title, 'title')
    const workspaceKey = requiredText(input.workspaceKey, 'workspaceKey')
    const concurrencyPolicy = input.concurrencyPolicy ?? 'per-session'
    if (!CONCURRENCY_POLICIES.has(concurrencyPolicy)) {
      throw new TopicManagementError('invalid_request', `invalid concurrencyPolicy: ${String(concurrencyPolicy)}`)
    }
    const now = this.deps.clock.now()
    const id = this.deps.ids.next('topic')
    const requestedConversationKey = optionalText(input.conversationKey)
    if (requestedConversationKey !== undefined) {
      const existingBinding = await this.deps.bindings.findActiveByConversation(requestedConversationKey)
      if (existingBinding !== undefined) {
        throw new TopicManagementError('conflict', `conversation is already bound to topic ${existingBinding.topicId}`)
      }
    }
    const conversationKey = requestedConversationKey ?? `local:topic:${id}`
    const displayNo = requestedConversationKey === undefined ? null : await this.deps.topics.nextDisplayNo(requestedConversationKey)
    const description = optionalText(input.description)
    const defaultAgentId = optionalText(input.defaultAgentId)
    const tags = normalizeTags(input.tags)
    const topic: Topic = {
      id,
      conversationKey,
      displayNo,
      title,
      workspaceKey,
      status: 'active',
      activeTaskId: null,
      ...(description === undefined ? {} : { description }),
      ...(defaultAgentId === undefined ? {} : { defaultAgentId }),
      concurrencyPolicy,
      ...(tags === undefined ? {} : { tags }),
      createdAt: now,
      updatedAt: now,
      lastActiveAt: now,
    }
    await this.deps.topics.save(topic)
    const events: SheDomainEvent[] = [{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'topic',
      aggregateId: topic.id,
      type: 'topic.created',
      occurredAt: now,
      payload: {
        topicId: topic.id,
        conversationKey,
        workspaceKey,
        displayNo,
      },
    }]
    let binding: ConversationBinding | undefined
    if (requestedConversationKey !== undefined) {
      binding = {
        id: this.deps.ids.next('binding'),
        topicId: topic.id,
        conversationKey: requestedConversationKey,
        channel: 'local',
        active: true,
        createdAt: now,
        lastSeenAt: now,
      }
      await this.deps.bindings.save(binding)
      events.push({
        eventId: this.deps.ids.next('event'),
        aggregateType: 'topic',
        aggregateId: topic.id,
        type: 'conversation_binding.changed',
        occurredAt: now,
        payload: {
          bindingId: binding.id,
          topicId: topic.id,
          conversationKey: binding.conversationKey,
          channel: binding.channel,
          active: true,
        },
      })
    }
    await this.deps.events.append(events)
    return topic
  
    })}

  async updateTopic(topicId: string, input: UpdateTopicRequest): Promise<Topic> {
    return await this.atomic(async () => {
    const current = await this.requireTopic(topicId)
    const fields = changedFields(input)
    if (fields.length === 0) throw new TopicManagementError('invalid_request', 'at least one topic field is required')
    const title = input.title === undefined ? current.title : requiredText(input.title, 'title')
    const workspaceKey = input.workspaceKey === undefined
      ? current.workspaceKey
      : requiredText(input.workspaceKey, 'workspaceKey')
    if (input.concurrencyPolicy !== undefined && !CONCURRENCY_POLICIES.has(input.concurrencyPolicy)) {
      throw new TopicManagementError('invalid_request', `invalid concurrencyPolicy: ${String(input.concurrencyPolicy)}`)
    }
    if (input.status !== undefined && !TOPIC_STATUSES.has(input.status)) {
      throw new TopicManagementError('invalid_request', `invalid status: ${String(input.status)}`)
    }
    const description = input.description === undefined
      ? current.description
      : (input.description?.trim() || undefined)
    const defaultAgentId = input.defaultAgentId === undefined
      ? current.defaultAgentId
      : (input.defaultAgentId?.trim() || undefined)
    const tags = input.tags === undefined ? current.tags : normalizeTags(input.tags ?? [])
    const now = this.deps.clock.now()
    const persisted: Topic = {
      id: current.id,
      conversationKey: current.conversationKey,
      displayNo: current.displayNo,
      title,
      workspaceKey,
      status: input.status ?? current.status,
      activeTaskId: input.status === 'archived' ? null : current.activeTaskId,
      ...(description === undefined ? {} : { description }),
      ...(defaultAgentId === undefined ? {} : { defaultAgentId }),
      concurrencyPolicy: input.concurrencyPolicy ?? current.concurrencyPolicy ?? 'serial',
      ...(tags === undefined ? {} : { tags }),
      createdAt: current.createdAt,
      updatedAt: now,
      lastActiveAt: input.status === 'active' ? now : current.lastActiveAt,
    }
    await this.deps.topics.save(persisted)
    if (persisted.status !== 'active' && current.status === 'active') {
      await this.pauseSchedulesForTopic(persisted.id, `topic ${persisted.status}`, now)
    }
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'topic',
      aggregateId: current.id,
      type: 'topic.updated',
      occurredAt: now,
      payload: { topicId: current.id, status: persisted.status, changedFields: fields },
    }])
    return persisted
  
    })}

  async archiveTopic(topicId: string): Promise<Topic> {
    return await this.atomic(async () => {
    const current = await this.requireTopic(topicId)
    if (current.status === 'archived') return current
    const now = this.deps.clock.now()
    const next: Topic = {
      ...current,
      status: 'archived',
      activeTaskId: null,
      updatedAt: now,
    }
    await this.deps.topics.save(next)
    await this.pauseSchedulesForTopic(next.id, 'topic archived', now)
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'topic',
      aggregateId: current.id,
      type: 'topic.updated',
      occurredAt: now,
      payload: { topicId: current.id, status: 'archived', changedFields: ['status'] },
    }])
    return next
  
    })}

  private async pauseSchedulesForTopic(topicId: string, reason: string, now: number): Promise<void> {
    const schedules = this.deps.schedules
    if (schedules === undefined) return
    const activeSchedules = (await schedules.listByTopic(topicId)).filter(schedule => schedule.status === 'active')
    for (const schedule of activeSchedules) {
      await schedules.save({
        ...schedule,
        status: 'paused',
        nextRunAt: schedule.nextRunAt,
        lastError: reason,
        updatedAt: now,
      })
      await this.deps.events.append([{
        eventId: this.deps.ids.next('event'),
        aggregateType: 'schedule',
        aggregateId: schedule.id,
        type: 'schedule.updated',
        occurredAt: now,
        payload: {
          scheduleId: schedule.id,
          topicId,
          status: 'paused',
          changedFields: ['status'],
        },
      }])
    }
  }

  async createBinding(topicId: string, input: CreateConversationBindingRequest): Promise<ConversationBinding> {
    return await this.atomic(async () => {
    const topic = await this.requireTopic(topicId)
    const conversationKey = requiredText(input.conversationKey, 'conversationKey')
    const channel = optionalText(input.channel) ?? 'unknown'
    const connectorId = optionalText(input.connectorId)
    const existing = await this.deps.bindings.findActiveByConversation(conversationKey)
    if (existing !== undefined) {
      throw new TopicManagementError('conflict', `conversation is already bound to topic ${existing.topicId}`)
    }
    const now = this.deps.clock.now()
    const externalChatId = optionalText(input.externalChatId)
    const externalThreadId = optionalText(input.externalThreadId)
    const displayName = optionalText(input.displayName)
    const binding: ConversationBinding = {
      id: this.deps.ids.next('binding'),
      topicId: topic.id,
      conversationKey,
      channel,
      ...(connectorId === undefined ? {} : { connectorId }),
      ...(externalChatId === undefined ? {} : { externalChatId }),
      ...(externalThreadId === undefined ? {} : { externalThreadId }),
      ...(displayName === undefined ? {} : { displayName }),
      active: true,
      createdAt: now,
      lastSeenAt: now,
    }
    await this.deps.bindings.save(binding)
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'topic',
      aggregateId: topic.id,
      type: 'conversation_binding.changed',
      occurredAt: now,
      payload: {
        bindingId: binding.id,
        topicId: topic.id,
        conversationKey: binding.conversationKey,
        channel: binding.channel,
        active: true,
      },
    }])
    return binding
  
    })}

  async unbind(bindingId: string): Promise<ConversationBinding> {
    return await this.atomic(async () => {
    const binding = await this.deps.bindings.get(bindingId)
    if (binding === undefined) throw new TopicManagementError('not_found', `binding not found: ${bindingId}`)
    if (!binding.active) return binding
    const now = this.deps.clock.now()
    const next: ConversationBinding = { ...binding, active: false, lastSeenAt: now }
    await this.deps.bindings.save(next)
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'topic',
      aggregateId: binding.topicId,
      type: 'conversation_binding.changed',
      occurredAt: now,
      payload: {
        bindingId: binding.id,
        topicId: binding.topicId,
        conversationKey: binding.conversationKey,
        channel: binding.channel,
        active: false,
      },
    }])
    return next
  
    })}

  async createSession(topicId: string, input: CreateAgentSessionRequest): Promise<AgentSession> {
    return await this.atomic(async () => {
    const topic = await this.requireTopic(topicId)
    const agentId = requiredText(input.agentId, 'agentId')
    const adapterId = optionalText(input.adapterId) ?? agentId
    const workspaceKey = optionalText(input.workspaceKey) ?? topic.workspaceKey
    const state = input.state ?? 'idle'
    if (!SESSION_STATES.has(state)) {
      throw new TopicManagementError('invalid_request', `invalid session state: ${String(state)}`)
    }
    const now = this.deps.clock.now()
    const sandboxName = optionalText(input.sandboxName)
    const externalSessionId = optionalText(input.externalSessionId)
    const requestedWorkspaceId = optionalText(input.workspaceId)
    const workspaceId = requestedWorkspaceId ?? await this.deps.workspaceIdForTopic?.(topic)
    const agentPreset = optionalText(input.agentPreset)
    const metadata = {
      ...(input.metadata ?? {}),
      ...(agentPreset === undefined ? {} : { agentPreset }),
    }
    const session: AgentSession = {
      id: this.deps.ids.next('session'),
      topicId: topic.id,
      ...(workspaceId === undefined ? {} : { workspaceId }),
      agentId,
      adapterId,
      ...(sandboxName === undefined ? {} : { sandboxName }),
      workspaceKey,
      ...(externalSessionId === undefined ? {} : { externalSessionId }),
      state,
      createdAt: now,
      updatedAt: now,
      ...(Object.keys(metadata).length === 0 ? {} : { metadata }),
    }
    await this.deps.sessions.save(session)
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'topic',
      aggregateId: topic.id,
      type: 'agent_session.changed',
      occurredAt: now,
      payload: {
        sessionId: session.id,
        topicId: topic.id,
        ...(session.workspaceId === undefined ? {} : { workspaceId: session.workspaceId }),
        agentId,
        state,
      },
    }])
    return session
  
    })}

  async resumeSession(sessionId: string): Promise<AgentSession> {
    return await this.atomic(async () => {
    const session = await this.requireSession(sessionId)
    if (session.state === 'busy' || (session.state === 'starting' && session.externalSessionId !== undefined)) {
      throw new TopicManagementError('invalid_transition', `cannot resume session in state ${session.state}`)
    }
    if (session.state === 'ready' || session.state === 'idle') return session
    return await this.updateSessionState(session, 'idle')
  
    })}

  async closeSession(sessionId: string): Promise<AgentSession> {
    return await this.atomic(async () => {
    const session = await this.requireSession(sessionId)
    if (session.state === 'closed') return session
    if (session.state === 'busy' || (session.state === 'starting' && session.externalSessionId !== undefined)) {
      throw new TopicManagementError('invalid_transition', `cannot close session in state ${session.state}`)
    }
    return await this.updateSessionState(session, 'closed')
  
    })}

  /**
   * Clear only the Chat transcript projection for one session. Task/event/audit
   * history remains immutable and remains visible in History.
   */
  async clearSessionHistory(sessionId: string): Promise<AgentSession> {
    return await this.atomic(async () => {
      const session = await this.requireSession(sessionId)
      const now = this.deps.clock.now()
      const updated: AgentSession = {
        ...session,
        metadata: { ...(session.metadata ?? {}), historyClearedAt: String(now) },
        updatedAt: now,
      }
      await this.deps.sessions.save(updated)
      await this.deps.events.append([{
        eventId: this.deps.ids.next('event'),
        aggregateType: 'topic',
        aggregateId: session.topicId,
        type: 'agent_session.history_cleared',
        occurredAt: now,
        payload: { sessionId: session.id, topicId: session.topicId, clearedAt: now },
      }])
      return updated
    })
  }

  /** Clear the Chat transcript projection for every session under a topic. */
  async clearTopicHistory(topicId: string): Promise<{ readonly topic: Topic; readonly clearedAt: number; readonly sessions: readonly AgentSession[] }> {
    return await this.atomic(async () => {
      const topic = await this.requireTopic(topicId)
      const sessions = await this.deps.sessions.listByTopic(topic.id)
      const now = this.deps.clock.now()
      const updatedSessions = await Promise.all(sessions.map(async session => {
        const updated: AgentSession = {
          ...session,
          metadata: { ...(session.metadata ?? {}), historyClearedAt: String(now) },
          updatedAt: now,
        }
        await this.deps.sessions.save(updated)
        return updated
      }))
      await this.deps.events.append([{
        eventId: this.deps.ids.next('event'),
        aggregateType: 'topic',
        aggregateId: topic.id,
        type: 'topic.history_cleared',
        occurredAt: now,
        payload: { topicId: topic.id, clearedAt: now, sessionIds: updatedSessions.map(session => session.id) },
      }])
      return { topic, clearedAt: now, sessions: updatedSessions }
    })
  }

  private async updateSessionState(session: AgentSession, state: AgentSession['state']): Promise<AgentSession> {
    const now = this.deps.clock.now()
    const next: AgentSession = { ...session, state, updatedAt: now }
    await this.deps.sessions.save(next)
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'topic',
      aggregateId: session.topicId,
      type: 'agent_session.changed',
      occurredAt: now,
      payload: { sessionId: session.id, topicId: session.topicId, agentId: session.agentId, state },
    }])
    return next
  }

  private async requireTopic(topicId: string): Promise<Topic> {
    const topic = await this.deps.topics.get(topicId)
    if (topic === undefined) throw new TopicManagementError('not_found', `topic not found: ${topicId}`)
    return topic
  }

  private async requireSession(sessionId: string): Promise<AgentSession> {
    const session = await this.deps.sessions.get(sessionId)
    if (session === undefined) throw new TopicManagementError('not_found', `agent session not found: ${sessionId}`)
    return session
  }
}
