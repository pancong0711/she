/** Active Agent routing for external conversations, owned by SHE. */

import type {
  AgentSessionRepository,
  Clock,
  ConversationRoute,
  ConversationRouteRepository,
  EventStore,
  IdGenerator,
  TopicRepository,
} from '@she/core'
import { TopicManagementError } from '@she/control'
import type { AgentInstanceView, ConversationRouteView, PutConversationRouteRequest } from '@she/protocol'

export interface ConversationRouteServiceDeps {
  readonly routes: ConversationRouteRepository
  readonly topics: TopicRepository
  readonly sessions: AgentSessionRepository
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined> | AgentInstanceView | undefined
  readonly clock: Clock
  readonly ids?: IdGenerator
  readonly events?: EventStore
  /** Optional dual-write resolver for additive ConversationRoute.workspaceId. */
  readonly workspaceIdForTopicId?: (topicId: string) => Promise<string | undefined> | string | undefined
  /** Transitional hidden Topic used when a route is created without a user Topic label. */
  readonly ensureUnfiledTopicId?: () => Promise<string | undefined> | string | undefined
}

export interface RememberConversationRouteInput {
  readonly connectorId?: string
  readonly conversationKey: string
  readonly topicId: string
  readonly workspaceId?: string
  readonly agentId: string
  readonly agentSessionId?: string
  readonly selectedBy: ConversationRoute['selectedBy']
  readonly emitAudit?: boolean
}

export function conversationRouteView(route: ConversationRoute): ConversationRouteView {
  return {
    ...(route.connectorId === undefined || route.connectorId === '' ? {} : { connectorId: route.connectorId }),
    conversationKey: route.conversationKey,
    topicId: route.topicId,
    ...(route.workspaceId === undefined ? {} : { workspaceId: route.workspaceId }),
    activeAgentId: route.activeAgentId,
    ...(route.activeAgentSessionId === undefined ? {} : { activeAgentSessionId: route.activeAgentSessionId }),
    selectedBy: { ...route.selectedBy },
    updatedAt: route.updatedAt,
  }
}

/**
 * Resolve and mutate the current Agent for one external conversation.
 *
 * The route is the authoritative answer to "who receives the next message".
 * Connector defaults may seed a route, but they do not override an existing
 * route or bypass Agent health/capability checks.
 */
export class ConversationRouteService {
  constructor(private readonly deps: ConversationRouteServiceDeps) {}

  async listAll(): Promise<readonly ConversationRoute[]> {
    return await this.deps.routes.listAll()
  }

  async get(connectorId: string | undefined, conversationKey: string): Promise<ConversationRoute | undefined> {
    const key = conversationKey.trim()
    if (key === '') throw new TopicManagementError('invalid_request', 'conversationKey must not be empty')
    return await this.deps.routes.get(connectorId, key)
  }

  async resolve(connectorId: string | undefined, conversationKey: string): Promise<ConversationRoute | undefined> {
    const route = await this.get(connectorId, conversationKey)
    if (route === undefined) return undefined
    // Topic is a soft label after demotion; it must not block an otherwise
    // valid Agent route. Workspace/Session/Team are the hard boundaries.
    const agent = await this.deps.getAgent(route.activeAgentId)
    if (agent === undefined) {
      throw new TopicManagementError('not_found', `conversation route references an unknown Agent: ${route.activeAgentId}`)
    }
    if (!agent.enabled) {
      throw new TopicManagementError('conflict', `conversation route Agent is unavailable: ${route.activeAgentId}`)
    }
    if (!agent.capabilities.includes('agent.prompt')) {
      throw new TopicManagementError('conflict', `conversation route Agent lacks agent.prompt: ${route.activeAgentId}`)
    }
    return route
  }

  async switch(
    connectorId: string | undefined,
    conversationKey: string,
    input: PutConversationRouteRequest,
  ): Promise<ConversationRouteView> {
    const key = conversationKey.trim()
    if (key === '') throw new TopicManagementError('invalid_request', 'conversationKey must not be empty')
    const agentId = input.agentId.trim()
    if (agentId === '') throw new TopicManagementError('invalid_request', 'agentId must not be empty')

    const previous = await this.deps.routes.get(connectorId, key)
    let topicId = input.topicId?.trim()
      || previous?.topicId
      || (await this.deps.topics.findActiveByConversation(key))?.id
    if (topicId === undefined) {
      // Transitional fallback while conversation_routes.topic_id remains NOT
      // NULL. The hidden unfiled Topic is a label placeholder only.
      topicId = await this.deps.ensureUnfiledTopicId?.()
    }
    if (topicId === undefined) {
      throw new TopicManagementError('not_found', `no active Topic for conversation: ${key}`)
    }
    const topic = await this.deps.topics.get(topicId)
    if (topic === undefined) throw new TopicManagementError('not_found', `topic not found: ${topicId}`)

    const agent = await this.deps.getAgent(agentId)
    if (agent === undefined) throw new TopicManagementError('not_found', `agent not found: ${agentId}`)
    if (!agent.enabled) throw new TopicManagementError('conflict', `agent is unavailable: ${agentId}`)
    if (!agent.capabilities.includes('agent.prompt')) {
      throw new TopicManagementError('conflict', `agent ${agentId} does not declare agent.prompt`)
    }

    const workspaceId = input.workspaceId?.trim()
      || previous?.workspaceId
      || await this.deps.workspaceIdForTopicId?.(topicId)
    const requestedSessionId = input.agentSessionId === null ? undefined : input.agentSessionId?.trim() || undefined
    const sessionId = requestedSessionId
      ?? (previous !== undefined && previous.activeAgentId === agentId && previous.topicId === topicId
        ? previous.activeAgentSessionId
        : undefined)
    if (sessionId !== undefined) {
      const session = await this.deps.sessions.get(sessionId)
      if (session === undefined) throw new TopicManagementError('not_found', `agent session not found: ${sessionId}`)
      // Workspace is the hard scope. Topic label equality is only a legacy
      // fallback when neither side carries a Workspace.
      if (workspaceId !== undefined && session.workspaceId !== undefined) {
        if (session.workspaceId !== workspaceId) {
          throw new TopicManagementError('conflict', `agent session belongs to another Workspace: ${sessionId}`)
        }
      } else if (session.topicId !== topicId) {
        throw new TopicManagementError('conflict', `agent session belongs to another Topic: ${sessionId}`)
      }
      if (session.agentId !== agentId) throw new TopicManagementError('conflict', `agent session belongs to ${session.agentId}, not ${agentId}`)
    }

    return await this.remember({
      ...(connectorId === undefined || connectorId.trim() === '' ? {} : { connectorId: connectorId.trim() }),
      conversationKey: key,
      topicId,
      ...(workspaceId === undefined ? {} : { workspaceId }),
      agentId,
      ...(sessionId === undefined ? {} : { agentSessionId: sessionId }),
      selectedBy: input.selectedBy ?? { kind: 'user' },
      emitAudit: true,
    })
  }

  async remember(input: RememberConversationRouteInput): Promise<ConversationRouteView> {
    const conversationKey = input.conversationKey.trim()
    if (conversationKey === '') throw new TopicManagementError('invalid_request', 'conversationKey must not be empty')
    const topicId = input.topicId.trim()
    const agentId = input.agentId.trim()
    if (topicId === '' || agentId === '') {
      throw new TopicManagementError('invalid_request', 'topicId and agentId must not be empty')
    }
    const previous = await this.deps.routes.get(input.connectorId, conversationKey)
    const normalizedSessionId = input.agentSessionId === undefined || input.agentSessionId.trim() === ''
      ? undefined
      : input.agentSessionId.trim()
    const workspaceId = input.workspaceId?.trim()
      || previous?.workspaceId
      || await this.deps.workspaceIdForTopicId?.(topicId)
    if (
      previous !== undefined
      && previous.topicId === topicId
      && previous.workspaceId === workspaceId
      && previous.activeAgentId === agentId
      && previous.activeAgentSessionId === normalizedSessionId
      && previous.selectedBy.kind === input.selectedBy.kind
      && previous.selectedBy.id === input.selectedBy.id
    ) {
      return conversationRouteView(previous)
    }
    const route: ConversationRoute = {
      ...(input.connectorId === undefined || input.connectorId.trim() === '' ? {} : { connectorId: input.connectorId.trim() }),
      conversationKey,
      topicId,
      ...(workspaceId === undefined ? {} : { workspaceId }),
      activeAgentId: agentId,
      ...(normalizedSessionId === undefined ? {} : { activeAgentSessionId: normalizedSessionId }),
      selectedBy: input.selectedBy,
      updatedAt: this.deps.clock.now(),
    }
    await this.deps.routes.save(route)
    if (input.emitAudit !== false && this.deps.events !== undefined && this.deps.ids !== undefined) {
      await this.deps.events.append([{
        eventId: this.deps.ids.next('event'),
        aggregateType: 'conversation_route',
        aggregateId: `${route.connectorId ?? ''}:${route.conversationKey}`,
        type: 'conversation_route.changed',
        occurredAt: route.updatedAt,
        payload: {
          ...(route.connectorId === undefined ? {} : { connectorId: route.connectorId }),
          conversationKey: route.conversationKey,
          topicId: route.topicId,
          ...(route.workspaceId === undefined ? {} : { workspaceId: route.workspaceId }),
          ...(previous?.activeAgentId === undefined ? {} : { previousAgentId: previous.activeAgentId }),
          activeAgentId: route.activeAgentId,
          ...(route.activeAgentSessionId === undefined ? {} : { activeAgentSessionId: route.activeAgentSessionId }),
          selectedByKind: route.selectedBy.kind,
          ...(route.selectedBy.id === undefined ? {} : { selectedById: route.selectedBy.id }),
        },
      }])
    }
    return conversationRouteView(route)
  }
}
